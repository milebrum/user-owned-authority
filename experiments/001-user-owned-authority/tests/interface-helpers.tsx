import { renderToStaticMarkup } from "react-dom/server";
import { expect } from "vitest";
import { RuntimeAnswerError, type appApi, type shellApi } from "../renderer/api.ts";
import type { Action, AppSession } from "../renderer/app-session.ts";
import { AppView } from "../renderer/AppView.tsx";
import { ShellSession } from "../renderer/shell-session.ts";
import { CAPABILITIES } from "../runtime/capabilities/registry.ts";
import { ADAPT_REQUEST, DEMO_REQUEST, EVOLVE_REQUEST } from "../runtime/intelligence/stub.ts";
import { OperationError } from "../runtime/runtime.ts";
import { createTestRuntime, DisclosureSpy } from "./helpers.ts";

export const SUBJECT = "Community workshop: can you speak?";
export const SUMMARY = "A SUMMARY OF THE EMAIL";

/**
 * The state classes of the shell over the actual runtime, without a browser. A test can hold back any
 * answer and deliver it later.
 */
export async function setup() {
  const provider = new DisclosureSpy(() => ({ summary: SUMMARY }));
  const context = createTestRuntime(provider);
  const { runtime } = context;
  const { appId } = await runtime.createApp(DEMO_REQUEST);
  runtime.approve(appId, "email.read", 1);
  runtime.approve(appId, "calendar.read", 1);
  runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] });
  runtime.approveUse(appId, { version: 1, action: "summarize" });
  await runtime.modifyApp(appId, EVOLVE_REQUEST);
  await runtime.modifyApp(appId, ADAPT_REQUEST);
  runtime.approve(appId, "email.draft.create", 3);
  runtime.approveUse(appId, { version: 3, action: "draft-follow-up" });

  const held = new Map<string, { answers: (() => void)[] }>();
  const failing = new Map<string, Error>();
  const calls: string[] = [];
  /** The runtime works at once, like a server. Only its answer can be held back. */
  async function answer<T>(name: string, work: () => T | Promise<T>): Promise<T> {
    calls.push(name);
    const hold = held.get(name);
    const failure = failing.get(name);
    let result: T;
    try {
      if (failure) throw failure;
      result = structuredClone(await work());
    } catch (error) {
      throw error instanceof OperationError ? new RuntimeAnswerError(error.message) : error;
    }
    if (hold) await new Promise<void>((resolve) => hold.answers.push(resolve));
    return result;
  }
  const shell: typeof shellApi = {
    capabilities: () => answer("capabilities", () => CAPABILITIES),
    apps: () => answer("apps", () => runtime.listApps()),
    activity: () => answer("activity", () => runtime.activity()),
    create: (request) => answer("create", () => runtime.createApp(request)),
    modify: (id, request) => answer("modify", () => runtime.modifyApp(id, request)),
    unresolvedChanges: () => answer("unresolvedChanges", () => runtime.unresolvedChanges()),
    approve: (id, version, capability) => answer("approve", () => runtime.approve(id, capability, version)),
    approveDisclosure: (id, version, allowClasses) =>
      answer("approveDisclosure", () => runtime.approveDisclosure(id, { version, allowClasses })),
    approveUse: (id, version, action) => answer("approveUse", () => runtime.approveUse(id, { version, action })),
    revoke: (id, version, capability) => answer("revoke", () => runtime.revoke(id, { version, capability })),
    deletions: () => answer("deletions", () => runtime.deletions()),
    deleteApp: (id, version) => answer("deleteApp", () => runtime.deleteApp(id, { version })),
    cleanUpDeletion: (id) => answer("cleanUpDeletion", () => runtime.cleanUpDeletion(id, {})),
  };
  const app: typeof appApi = {
    readWidget: (id, widget) => answer("read", () => runtime.readWidget(id, widget)),
    disclose: (id, action, records) => answer("disclose", () => runtime.disclose(id, { action, records })),
    send: (id, action, record) => answer("send", () => runtime.send(id, { action, record })),
    draft: (id, action, record) => answer("draft", () => runtime.draft(id, { action, record })),
  };
  const session = new ShellSession({ shell, app });
  /** Opens the shell, which selects nothing, and then selects the app as the user would. */
  async function open(): Promise<void> {
    await session.start();
    session.select(appId);
  }
  const selected = () => session.snapshot().apps.find((item) => item.appId === session.snapshot().selectedId)!;
  return {
    ...context,
    provider,
    appId,
    session,
    open,
    /** What a reload of the page gives: new state over the same runtime. */
    reload: () => new ShellSession({ shell, app }),
    selected,
    calls,
    failing,
    view: () => session.snapshot().view!,
    action: (id: string): Action => selected().definition.actions.find((item) => item.id === id)!,
    /** Holds only the next answer of this kind, so that later ones overtake it. */
    holdNext(name: string) {
      const hold = { answers: [] as (() => void)[] };
      held.set(name, hold);
      const push = hold.answers.push.bind(hold.answers);
      hold.answers.push = (...answers) => {
        held.delete(name);
        return push(...answers);
      };
      return async () => {
        expect(hold.answers).toHaveLength(1);
        hold.answers[0]!();
        await settle();
      };
    },
    /** Holds every answer of this kind from now on. The returned function delivers those held so far, and stops holding. */
    hold(name: string) {
      const hold = { answers: [] as (() => void)[] };
      held.set(name, hold);
      return async () => {
        held.delete(name);
        for (const release of hold.answers) release();
        await settle();
      };
    },
  };
}

/** Lets every answer that is not held back arrive. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
export const show = (view: AppSession) => renderToStaticMarkup(<AppView session={view} />);
export const EMPTY = { results: [], actions: {}, error: "" };
