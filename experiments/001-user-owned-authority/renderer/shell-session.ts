import type { ActivityEntry } from "../runtime/activity/log.ts";
import type { Capability, CapabilityId } from "../runtime/capabilities/registry.ts";
import type { DataClass } from "../runtime/data/classes.ts";
import type { AppSummary, DeletionResult, DeletionStatus, RevocationResult, UnresolvedChange } from "../runtime/runtime.ts";
import { RuntimeAnswerError, type appApi, type shellApi } from "./api.ts";
import { AppSession } from "./app-session.ts";
import { messageOf, Store } from "./store.ts";

/** What the last revocation did. Kept apart from other errors, so neither can hide the other. */
export type RevocationReport = { appId: string } & ({ result: RevocationResult } | { failure: string });

/** What the last deletion, or cleanup after one, did. */
export type DeletionReport = { appId: string } & ({ result: DeletionResult } | { cleaned: true } | { failure: string });

export interface ShellState {
  catalog?: Record<CapabilityId, Capability>;
  apps: readonly AppSummary[];
  selectedId?: string | undefined;
  activity: readonly ActivityEntry[];
  unresolved: readonly UnresolvedChange[];
  /** Loaded together with `apps`. Says which apps are blocked, unfinished or left files behind. */
  deletions: readonly DeletionStatus[];
  /** The apps and permissions here are the ones the runtime last reported, and nothing made them doubtful since. */
  current: boolean;
  /** A creation, change or approval is running. Does not prevent a revocation. */
  working: boolean;
  revoking: boolean;
  /** A deletion, or a cleanup after one, is running. */
  deleting: boolean;
  error: string;
  revocation?: RevocationReport | undefined;
  deletion?: DeletionReport | undefined;
  view?: AppSession | undefined;
}

/**
 * The state of the trusted shell. It shows permissions and an app only while `current`, and ignores
 * answers that a later step has overtaken. This keeps the screen honest. It enforces nothing: the
 * runtime serializes and checks every operation by itself.
 */
export class ShellSession extends Store<ShellState> {
  readonly #api: { shell: typeof shellApi; app: typeof appApi };
  #latestRefresh = 0;
  #latestActivity = 0;

  constructor(api: { shell: typeof shellApi; app: typeof appApi }) {
    super({
      apps: [], activity: [], unresolved: [], deletions: [],
      current: false, working: false, revoking: false, deleting: false, error: "",
    });
    this.#api = api;
  }

  async start(): Promise<void> {
    const loading = this.refresh();
    try {
      this.set({ catalog: await this.#api.shell.capabilities() });
    } catch (reason) {
      this.set({ error: messageOf(reason) });
    }
    await loading;
  }

  /** Never clears an earlier error: a background refresh must not hide why something failed. */
  async refresh(selectId?: string): Promise<void> {
    if (this.#withdrawing()) return; // It refreshes when it ends.
    const ticket = ++this.#latestRefresh;
    let apps: AppSummary[];
    let deletions: DeletionStatus[];
    try {
      [apps, deletions] = await Promise.all([this.#api.shell.apps(), this.#api.shell.deletions()]);
    } catch (reason) {
      if (ticket !== this.#latestRefresh) return;
      this.#closeView();
      return this.set({ current: false, error: this.snapshot().error || messageOf(reason) });
    }
    if (ticket !== this.#latestRefresh) return;
    // Never picks an app by itself, because an open app reads the user's data (spec 6.6).
    const wanted = selectId ?? this.snapshot().selectedId;
    const selectedId = apps.some(({ appId }) => appId === wanted) ? wanted : undefined;
    this.set({ apps, deletions, current: true, selectedId });
    this.#openView();
    await this.#loadActivity();
  }

  select(selectedId: string): void {
    this.set({ selectedId });
    if (this.snapshot().current) this.#openView();
  }

  create(request: string): Promise<void> {
    return this.#operate(async () => (await this.#api.shell.create(request)).appId);
  }

  modify({ appId }: AppSummary, request: string): Promise<void> {
    return this.#operate(() => this.#api.shell.modify(appId, request));
  }

  approve({ appId, version }: AppSummary, capability: CapabilityId): Promise<void> {
    return this.#operate(() => this.#api.shell.approve(appId, version, capability));
  }

  approveDisclosure({ appId, version }: AppSummary, allowClasses: DataClass[]): Promise<void> {
    return this.#operate(() => this.#api.shell.approveDisclosure(appId, version, allowClasses));
  }

  approveUse({ appId, version }: AppSummary, actionId: string): Promise<void> {
    return this.#operate(() => this.#api.shell.approveUse(appId, version, actionId));
  }

  /**
   * Clears the app before asking, and shows it again only with authority loaded after the answer.
   * Not held back by other operations, because withdrawing authority must not wait. Never retried.
   */
  async revoke({ appId, version }: AppSummary, capability: CapabilityId): Promise<void> {
    if (!this.#beginWithdrawal("revoking")) return;
    let revocation: RevocationReport;
    try {
      revocation = { appId, result: await this.#api.shell.revoke(appId, version, capability) };
    } catch (reason) {
      const failure =
        reason instanceof RuntimeAnswerError
          ? reason.message
          : "The runtime did not answer, so it is unknown whether the permission was revoked. Check the permissions once they load";
      revocation = { appId, failure };
    }
    this.set({ revoking: false, revocation });
    await this.refresh();
  }

  /** Like a revocation: clears the app first, waits for no other operation and is never retried. Leaves no app selected. */
  async deleteApp({ appId, version }: Pick<AppSummary, "appId" | "version">): Promise<void> {
    await this.#delete(appId, async () => ({ appId, result: await this.#api.shell.deleteApp(appId, version) }));
  }

  /** Deletes the files that a deletion left behind. */
  async cleanUpDeletion(appId: string): Promise<void> {
    await this.#delete(appId, async () => {
      await this.#api.shell.cleanUpDeletion(appId);
      return { appId, cleaned: true };
    });
  }

  /** Whether the runtime refuses what this app asks for. Only for display: the runtime decides. */
  isBlocked(appId: string): boolean {
    return this.snapshot().deletions.some((deletion) => deletion.appId === appId && deletion.startedAt !== null);
  }

  async #delete(appId: string, work: () => Promise<DeletionReport>): Promise<void> {
    if (!this.#beginWithdrawal("deleting")) return;
    let deletion: DeletionReport;
    try {
      deletion = await work();
    } catch (reason) {
      const failure =
        reason instanceof RuntimeAnswerError
          ? reason.message
          : "The runtime did not answer, so it is unknown what was deleted. Check the apps and notices once they load";
      deletion = { appId, failure };
    }
    this.set({ deleting: false, deletion });
    await this.refresh();
  }

  #withdrawing(): boolean {
    return this.snapshot().revoking || this.snapshot().deleting;
  }

  /** One at a time. Closes the app before anything is asked, and overtakes any refresh still on its way. */
  #beginWithdrawal(kind: "revoking" | "deleting"): boolean {
    if (this.#withdrawing()) return false;
    this.#latestRefresh += 1;
    this.#closeView();
    this.set({ [kind]: true, current: false, revocation: undefined, deletion: undefined });
    return true;
  }

  /** One at a time. Refreshes also after a failure, so that a changed app is shown for review. */
  async #operate(work: () => Promise<unknown>): Promise<void> {
    if (this.snapshot().working || this.#withdrawing()) return;
    this.set({ working: true, error: "", revocation: undefined, deletion: undefined });
    let selectId: unknown;
    try {
      selectId = await work();
    } catch (reason) {
      this.set({ error: messageOf(reason) });
    }
    this.set({ working: false });
    await this.refresh(typeof selectId === "string" ? selectId : undefined);
  }

  /** Keeps what the app shows only while its version and granted capabilities are the same. */
  #openView(): void {
    const { apps, selectedId, view } = this.snapshot();
    const app = apps.find(({ appId }) => appId === selectedId && !this.isBlocked(appId));
    if (view && app && authorityOf(view.app) === authorityOf(app)) return;
    this.#closeView();
    if (!app) return;
    const next = new AppSession(app, this.#api.app, () => void this.#loadActivity());
    this.set({ view: next });
    void next.load();
  }

  #closeView(): void {
    this.snapshot().view?.close();
    this.set({ view: undefined });
  }

  async #loadActivity(): Promise<void> {
    const ticket = ++this.#latestActivity;
    try {
      const [activity, unresolved] = await Promise.all([this.#api.shell.activity(), this.#api.shell.unresolvedChanges()]);
      if (ticket === this.#latestActivity) this.set({ activity, unresolved });
    } catch (reason) {
      if (ticket === this.#latestActivity) this.set({ error: this.snapshot().error || messageOf(reason) });
    }
  }
}

function authorityOf({ appId, version, grants }: AppSummary): string {
  return [appId, version, ...grants.map(({ capability }) => capability).sort()].join(" ");
}
