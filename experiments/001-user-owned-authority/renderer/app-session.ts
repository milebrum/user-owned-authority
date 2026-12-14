import type { AppDefinition } from "../runtime/apps/schema.ts";
import type { AppSummary, DisclosureResult, DraftResult, SendResult, WidgetResult } from "../runtime/runtime.ts";
import type { appApi } from "./api.ts";
import { messageOf, Store } from "./store.ts";

export type Action = AppDefinition["actions"][number];

export type ActionResult =
  | { capability: "external_ai.send"; result: DisclosureResult }
  | { capability: "email.send"; result: SendResult }
  | { capability: "email.draft.create"; result: DraftResult };

export interface ActionState {
  picked: readonly string[];
  busy: boolean;
  result?: ActionResult | undefined;
  error: string;
}

export interface AppSessionState {
  results: readonly (WidgetResult | undefined)[];
  /** By action ID. An action that was not used yet is absent. */
  actions: Readonly<Record<string, ActionState>>;
  error: string;
}

export const IDLE: ActionState = { picked: [], busy: false, error: "" };
const EMPTY: AppSessionState = { results: [], actions: {}, error: "" };

/**
 * Everything one generated app shows: records, selections and results. It belongs to the authority
 * it was opened with. Once closed it is empty and stays empty, whatever answers arrive later, also
 * if something still displays it. This is about what the screen shows, not about enforcement: the
 * runtime checks every request.
 */
export class AppSession extends Store<AppSessionState> {
  readonly app: AppSummary;
  readonly #api: typeof appApi;
  readonly #onAnswer: () => void;
  #closed = false;

  /** `onAnswer` runs after every answer, because the runtime has then logged something. */
  constructor(app: AppSummary, api: typeof appApi, onAnswer: () => void) {
    super(EMPTY);
    this.app = app;
    this.#api = api;
    this.#onAnswer = onAnswer;
  }

  close(): void {
    this.set(EMPTY);
    this.#closed = true;
  }

  protected override set(change: Partial<AppSessionState>): void {
    if (!this.#closed) super.set(change);
  }

  async load(): Promise<void> {
    if (this.#closed) return;
    const { appId, definition } = this.app;
    try {
      this.set({ results: await Promise.all(definition.widgets.map((_, index) => this.#api.readWidget(appId, index))) });
    } catch (reason) {
      this.set({ error: messageOf(reason) });
    } finally {
      this.#onAnswer();
    }
  }

  pick(action: Action, picked: readonly string[]): void {
    this.#update(action, { picked, result: undefined });
  }

  async run(action: Action, records: readonly string[]): Promise<void> {
    if (this.#closed || this.snapshot().actions[action.id]?.busy) return;
    this.#update(action, { busy: true, result: undefined, error: "" });
    try {
      this.#update(action, { busy: false, result: await this.#request(action, records) });
    } catch (reason) {
      this.#update(action, { busy: false, error: messageOf(reason) });
    } finally {
      this.#onAnswer();
    }
  }

  #update({ id }: Action, change: Partial<ActionState>): void {
    const { actions } = this.snapshot();
    this.set({ actions: { ...actions, [id]: { ...(actions[id] ?? IDLE), ...change } } });
  }

  async #request({ id, capability }: Action, records: readonly string[]): Promise<ActionResult> {
    const { appId } = this.app;
    if (capability === "external_ai.send") {
      return { capability, result: await this.#api.disclose(appId, id, [...records]) };
    }
    const [record = ""] = records;
    return capability === "email.send"
      ? { capability, result: await this.#api.send(appId, id, record) }
      : { capability, result: await this.#api.draft(appId, id, record) };
  }
}
