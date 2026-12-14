import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { ActivityLog } from "../runtime/activity/log.ts";
import { AppStore } from "../runtime/apps/store.ts";
import { ADAPT_REQUEST, DEMO_REQUEST, EVOLVE_REQUEST } from "../runtime/intelligence/stub.ts";
import { PermissionStore } from "../runtime/policy/store.ts";
import { Runtime } from "../runtime/runtime.ts";
import { createTestRuntime, DisclosureSpy } from "./helpers.ts";

export const PUBLIC = "email-03";

/** An app like the one of step 7 (v3), or of step 6 with sending approved (v2). Every use is approved. */
export async function createFullApp(runtime: Runtime, version: 2 | 3 = 3): Promise<string> {
  const { appId } = await runtime.createApp(DEMO_REQUEST);
  runtime.approve(appId, "email.read", 1);
  runtime.approve(appId, "calendar.read", 1);
  runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] });
  runtime.approveUse(appId, { version: 1, action: "summarize" });
  const changed = await runtime.modifyApp(appId, EVOLVE_REQUEST);
  if (version === 3) await runtime.modifyApp(appId, ADAPT_REQUEST);
  const capability = version === 3 ? "email.draft.create" : "email.send";
  runtime.approve(appId, capability, version);
  const actions = version === 3 ? runtime.listApps().find((app) => app.appId === appId)!.definition.actions : changed.definition.actions;
  runtime.approveUse(appId, { version, action: actions.find((action) => action.capability === capability)!.id });
  return appId;
}

/** Every file, folder and link below a folder, without following links. */
export function tree(dir: string): Record<string, string> {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir).sort().flatMap((name): [string, string][] => {
      const path = join(dir, name);
      const entry = lstatSync(path);
      if (entry.isSymbolicLink()) return [[name, `link to ${readlinkSync(path)}`]];
      if (!entry.isDirectory()) return [[name, readFileSync(path, "utf8")]];
      return [[name, "folder"], ...Object.entries(tree(path)).map(([inner, text]): [string, string] => [`${name}/${inner}`, text])];
    }),
  );
}

export async function setup(provider: DisclosureSpy = new DisclosureSpy(), version: 2 | 3 = 3) {
  const context = createTestRuntime(provider);
  const { runtime, dataDir, stateDir } = context;
  const appId = await createFullApp(runtime, version);
  const permissionsPath = join(stateDir, "permissions.json");
  const operate = (target: Runtime = runtime, id = appId) => {
    const actionOf = (capability: string) => {
      const { definition } = target.listApps().find((app) => app.appId === id)!;
      return definition.actions.find((action) => action.capability === capability)!.id;
    };
    return {
      read: () => target.readWidget(id, 0),
      disclose: () => target.disclose(id, { action: "summarize", records: [PUBLIC] }),
      send: (action = actionOf("email.send")) => target.send(id, { action, record: PUBLIC }),
      draft: (action = "draft-follow-up") => target.draft(id, { action, record: PUBLIC }),
      approve: () => target.approve(id, "calendar.read", version),
      approveDisclosure: () => target.approveDisclosure(id, { version, allowClasses: ["public", "internal"] }),
      approveUse: () => target.approveUse(id, { version, action: "summarize" }),
      modify: () => target.modifyApp(id, EVOLVE_REQUEST),
    };
  };
  return {
    ...context,
    provider,
    appId,
    operate,
    restart: () => new Runtime({ dataDir, stateDir, provider }),
    remove: (reviewed: number = version, id = appId, target = runtime) => target.deleteApp(id, { version: reviewed }),
    cleanUp: (id = appId, target = runtime) => target.cleanUpDeletion(id, {}),
    active: (id = appId) => join(stateDir, "apps", id),
    leftover: (id = appId) => join(stateDir, "deleting", id),
    permissionsPath,
    permissions: () => JSON.parse(readFileSync(permissionsPath, "utf8")) as Record<string, unknown[]>,
    data: () => tree(dataDir),
    /** Everything in `state/` except the log. */
    stored: () => Object.fromEntries(Object.entries(tree(stateDir)).filter(([name]) => name !== "activity.json")),
    state: () => tree(stateDir),
    last: (count = 1) => runtime.activity().slice(-count),
  };
}

const boom = () => {
  throw new Error("Injected failure");
};

type Step = "permissions" | "rename" | "cleanup";
const STEPS = {
  permissions: () => vi.spyOn(PermissionStore.prototype, "removeApp"),
  rename: () => vi.spyOn(AppStore.prototype, "moveToDeleting"),
  cleanup: () => vi.spyOn(AppStore.prototype, "removeLeftover"),
};

/** INJECTED. `before`: the step does nothing and throws. `after`: it takes effect, then throws. Until mocks are restored. */
export function failAt(step: Step, when: "before" | "after" = "before"): void {
  const prototype = (step === "permissions" ? PermissionStore : AppStore).prototype as never;
  const name = { permissions: "removeApp", rename: "moveToDeleting", cleanup: "removeLeftover" }[step];
  const original = prototype[name] as (id: string) => void;
  STEPS[step]().mockImplementation(function (this: unknown, id: string) {
    if (when === "after") original.call(this, id);
    boom();
  });
}

/** INJECTED. A log that cannot take one kind of entry. */
export function failToLog(method: "deletion" | "deletionOutcome" | "cleanup" | "cleanupOutcome"): void {
  vi.spyOn(ActivityLog.prototype, method).mockImplementation(boom);
}

/** A provider that answers only when told to. */
export class SlowProvider extends DisclosureSpy {
  answer: (() => void) | undefined;
  slow: "generation" | "summary" | undefined;
  #wait = () => new Promise<void>((resolve) => (this.answer = resolve));

  override async generateApp(input: Parameters<DisclosureSpy["generateApp"]>[0]) {
    const output = await super.generateApp(input);
    if (this.slow === "generation") await this.#wait();
    return output;
  }

  override async summarizeEmails(payload: Parameters<DisclosureSpy["summarizeEmails"]>[0]) {
    const output = await super.summarizeEmails(payload);
    if (this.slow === "summary") await this.#wait();
    return output;
  }
}
