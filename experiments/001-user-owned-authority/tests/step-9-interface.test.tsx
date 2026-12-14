import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Activity } from "../renderer/Activity.tsx";
import { DeleteControl, DeletionConsequences, DeletionMessage, DeletionNotice } from "../renderer/Deletion.tsx";
import { emptyView, NotCurrent, UnresolvedChanges } from "../renderer/Shell.tsx";
import type { DeletionStatus } from "../runtime/runtime.ts";
import { EMPTY, settle, setup, show, SUBJECT, SUMMARY } from "./interface-helpers.tsx";
import { createFullApp, failAt, failToLog } from "./step-9-helpers.ts";

// INTERFACE STATE, without a browser (spec section 8, D21), and RENDERING (D22). Nobody clicks, and
// no component is mounted. What the screen shows is not what enforces authority.

afterEach(() => vi.restoreAllMocks());

/** Two apps. The first is selected. */
async function started() {
  const t = await setup();
  const other = await createFullApp(t.runtime);
  await t.open();
  await settle();
  return { ...t, other, state: () => t.session.snapshot(), ids: () => t.session.snapshot().apps.map(({ appId }) => appId) };
}

const none = () => {};
const notice = (deletion: DeletionStatus, busy = false) =>
  renderToStaticMarkup(<DeletionNotice deletion={deletion} busy={busy} onDelete={none} onCleanUp={none} />);

describe("answers that arrive after a deletion (D21)", () => {
  it("clears the app when the deletion begins, before its answer, and then selects no app", async () => {
    const t = await started();
    const old = t.view();
    await old.run(t.action("summarize"), ["email-03"]);
    expect(show(old)).toContain(SUMMARY);
    const deliver = t.hold("deleteApp");
    const deleting = t.session.deleteApp(t.selected());
    expect(old.snapshot()).toEqual(EMPTY);
    expect(t.state()).toMatchObject({ deleting: true, current: false, view: undefined });
    await settle();
    await deliver();
    await deleting;
    await settle();
    expect(t.state()).toMatchObject({ deleting: false, current: true, view: undefined, deletions: [], error: "" });
    expect(t.state().selectedId).toBeUndefined();
    expect(t.ids()).toEqual([t.other]);
    expect(t.state().deletion).toMatchObject({ appId: t.appId, result: { outcome: "deleted" } });

    await t.session.refresh();
    expect(t.state().selectedId).toBeUndefined(); // Not later either.
    t.session.select(t.other);
    await settle();
    expect(show(t.view())).toContain(SUBJECT);
  });

  it("ignores an app list from before the deletion that arrives last", async () => {
    const t = await started();
    const deliver = t.holdNext("apps");
    const refreshing = t.session.refresh(); // Its answer still contains the app and its grants.
    await settle();
    await t.session.deleteApp(t.selected());
    await settle();
    expect(t.ids()).toEqual([t.other]);
    await deliver();
    await refreshing;
    expect(t.ids()).toEqual([t.other]);
    expect(t.state().view).toBeUndefined();
    expect(t.state().selectedId).toBeUndefined();
  });

  it("ignores an app list that arrives while the deletion is still running", async () => {
    const t = await started();
    const deliverList = t.holdNext("apps");
    const refreshing = t.session.refresh();
    await settle();
    const deliver = t.hold("deleteApp");
    const deleting = t.session.deleteApp(t.selected());
    await settle();
    await deliverList();
    await refreshing;
    expect(t.state()).toMatchObject({ current: false, view: undefined });
    await deliver();
    await deleting;
    expect(t.ids()).toEqual([t.other]);
  });

  it("ignores records and summaries that arrive last", async () => {
    const t = await started();
    const old = t.view();
    const deliverSummary = t.holdNext("disclose");
    const running = old.run(t.action("summarize"), ["email-03"]);
    const deliverRecords = t.hold("read");
    const loading = old.load();
    await settle();
    await t.session.deleteApp(t.selected());
    await settle();
    await deliverSummary();
    await deliverRecords();
    await Promise.all([running, loading]);
    expect(t.provider.payloads).toHaveLength(1); // The data had left. Only the screen forgets it.
    expect(old.snapshot()).toEqual(EMPTY);
    expect(show(old)).not.toContain(SUBJECT);
    expect(show(old)).not.toContain(SUMMARY);
    expect(t.state().view).toBeUndefined();
  });

  it("ignores an older activity list that arrives last", async () => {
    const t = await started();
    const deliver = t.holdNext("activity");
    const refreshing = t.session.refresh();
    await settle();
    await t.session.deleteApp(t.selected());
    await settle();
    await deliver();
    await refreshing;
    expect(t.state().activity).toEqual(t.runtime.activity());
    expect(t.state().activity.some(({ reason }) => reason === "app_deleted")).toBe(true);
  });

  it("a change that finishes after the deletion does not bring the app back", async () => {
    const t = await started();
    let answer = none;
    const { definition } = t.selected();
    t.provider.generate = () => new Promise((resolve) => (answer = () => resolve(definition)));
    const changing = t.session.modify(t.selected(), "x");
    await settle();
    await t.session.deleteApp(t.selected()); // Does not wait for the change.
    answer();
    await changing;
    await settle();
    expect(t.ids()).toEqual([t.other]);
    expect(t.state().selectedId).toBeUndefined();
    expect(t.state().error).toContain("was deleted while this change was being prepared");
  });
});

describe("the shell around a deletion", () => {
  it("shows an unfinished deletion, keeps the app closed, and finishes when the user repeats it", async () => {
    const t = await started();
    failAt("permissions");
    await t.session.deleteApp(t.selected());
    vi.restoreAllMocks();
    await settle();
    expect(t.state()).toMatchObject({ current: true, view: undefined, selectedId: t.appId });
    expect(t.session.isBlocked(t.appId)).toBe(true);
    expect(t.session.isBlocked(t.other)).toBe(false);
    expect(renderToStaticMarkup(<DeletionMessage report={t.state().deletion!} />)).toContain("its permissions are still stored");
    const [deletion] = t.state().deletions;
    expect(deletion).toMatchObject({ appId: t.appId, state: "unfinished_with_authority" });
    t.session.select(t.appId);
    expect(t.state().view).toBeUndefined();
    expect(t.calls.filter((name) => name === "deleteApp")).toHaveLength(1); // Never repeated by itself.

    await t.session.deleteApp({ appId: deletion!.appId, version: deletion!.version! });
    expect(t.state()).toMatchObject({ deletions: [], deletion: { result: { outcome: "deleted" } } });
    expect(t.ids()).toEqual([t.other]);
  });

  it("offers leftover files for cleanup, separately from the deletion", async () => {
    const t = await started();
    failAt("cleanup");
    await t.session.deleteApp(t.selected());
    vi.restoreAllMocks();
    expect(t.ids()).toEqual([t.other]);
    expect(t.state().selectedId).toBeUndefined();
    expect(t.state().deletions).toMatchObject([{ state: "cleanup_incomplete" }]);
    await t.session.cleanUpDeletion(t.appId);
    expect(t.state()).toMatchObject({ deletions: [], deletion: { appId: t.appId, cleaned: true } });
  });

  it("calls the result unknown if the runtime did not answer, and then shows what is stored", async () => {
    const t = await started();
    t.failing.set("deleteApp", new TypeError("Failed to fetch"));
    await t.session.deleteApp(t.selected());
    expect(renderToStaticMarkup(<DeletionMessage report={t.state().deletion!} />)).toContain("it is unknown what was deleted");
    expect(t.ids()).toHaveLength(2);
    expect(t.selected().appId).toBe(t.appId); // It was not deleted, and is shown again.
    expect(t.state().deletions).toEqual([]);
  });

  it("runs one deletion or revocation at a time", async () => {
    const t = await started();
    const app = t.selected();
    const deliver = t.hold("deleteApp");
    const deleting = t.session.deleteApp(app);
    await t.session.deleteApp(app);
    await t.session.revoke(app, "email.read");
    await t.session.approve(app, "email.read");
    await t.session.cleanUpDeletion(app.appId);
    await settle();
    expect(t.calls.filter((name) => ["deleteApp", "revoke", "approve", "cleanUpDeletion"].includes(name))).toEqual(["deleteApp"]);
    await deliver();
    await deleting;
  });
});

describe("rendering (D22)", () => {
  it("confirms the full identity, all versions and authority, and that user data stays", async () => {
    const t = await setup();
    const [app] = t.runtime.listApps();
    const closed = renderToStaticMarkup(<DeleteControl app={app!} onDelete={none} />);
    expect(closed).toBe("<p><button>Delete this app…</button></p>"); // Nothing to confirm before a first click.
    const html = renderToStaticMarkup(<DeletionConsequences app={app!} />);
    for (const part of [
      `<code>${t.appId}</code>, reviewed at v3`, "all its stored versions, including any made since you reviewed it", "including any approved since",
      "email.read", "calendar.read", "external_ai.send</code> for: public", "email.draft.create", "Summarize emails", "Create a fixed follow-up draft",
      "does <strong>not</strong> delete <strong>your data</strong>", "including drafts this app created", "not secure erasure",
    ]) expect(html).toContain(part);
    expect(html).not.toContain(app!.definition.title);
    for (const { label } of app!.definition.actions) expect(html).not.toContain(label);
  });

  it("distinguishes every state, says when no outcome was recorded, and offers only what applies", () => {
    const base = { appId: "app_12345678-0000-4000-8000-000000000000", version: 3, startedAt: "2026-12-13T10:00:00.000Z" };
    const states: [DeletionStatus["state"], string, string | null][] = [
      ["unfinished_with_authority", "so are its permissions", "Delete app_12345678 again"],
      ["unfinished_without_authority", "without any permissions", "Delete app_12345678 again"],
      ["cleanup_incomplete", "old definition files remain", "Delete the old files of app_12345678"],
      ["deleted", "shows that the app is deleted", null],
      ["inconsistent", "inconsistent", null],
    ];
    for (const [state, text, button] of states) {
      const html = notice({ ...base, state, outcome: null });
      expect(html).toContain(base.appId);
      expect(html).toContain(text);
      expect(html).toContain("proves neither success nor failure");
      expect([...html.matchAll(/<button>(.*?)<\/button>/g)].map(([, label]) => label)).toEqual(button ? [button] : []);
    }
    expect(notice({ ...base, state: "unfinished_with_authority", outcome: "deletion_failed_authority_stored" })).not.toContain("proves neither");
    expect(notice({ ...base, state: "cleanup_incomplete", outcome: null }, true)).toContain("<button disabled");
    const stray = notice({ ...base, version: null, startedAt: null, state: "inconsistent", outcome: null });
    expect(stray).toContain("No request to delete");
    expect(stray).not.toContain("<button");
  });

  it("says what was removed, and explains an empty app view", async () => {
    const result = { outcome: "deleted", appId: "app_x", reviewedVersion: 2, version: 3, grantsRemoved: ["calendar.read"], usesRemoved: [], versionsRemoved: [1, 2, 3] } as const;
    const html = renderToStaticMarkup(
      <DeletionMessage report={{ appId: "app_x", result: { ...result, grantsRemoved: [...result.grantsRemoved], usesRemoved: [], versionsRemoved: [...result.versionsRemoved] } }} />,
    );
    for (const part of ["with v1, v2, v3", "Your data is unchanged", "from v2 to v3", "Permissions removed: calendar.read"]) expect(html).toContain(part);
    expect(renderToStaticMarkup(<DeletionMessage report={{ appId: "app_x", cleaned: true }} />)).toContain("old definition files");
    expect(renderToStaticMarkup(<NotCurrent revoking={false} deleting onReload={none} />)).toBe("<p>Deleting…</p>");
    const { runtime } = await setup();
    const apps = runtime.listApps();
    expect(emptyView({ current: false, apps }, false)).toContain("until the current permissions are loaded");
    expect(emptyView({ current: true, apps }, true)).toContain("asked to delete this app");
    expect(emptyView({ current: true, apps }, false)).toBe("No app is selected.");
    expect(emptyView({ current: true, apps: [] }, false)).toBe("No app yet.");
  });

  it("keeps the history and old notices of a deleted app readable", async () => {
    const t = await started();
    const change = { changeId: "c", appId: t.appId, fromVersion: 2, version: 3, startedAt: "2026-12-13T10:00:00.000Z" };
    const count = t.runtime.activity().length;
    t.runtime.revoke(t.appId, { version: 2, capability: "email.read" });
    failAt("cleanup");
    t.runtime.deleteApp(t.appId, { version: 2 });
    vi.restoreAllMocks();
    failToLog("cleanupOutcome");
    expect(() => t.runtime.cleanUpDeletion(t.appId, {})).toThrow();
    expect(t.runtime.listApps().some(({ appId }) => appId === t.appId)).toBe(false);
    const entries = t.runtime.activity();
    const html = renderToStaticMarkup(<Activity entries={entries} />);
    expect(html.match(/<li/g)).toHaveLength(count + 5);
    for (const { reason } of entries) expect(html).toContain(renderToStaticMarkup(<>{reason}</>));
    expect(html).toContain("deletion_requested (reviewed v2, current v3): calendar.read, external_ai.send, email.draft.create; v1, v2, v3");
    expect(html).toContain("app_deleted_cleanup_incomplete (reviewed v2, current v3): removed calendar.read, external_ai.send, email.draft.create; v1, v2, v3");
    expect(html).toContain("cleanup_requested");
    expect(renderToStaticMarkup(<UnresolvedChanges changes={[change]} />)).toContain(`${t.appId}</code> from v2 to v3`);
    expect(renderToStaticMarkup(<UnresolvedChanges changes={[change]} />)).toContain("If the app still exists");
  });
});
