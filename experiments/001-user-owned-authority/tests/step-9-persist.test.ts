import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { appApi } from "../renderer/api.ts";
import { assessDeletion, type StoredAppState } from "../runtime/apps/deletion.ts";
import { AppDefinition } from "../runtime/apps/schema.ts";
import { AppStore } from "../runtime/apps/store.ts";
import { DEMO_REQUEST } from "../runtime/intelligence/stub.ts";
import { Runtime } from "../runtime/runtime.ts";
import { DisclosureSpy, validDefinition } from "./helpers.ts";
import { createFullApp, failAt, failToLog, PUBLIC, setup, SlowProvider, tree } from "./step-9-helpers.ts";

afterEach(() => vi.restoreAllMocks());

const SUMMARIZE = { task: "summarize_emails", target: "needsReply", trigger: "manual" };
const DRAFT = { task: "create_fixed_follow_up_draft", target: "needsReply", trigger: "manual" };
const ALL_AUTHORITY = [
  { capability: "email.read" },
  { capability: "calendar.read" },
  { capability: "external_ai.send" },
  { capability: "external_ai.send", use: SUMMARIZE },
  { capability: "email.draft.create" },
  { capability: "email.draft.create", use: DRAFT },
];
const UNKNOWN = "app_00000000-0000-4000-8000-000000000000";
const BLOCKED = /^You asked to delete this app, and the deletion is not finished/;

describe("step 9: persist", () => {
  it("D1. removes every version and all authority, and logs what was removed", async () => {
    const t = await setup();
    expect(t.remove()).toEqual({
      outcome: "deleted",
      appId: t.appId,
      reviewedVersion: 3,
      version: 3,
      grantsRemoved: ["email.read", "calendar.read", "external_ai.send", "email.draft.create"],
      usesRemoved: [expect.stringMatching(/^Summarize emails/), expect.stringMatching(/^Create a fixed follow-up draft/)],
      versionsRemoved: [1, 2, 3],
    });
    expect([existsSync(t.active()), existsSync(t.leftover())]).toEqual([false, false]);
    expect(t.permissions()).toEqual({});
    expect(t.runtime.listApps()).toEqual([]);
    expect(t.runtime.deletions()).toEqual([]);
    const [intention, outcome] = t.last(2);
    const common = { appId: t.appId, version: 3, reviewedVersion: 3, capability: null, operationId: expect.any(String) };
    expect(intention).toEqual({
      timestamp: expect.any(String), ...common, kind: "deletion", reason: "deletion_requested",
      toRemove: ALL_AUTHORITY, versionsToRemove: [1, 2, 3],
    });
    expect(outcome).toEqual({
      timestamp: expect.any(String), ...common, kind: "deletion_outcome", reason: "app_deleted",
      removed: ALL_AUTHORITY, versionsRemoved: [1, 2, 3],
    });
    expect(outcome).toMatchObject({ operationId: (intention as { operationId: string }).operationId });
  });

  it("D2. leaves every data file byte-identical, and the app's draft keeps its origin", async () => {
    const t = await setup();
    expect(t.operate().draft()).toEqual({ allowed: true, outcome: "stored" });
    const [data, history] = [t.data(), t.runtime.activity()];
    t.remove();
    expect(t.data()).toEqual(data);
    const drafts = JSON.parse(data["drafts.json"]!);
    expect(drafts).toEqual([expect.objectContaining({ appId: t.appId, version: 3, sourceEmailId: PUBLIC })]);
    expect(t.runtime.activity().slice(0, history.length)).toEqual(history);
  });

  it("D3. leaves another app with the same authority as it was, and working", async () => {
    const t = await setup();
    const other = await createFullApp(t.runtime);
    const definitions = tree(t.active(other));
    const entry = t.permissions()[other];
    t.remove();
    expect(tree(t.active(other))).toEqual(definitions);
    expect(t.permissions()).toEqual({ [other]: entry });
    const o = t.operate(t.runtime, other);
    expect(o.read()).toMatchObject({ allowed: true });
    expect(await o.disclose()).toMatchObject({ allowed: true, outcome: "succeeded" });
    expect(o.draft()).toEqual({ allowed: true, outcome: "stored" });
    expect(o.approve()).toMatchObject({ appId: other });
  });

  it("D4. refuses every valid request that names the deleted app, and changes nothing", async () => {
    const t = await setup();
    const o = t.operate();
    expect(o.read()).toMatchObject({ allowed: true });
    expect(await o.disclose()).toMatchObject({ allowed: true });
    expect(o.draft()).toMatchObject({ allowed: true });
    t.remove();
    const [stored, data, inputs] = [t.stored(), t.data(), t.provider.inputs.length];
    const requests = [
      o.read, o.disclose, o.draft, () => o.send("x"), o.approve, o.approveDisclosure, o.approveUse, o.modify,
      () => t.runtime.revoke(t.appId, { version: 3, capability: "email.read" }),
      () => t.remove(),
    ];
    for (const request of requests) {
      await expect((async () => request())()).rejects.toMatchObject({ code: "not_found", message: "Unknown app" });
      expect(t.last()).toMatchObject([{ kind: "runtime_refusal", reason: "unknown_app", appId: null }]);
    }
    expect([t.stored(), t.data(), t.provider.inputs.length, t.provider.payloads.length]).toEqual([stored, data, inputs, 1]);
  });

  it("D5. stays deleted after a restart, which writes nothing", async () => {
    const t = await setup();
    t.remove();
    const state = t.state();
    const again = t.restart();
    expect([again.listApps(), again.deletions()]).toEqual([[], []]);
    expect(t.state()).toEqual(state);
    expect(() => t.operate(again).read()).toThrow("Unknown app");
  });

  it("D6. accepts an older stored version, removes what is stored now and logs both versions", async () => {
    const t = await setup();
    expect(() => t.runtime.approve(t.appId, "calendar.read", 1)).toThrow(/changed since you reviewed it/);
    expect(t.remove(1)).toMatchObject({ outcome: "deleted", reviewedVersion: 1, version: 3, versionsRemoved: [1, 2, 3] });
    expect(t.last(2)).toMatchObject([{ reviewedVersion: 1, version: 3, toRemove: ALL_AUTHORITY }, { reviewedVersion: 1, version: 3 }]);
  });

  it.each([
    ["no body", undefined, "invalid_deletion"],
    ["an empty body", {}, "invalid_deletion"],
    ["a text version", { version: "3" }, "invalid_deletion"],
    ["version 0", { version: 0 }, "invalid_deletion"],
    ["an extra field", { version: 3, keepGrants: true }, "invalid_deletion"],
    ["a later version", { version: 4 }, "unknown_version"],
    ["a version missing from the history", { version: 2 }, "unknown_version"],
  ])("D7. refuses %s", async (_, request, reason) => {
    const t = await setup();
    rmSync(join(t.active(), "v2.json"));
    const stored = t.stored();
    expect(() => t.runtime.deleteApp(t.appId, request)).toThrow();
    expect(t.last()).toMatchObject([{ kind: "runtime_refusal", reason, appId: t.appId }]);
    expect(t.stored()).toEqual(stored);
    expect(t.operate().read()).toMatchObject({ allowed: true }); // Not blocked.
  });

  it("D7, D17. refuses unknown, path-like and malformed IDs for deletion and cleanup", async () => {
    const t = await setup();
    const stored = t.stored();
    const ids = [UNKNOWN, "", ".", "..", "../data", `../apps/${t.appId}`, `${t.appId}/`, `${t.appId}/..`, `${t.appId}\n`, t.appId.toUpperCase(), "__proto__"];
    for (const id of ids) {
      for (const operation of [() => t.remove(3, id), () => t.cleanUp(id)]) {
        expect(operation).toThrow("Unknown app");
        expect(t.last()).toMatchObject([{ reason: "unknown_app", appId: null }]);
      }
    }
    expect(t.stored()).toEqual(stored);
  });

  it("D9. no definition can declare deletion or cleanup, and the app view has neither", () => {
    const base = validDefinition();
    for (const name of ["app.delete", "deletion", "cleanup", "deleteApp"]) {
      // Each rule on its own: neither hides that the other is missing.
      const issues = (definition: object) =>
        AppDefinition.safeParse(definition).error?.issues.map(({ code, path }) => [code, path.join(".")]);
      expect(issues({ ...base, actions: [{ ...base.actions[0]!, capability: name }] })).toEqual([["invalid_value", "actions.0.capability"]]);
      expect(issues({ ...base, requests: [...base.requests, name] })).toEqual([["invalid_value", "requests.3"]]);
      expect(AppDefinition.safeParse({ ...base, [name]: true }).success).toBe(false);
    }
    expect(Object.keys(appApi).sort()).toEqual(["disclose", "draft", "readWidget", "send"]);
    for (const file of ["AppView.tsx", "app-session.ts"]) {
      expect(readFileSync(join(import.meta.dirname, "../renderer", file), "utf8")).not.toMatch(/shellApi|shell\/|delet/i);
    }
  });
});

describe("failures (D10, INJECTED)", () => {
  it("removes nothing and does not block the app if the intention cannot be logged", async () => {
    const t = await setup();
    const state = t.state();
    failToLog("deletion");
    expect(() => t.remove()).toThrow("This request removed nothing, because it could not be logged");
    expect(t.state()).toEqual(state);
    expect(t.runtime.deletions()).toEqual([]);
    expect(t.operate().read()).toMatchObject({ allowed: true });
  });

  it("logs the intention before it removes anything", async () => {
    const t = await setup();
    const seen: unknown[] = [];
    vi.spyOn(AppStore.prototype, "moveToDeleting").mockImplementation(() => {
      seen.push(t.last()[0]?.reason, t.permissions()); // The authority is gone before the definitions are.
    });
    expect(() => t.remove()).toThrow();
    expect(seen).toEqual(["deletion_requested", {}]);
  });

  // The stored state decides, not the step that threw: the rows with "after" took effect before they failed.
  const CASES = [
    ["permissions", "before", "deletion_failed_authority_stored", "unfinished_with_authority", /not deleted, and its permissions are still stored/],
    ["permissions", "after", "deletion_failed_no_authority_stored", "unfinished_without_authority", /not deleted\. It has no permissions stored/],
    ["rename", "before", "deletion_failed_no_authority_stored", "unfinished_without_authority", /not deleted\. It has no permissions stored/],
    ["rename", "after", "app_deleted_cleanup_incomplete", "cleanup_incomplete", /was deleted, but some of its old definition files remain/],
    ["cleanup", "before", "app_deleted_cleanup_incomplete", "cleanup_incomplete", /was deleted, but some of its old definition files remain/],
    ["cleanup", "after", "app_deleted", "deleted", /^The app was deleted/],
  ] as const;

  it.each(CASES)("reports what is stored if %s fails %s it took effect", async (step, when, reason, state) => {
    const t = await setup();
    const [data, message] = [t.data(), CASES.find((item) => item[0] === step && item[1] === when)![4]];
    failAt(step, when);
    const gone = state === "cleanup_incomplete" || state === "deleted";
    const removed = state === "unfinished_with_authority" ? [] : ALL_AUTHORITY;
    const versionsRemoved = gone ? [1, 2, 3] : [];
    if (gone) expect(t.remove()).toMatchObject({ outcome: state, versionsRemoved, usesRemoved: [expect.any(String), expect.any(String)] });
    else expect(() => t.remove()).toThrow(message);
    expect(t.last()).toMatchObject([{ kind: "deletion_outcome", reason, removed, versionsRemoved }]);
    expect(t.permissions()[t.appId]?.length ?? 0).toBe(state === "unfinished_with_authority" ? 4 : 0);
    expect([existsSync(t.active()), existsSync(t.leftover())]).toEqual([!gone, state === "cleanup_incomplete"]);
    expect(t.runtime.deletions()).toEqual(
      state === "deleted" ? [] : [{ appId: t.appId, version: 3, startedAt: expect.any(String), state, outcome: reason }],
    );
    expect(t.data()).toEqual(data);
  });

  it.each(CASES)("says so too if %s fails %s it took effect and the outcome cannot be logged", async (step, when, _, state, message) => {
    const t = await setup();
    failAt(step, when);
    failToLog("deletionOutcome");
    let error: unknown;
    try {
      t.remove();
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ code: "unavailable", message: expect.stringMatching(message) });
    expect((error as Error).message).toMatch(/\. This result could not be logged$/);
    expect(t.last()).toMatchObject([{ reason: "deletion_requested" }]);
    // A missing outcome proves nothing. What is stored tells the four states apart.
    expect(t.restart().deletions()).toMatchObject([{ appId: t.appId, state, outcome: null }]);
  });

  it("D13. tells a complete deletion with a missing outcome from an unfinished one", async () => {
    const t = await setup();
    const other = await createFullApp(t.runtime);
    failToLog("deletionOutcome");
    expect(() => t.remove()).toThrow("The app was deleted. This result could not be logged");
    failAt("rename");
    expect(() => t.remove(3, other)).toThrow(/^The app was not deleted/);
    expect(t.runtime.deletions()).toMatchObject([
      { appId: t.appId, state: "deleted", outcome: null },
      { appId: other, state: "unfinished_without_authority", outcome: null },
    ]);
    expect(() => t.operate().read()).toThrow("Unknown app");
    expect(() => t.operate(t.runtime, other).read()).toThrow(BLOCKED);
  });

  it.each([true, false])("does not claim a result that it could not establish (outcome logged: %s)", async (logged) => {
    const t = await setup();
    failAt("rename", "after");
    const locate = vi.spyOn(AppStore.prototype, "locate");
    vi.spyOn(AppStore.prototype, "removeLeftover").mockImplementation(() => {});
    vi.spyOn(AppStore.prototype, "moveToDeleting").mockImplementation(() => {
      locate.mockImplementation(() => {
        throw new Error("Injected failure");
      });
    });
    if (!logged) failToLog("deletionOutcome");
    expect(() => t.remove()).toThrow(/what it removed could not be established.*finished(\. This result could not be logged)?$/);
    const [entry] = t.last();
    if (logged) {
      expect(entry).toMatchObject({ reason: "deletion_failed_state_unknown" });
      expect(entry).not.toHaveProperty("removed");
      expect(entry).not.toHaveProperty("versionsRemoved");
    } else expect(entry).toMatchObject({ reason: "deletion_requested" });
  });

  it("starts nothing if the permissions cannot be read", async () => {
    const t = await setup();
    writeFileSync(t.permissionsPath, "corrupt");
    const stored = t.stored();
    expect(() => t.remove()).toThrow("The stored permissions cannot be read");
    expect(t.last()).toMatchObject([{ reason: "state_unreadable" }]);
    expect(t.stored()).toEqual(stored);
  });

  it("REACHABLE: a folder that the system refuses to rename leaves the app without authority, and blocked", async () => {
    const t = await setup();
    const apps = join(t.stateDir, "apps");
    chmodSync(apps, 0o555);
    onTestFinished(() => chmodSync(apps, 0o755));
    expect(() => t.remove()).toThrow(/It has no permissions stored/);
    expect(t.permissions()).toEqual({});
    expect(() => t.operate().read()).toThrow(BLOCKED);
    chmodSync(apps, 0o755);
    expect(t.remove()).toMatchObject({ outcome: "deleted", grantsRemoved: [] });
  });
});

describe("an unfinished deletion blocks the app (D11)", () => {
  type T = Awaited<ReturnType<typeof setup>>;
  const ENTRY_POINTS = {
    readWidget: (t: T, r: Runtime) => t.operate(r).read(),
    disclose: (t: T, r: Runtime) => t.operate(r).disclose(),
    send: (t: T, r: Runtime) => t.operate(r).send(),
    draft: (t: T, r: Runtime) => t.operate(r).draft(),
    approve: (t: T, r: Runtime) => t.operate(r).approve(),
    approveDisclosure: (t: T, r: Runtime) => t.operate(r).approveDisclosure(),
    approveUse: (t: T, r: Runtime) => t.operate(r).approveUse(),
    modifyApp: (t: T, r: Runtime) => t.operate(r).modify(),
  };
  const names = Object.keys(ENTRY_POINTS) as (keyof typeof ENTRY_POINTS)[];

  // The authority is still stored, so without the block every one of these requests would succeed.
  describe.each(["a recorded failure", "a missing outcome"])("after %s", (kind) => {
    it.each(names)("refuses %s, also after a restart", async (name) => {
      const t = await setup(new DisclosureSpy(), name === "send" ? 2 : 3);
      const request = ENTRY_POINTS[name];
      if (name !== "modifyApp") expect(await request(t, t.runtime)).not.toMatchObject({ allowed: false }); // It works before.
      const reviewed = name === "send" ? 2 : 3;
      failAt("permissions");
      if (kind === "a missing outcome") failToLog("deletionOutcome");
      expect(() => t.remove(reviewed)).toThrow(/permissions are still stored/);
      vi.restoreAllMocks();
      const [stored, data] = [t.stored(), t.data()];
      const calls = [t.provider.inputs.length, t.provider.payloads.length];
      for (const runtime of [t.runtime, t.restart()]) {
        await expect((async () => request(t, runtime))()).rejects.toMatchObject({ message: expect.stringMatching(BLOCKED) });
        expect(t.last()).toMatchObject([{ kind: "runtime_refusal", reason: "deletion_incomplete", appId: t.appId }]);
      }
      expect([t.stored(), t.data()]).toEqual([stored, data]);
      expect([t.provider.inputs.length, t.provider.payloads.length]).toEqual(calls);
    });
  });

  it("allows only the listed operations, and every operation of the runtime is listed", async () => {
    const names = Object.getOwnPropertyNames(Runtime.prototype).filter((name) => name !== "constructor");
    const reducesAuthority = ["revoke", "deleteApp", "cleanUpDeletion"];
    const inspects = ["listApps", "activity", "unresolvedChanges", "deletions"];
    const namesNoApp = ["createApp", "recordHttpRefusal"];
    expect(names.sort()).toEqual([...Object.keys(ENTRY_POINTS), ...reducesAuthority, ...inspects, ...namesNoApp].sort());

    const t = await setup();
    failAt("permissions");
    expect(() => t.remove()).toThrow();
    vi.restoreAllMocks();
    expect(t.runtime.listApps()).toMatchObject([{ appId: t.appId }]);
    expect(t.runtime.deletions()).toHaveLength(1);
    expect(t.runtime.unresolvedChanges()).toEqual([]);
    expect(t.runtime.revoke(t.appId, { version: 3, capability: "email.read" })).toMatchObject({ outcome: "revoked" });
    expect(t.permissions()[t.appId]).toHaveLength(3);
    expect(() => t.cleanUp()).toThrow(/nothing that can be cleaned up/); // Not blocked, but there is no leftover.
    expect(t.last()).toMatchObject([{ reason: "cleanup_not_available" }]);
    expect(t.remove()).toMatchObject({ outcome: "deleted", grantsRemoved: ["calendar.read", "external_ai.send", "email.draft.create"] });
  });

  it("blocks only the app itself", async () => {
    const t = await setup();
    const other = await createFullApp(t.runtime);
    failAt("permissions");
    expect(() => t.remove()).toThrow();
    expect(t.operate(t.runtime, other).read()).toMatchObject({ allowed: true });
  });

  it.each([
    ["permissions", "unfinished_with_authority", 4],
    ["rename", "unfinished_without_authority", 0],
  ] as const)("D12. completes when repeated after a restart (%s had failed)", async (step, state, grants) => {
    const t = await setup();
    failAt(step);
    expect(() => t.remove()).toThrow();
    expect(() => t.remove()).toThrow(); // Failing again changes nothing.
    const failed = t.last()[0] as { operationId: string };
    vi.restoreAllMocks();
    const before = t.state();
    const again = t.restart();
    expect(again.deletions()).toMatchObject([{ state }]);
    expect(t.state()).toEqual(before); // Neither starting nor looking finishes anything.
    const result = t.remove(3, t.appId, again);
    expect(result).toMatchObject({ outcome: "deleted", versionsRemoved: [1, 2, 3] });
    expect(result.grantsRemoved).toHaveLength(grants);
    expect((t.last()[0] as { operationId: string }).operationId).not.toBe(failed.operationId);
    expect(again.deletions()).toEqual([]);
    expect(t.permissions()).toEqual({});
  });

  it("does not write the permissions when the app has no entry", async () => {
    const t = await setup();
    failAt("rename");
    expect(() => t.remove()).toThrow();
    vi.restoreAllMocks();
    const marker = readFileSync(t.permissionsPath, "utf8").trimEnd(); // A rewrite would add the line break again.
    writeFileSync(t.permissionsPath, marker);
    expect(t.remove()).toMatchObject({ outcome: "deleted", grantsRemoved: [], usesRemoved: [] });
    expect(readFileSync(t.permissionsPath, "utf8")).toBe(marker);
  });

  it("removes an empty entry too", async () => {
    const t = await setup();
    const { appId } = await t.runtime.createApp(DEMO_REQUEST);
    t.runtime.approve(appId, "calendar.read", 1);
    t.runtime.revoke(appId, { version: 1, capability: "calendar.read" });
    expect(t.permissions()[appId]).toEqual([]);
    expect(t.remove(1, appId)).toMatchObject({ outcome: "deleted", grantsRemoved: [] });
    expect(Object.keys(t.permissions())).toEqual([t.appId]);
  });
});

describe("overlaps (D14, D15)", () => {
  async function changing() {
    const provider = new SlowProvider();
    const t = await setup(provider);
    provider.slow = "generation";
    provider.generate = () => validDefinition();
    const change = t.operate().modify();
    const settled = change.then(() => "published", (error: Error) => error.message);
    await vi.waitFor(() => expect(provider.answer).toBeDefined());
    return { ...t, finish: () => (provider.answer!(), settled) };
  }

  it("a change that arrives after the deletion recreates nothing", async () => {
    const t = await changing();
    t.remove();
    const stored = t.stored();
    expect(await t.finish()).toBe("The app was deleted while this change was being prepared, so it was discarded");
    expect(t.stored()).toEqual(stored);
    expect(existsSync(t.active())).toBe(false);
    expect(t.last()).toMatchObject([{ operation: "app.modify", decision: "denied", reason: "app_no_longer_exists", appId: t.appId }]);
  });

  // The definitions are still there, so looking the app up again does not stop this publication.
  it.each(["permissions", "rename"] as const)("a change that arrives during an unfinished deletion is not published (%s had failed)", async (step) => {
    const t = await changing();
    failAt(step);
    expect(() => t.remove()).toThrow();
    vi.restoreAllMocks();
    const stored = t.stored();
    expect(await t.finish()).toMatch(BLOCKED);
    expect(t.stored()).toEqual(stored);
    expect(t.last()).toMatchObject([{ reason: "deletion_incomplete", appId: t.appId }]);
  });

  it("an authorized disclosure completes and is logged after the deletion, and the next is refused", async () => {
    const provider = new SlowProvider();
    const t = await setup(provider);
    provider.slow = "summary";
    const running = t.operate().disclose();
    await vi.waitFor(() => expect(provider.answer).toBeDefined()); // The data has left.
    t.remove();
    provider.answer!();
    expect(await running).toMatchObject({ allowed: true, outcome: "succeeded" });
    expect(t.last()).toMatchObject([{ kind: "provider_event", reason: "provider_succeeded", appId: t.appId }]);
    await expect(t.operate().disclose()).rejects.toThrow("Unknown app");
    expect(provider.payloads).toHaveLength(1);
  });

  it("is one synchronous step, so a second deletion finds nothing", async () => {
    const t = await setup();
    const results = await Promise.allSettled([1, 2].map(async () => t.remove()));
    expect(results.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    expect(t.runtime.activity().filter(({ kind }) => kind === "deletion")).toHaveLength(1);
  });
});

describe("leftover files (D16, D17)", () => {
  /** A real leftover: the deletion ran, and only deleting the files failed. */
  async function withLeftover() {
    const t = await setup();
    const other = await createFullApp(t.runtime);
    failAt("cleanup");
    expect(t.remove()).toMatchObject({ outcome: "cleanup_incomplete" });
    vi.restoreAllMocks();
    const outside = join(t.stateDir, "../outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "v1.json"), "precious");
    return { ...t, other, outside };
  }

  it("keeps the app unusable, and then deletes exactly its folder", async () => {
    const t = await withLeftover();
    expect(t.runtime.listApps().map(({ appId }) => appId)).toEqual([t.other]);
    expect(() => t.operate().read()).toThrow("Unknown app");
    expect(() => t.remove()).toThrow("Unknown app");
    const neighbour = t.leftover(t.other);
    mkdirSync(neighbour);
    const [data, apps, permissions] = [t.data(), tree(join(t.stateDir, "apps")), t.permissions()];
    expect(t.cleanUp(t.appId, t.restart())).toEqual({ outcome: "cleanup_completed", appId: t.appId });
    expect([existsSync(t.leftover()), existsSync(neighbour)]).toEqual([false, true]);
    expect([t.data(), tree(join(t.stateDir, "apps")), t.permissions()]).toEqual([data, apps, permissions]);
    const [intention, outcome] = t.last(2);
    expect([intention, outcome]).toMatchObject([
      { kind: "cleanup", reason: "cleanup_requested", appId: t.appId, version: 3 },
      { kind: "cleanup_outcome", reason: "cleanup_completed", operationId: (intention as { operationId: string }).operationId },
    ]);
    expect(t.runtime.deletions().filter(({ appId }) => appId === t.appId)).toEqual([]);
    expect(() => t.cleanUp()).toThrow(/nothing that can be cleaned up/);
  });

  it("INJECTED: reports a cleanup that cannot be logged, fails, or fails after it took effect", async () => {
    const t = await withLeftover();
    const files = tree(t.leftover());
    const only = () => t.runtime.deletions().find(({ appId }) => appId === t.appId);

    failToLog("cleanup");
    expect(() => t.cleanUp()).toThrow("This request deleted no files, because it could not be logged");
    vi.restoreAllMocks();

    failAt("cleanup");
    expect(() => t.cleanUp()).toThrow("Some old definition files could not be deleted. The app stays deleted");
    expect(t.last()).toMatchObject([{ reason: "cleanup_failed" }]);
    failToLog("cleanupOutcome");
    expect(() => t.cleanUp()).toThrow(/could not be deleted\. The app stays deleted\. This result could not be logged/);
    expect(tree(t.leftover())).toEqual(files);
    expect(only()).toMatchObject({ state: "cleanup_incomplete", outcome: null });
    vi.restoreAllMocks();

    failAt("cleanup", "after");
    failToLog("cleanupOutcome");
    expect(() => t.cleanUp()).toThrow("The old definition files were deleted. This result could not be logged");
    expect(only()).toMatchObject({ state: "deleted", outcome: null });
  });

  it("INJECTED: logs the request before it deletes any file, and does not claim an unknown result", async () => {
    const t = await withLeftover();
    const seen: unknown[] = [];
    vi.spyOn(AppStore.prototype, "removeLeftover").mockImplementation(() => {
      seen.push(t.last()[0]?.reason);
      vi.spyOn(AppStore.prototype, "locate").mockImplementation(() => {
        throw new Error("Injected failure");
      });
    });
    expect(() => t.cleanUp()).toThrow(/could not be established/);
    expect(seen).toEqual(["cleanup_requested"]);
    expect(t.last()).toMatchObject([{ reason: "cleanup_result_unknown" }]);
  });

  it.each([null, undefined, [], { path: "../data" }, { version: 3 }])("refuses the malformed cleanup request %j", async (request) => {
    const t = await withLeftover();
    expect(() => t.runtime.cleanUpDeletion(t.appId, request)).toThrow("Invalid cleanup");
    expect(existsSync(t.leftover())).toBe(true);
  });

  type Leftover = Awaited<ReturnType<typeof withLeftover>>;
  const REQUIREMENTS: [string, (t: Leftover) => void, string][] = [
    ["active definitions exist", (t) => renameSync(t.active(t.other), t.active()), "cleanup_not_available"],
    ["a permissions entry exists", (t) => writeFileSync(t.permissionsPath, JSON.stringify({ [t.appId]: [{ capability: "email.read", grantedAt: "x" }] })), "cleanup_not_available"],
    ["an empty permissions entry exists", (t) => writeFileSync(t.permissionsPath, JSON.stringify({ [t.appId]: [] })), "cleanup_not_available"],
    ["no intention was logged", (t) => writeFileSync(join(t.stateDir, "activity.json"), "[]"), "unknown_app"],
    ["there is no leftover", (t) => rmSync(t.leftover(), { recursive: true }), "cleanup_not_available"],
    ["the leftover is a file", (t) => (rmSync(t.leftover(), { recursive: true }), writeFileSync(t.leftover(), "x")), "cleanup_not_available"],
    ["the leftover is a link", (t) => (rmSync(t.leftover(), { recursive: true }), symlinkSync(t.outside, t.leftover())), "cleanup_not_available"],
    ["the permissions are unreadable", (t) => writeFileSync(t.permissionsPath, "corrupt"), "cleanup_not_available"],
    [
      "the folder of leftovers is a link",
      (t) => (renameSync(join(t.stateDir, "deleting"), join(t.outside, "deleting")), symlinkSync(join(t.outside, "deleting"), join(t.stateDir, "deleting"))),
      "cleanup_not_available",
    ],
  ];
  it.each(REQUIREMENTS)("refuses cleanup, and deletes nothing, if %s", async (_, prepare, reason) => {
    const t = await withLeftover();
    prepare(t);
    const [stored, outside] = [t.stored(), tree(t.outside)];
    expect(() => t.cleanUp()).toThrow();
    expect(t.last()).toMatchObject([{ kind: "runtime_refusal", reason }]);
    expect([t.stored(), tree(t.outside)]).toEqual([stored, outside]);
  });

  it("removes links inside the leftover without following them", async () => {
    const t = await withLeftover();
    symlinkSync(t.outside, join(t.leftover(), "link"));
    symlinkSync(t.dataDir, join(t.leftover(), "data"));
    const [data, outside] = [t.data(), tree(t.outside)];
    t.cleanUp();
    expect([t.data(), tree(t.outside), existsSync(t.leftover())]).toEqual([data, outside, false]);
  });
});

describe("file boundaries of a deletion (D17)", () => {
  it.each(["an empty folder", "a folder with files", "a file", "a link"])("never replaces %s at the destination", async (kind) => {
    const t = await setup();
    const outside = join(t.stateDir, "../outside");
    mkdirSync(outside);
    mkdirSync(join(t.stateDir, "deleting"));
    if (kind === "a file") writeFileSync(t.leftover(), "x");
    else if (kind === "a link") symlinkSync(outside, t.leftover());
    else mkdirSync(t.leftover());
    if (kind === "a folder with files") writeFileSync(join(t.leftover(), "v1.json"), "old");
    const [before, definitions] = [tree(join(t.stateDir, "deleting")), tree(t.active())];
    expect(() => t.remove()).toThrow(/is inconsistent\. It has no permissions stored/);
    expect(tree(join(t.stateDir, "deleting"))).toEqual(before);
    expect([tree(t.active()), tree(outside)]).toEqual([definitions, {}]);
    expect(t.permissions()).toEqual({});
    expect(t.last()).toMatchObject([{ reason: "deletion_failed_state_inconsistent", removed: ALL_AUTHORITY, versionsRemoved: [] }]);
    expect(t.runtime.deletions()).toMatchObject([{ state: "inconsistent" }]);
    expect(() => t.operate().read()).toThrow(BLOCKED);
  });

  it("does not move definitions through a linked folder", async () => {
    const t = await setup();
    const outside = join(t.stateDir, "../outside");
    mkdirSync(outside);
    symlinkSync(outside, join(t.stateDir, "deleting"));
    expect(() => t.remove()).toThrow(/is inconsistent/);
    expect([existsSync(join(t.active(), "v3.json")), tree(outside)]).toEqual([true, {}]);
  });

  it.each(["the app's folder", "the folder of apps"])("refuses before logging an intention if %s is a link", async (kind) => {
    const t = await setup();
    const path = kind === "the app's folder" ? t.active() : join(t.stateDir, "apps");
    const outside = join(t.stateDir, "../outside");
    renameSync(path, outside);
    symlinkSync(outside, path);
    const [stored, files] = [t.stored(), tree(outside)];
    expect(() => t.remove()).toThrow(/not what the runtime stores\. Nothing was deleted/);
    expect(t.last()).toMatchObject([{ reason: "state_unreadable" }]);
    expect([t.stored(), tree(outside)]).toEqual([stored, files]);
  });

  it("the store checks IDs, links and folders by itself", async () => {
    const t = await setup();
    const store = new AppStore(t.stateDir);
    const outside = join(t.stateDir, "../outside");
    mkdirSync(outside);
    mkdirSync(join(t.stateDir, "deleting"));
    for (const id of ["../data", "../../outside", ""]) {
      expect(() => store.locate(id)).toThrow("Invalid app ID");
      expect(() => store.removeLeftover(id)).toThrow("Invalid app ID");
      expect(() => store.moveToDeleting(id)).toThrow("Invalid app ID");
    }
    expect(() => store.moveToDeleting(UNKNOWN)).toThrow("not in active storage");
    symlinkSync(outside, t.leftover());
    expect(() => store.removeLeftover(t.appId)).toThrow("There is no leftover folder");
    expect(() => store.moveToDeleting(t.appId)).toThrow("The destination already exists");
    expect(tree(join(t.stateDir, "deleting"))).toEqual({ [t.appId]: `link to ${outside}` });
  });

  it("D18. deletes an app whose definition is unreadable, which every other operation still refuses", async () => {
    const t = await setup();
    const data = t.data();
    writeFileSync(join(t.active(), "v3.json"), "corrupt");
    expect(() => t.operate().read()).toThrow("The stored app cannot be read");
    expect(() => t.operate().approve()).toThrow("The stored app cannot be read");
    expect(() => t.runtime.listApps()).toThrow(); // So the shell cannot offer it.
    expect(() => t.remove(4)).toThrow("never had that version");
    expect(t.remove()).toMatchObject({ outcome: "deleted", versionsRemoved: [1, 2, 3] });
    expect([t.runtime.listApps(), t.permissions(), t.data()]).toEqual([[], {}, data]);
  });
});

describe("what is known about a deletion (D20, PURE)", () => {
  const ACTIVE = ["none", "app", "other"] as const;
  const LEFTOVER = ["none", "folder", "other"] as const;
  const PERMISSIONS = ["none", "empty", "some"] as const;
  const all: StoredAppState[] = ACTIVE.flatMap((active) =>
    LEFTOVER.flatMap((leftover) => PERMISSIONS.map((permissions) => ({ active, leftover, permissions }))),
  );
  const key = ({ active, leftover, permissions }: StoredAppState) => `${active} ${leftover} ${permissions}`;

  it("follows the table of section 6.5 in every combination", () => {
    const requested: Record<string, string> = {
      "app none some": "unfinished_with_authority",
      "app none empty": "unfinished_without_authority",
      "app none none": "unfinished_without_authority",
      "none folder none": "cleanup_incomplete",
      "none none none": "deleted",
    };
    const ordinary = ["none none none", ...["app", "other"].flatMap((active) => PERMISSIONS.map((item) => `${active} none ${item}`))];
    expect(all).toHaveLength(27);
    for (const stored of all) {
      expect(assessDeletion(true, stored), key(stored)).toBe(requested[key(stored)] ?? "inconsistent");
      expect(assessDeletion(false, stored), key(stored)).toBe(ordinary.includes(key(stored)) ? "not_requested" : "inconsistent");
    }
  });

  it("REACHABLE: reports authority or files without an app, and changes neither", async () => {
    const t = await setup();
    const stray = UNKNOWN.replace(/0$/, "1");
    writeFileSync(t.permissionsPath, JSON.stringify({ ...t.permissions(), [stray]: [] }));
    mkdirSync(t.leftover(UNKNOWN), { recursive: true });
    const state = t.state();
    expect(t.runtime.deletions()).toEqual(
      [UNKNOWN, stray].map((appId) => ({ appId, version: null, startedAt: null, state: "inconsistent", outcome: null })),
    );
    expect(t.state()).toEqual(state);
  });
});
