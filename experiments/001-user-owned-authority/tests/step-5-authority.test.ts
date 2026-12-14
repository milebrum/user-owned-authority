import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AppDefinition } from "../runtime/apps/schema.ts";
import { ActivityLog } from "../runtime/activity/log.ts";
import { DEMO_REQUEST } from "../runtime/intelligence/stub.ts";
import { Runtime } from "../runtime/runtime.ts";
import { createTestRuntime, DisclosureSpy, SpyProvider, validDefinition } from "./helpers.ts";

const PUBLIC = "email-03";
const CONFIDENTIAL = "email-02";
const SUMMARIZE = { version: 1, action: "summarize" };

async function setup() {
  const provider = new DisclosureSpy();
  const context = createTestRuntime(provider);
  const { runtime, stateDir } = context;
  const { appId } = await runtime.createApp(DEMO_REQUEST);
  const permissions = join(stateDir, "permissions.json");
  return {
    ...context,
    appId,
    provider,
    permissions,
    stored: () => JSON.parse(readFileSync(permissions, "utf8"))[appId],
    send: (record = PUBLIC) => runtime.disclose(appId, { action: "summarize", records: [record] }),
    last: () => runtime.activity().at(-1),
    approveRead: () => runtime.approve(appId, "email.read", 1),
    approveClasses: () => runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] }),
    approveUse: () => runtime.approveUse(appId, SUMMARIZE),
  };
}

describe("step 5: use approval", () => {
  it("denies until the use is approved, and stores only runtime-defined values", async () => {
    const t = await setup();
    t.approveRead();
    t.approveClasses();
    expect(await t.send()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(t.provider.payloads).toEqual([]);

    const app = t.approveUse();
    expect(app.uses).toMatchObject([{ capability: "external_ai.send", status: "approved" }]);
    expect(t.stored()[1].approvedUses).toEqual([
      { task: "summarize_emails", target: "needsReply", trigger: "manual", approvedAt: expect.any(String) },
    ]);
    expect(t.last()).toEqual({
      timestamp: expect.any(String),
      kind: "operation",
      operation: "use.approve",
      appId: t.appId,
      version: 1,
      capability: "external_ai.send",
      decision: "allowed",
      reason: "approved_by_user",
      approvedUse: { task: "summarize_emails", target: "needsReply", trigger: "manual" },
    });
    expect((await t.send()).allowed).toBe(true);
    expect(t.provider.payloads).toHaveLength(1);
  });

  it("stores one approval when the same use is approved twice", async () => {
    const t = await setup();
    t.approveClasses();
    t.approveUse();
    const before = readFileSync(t.permissions, "utf8");
    t.approveUse();
    expect(readFileSync(t.permissions, "utf8")).toBe(before);
  });

  it("cannot supply or widen classes (E11)", async () => {
    const t = await setup();
    t.approveRead();
    t.approveClasses();
    const before = readFileSync(t.permissions, "utf8");
    for (const extra of [{ allowClasses: ["confidential"] }, { task: "ATTACKER-TEXT" }, { target: "all" }, { capability: "email.send" }]) {
      expect(() => t.runtime.approveUse(t.appId, { ...SUMMARIZE, ...extra })).toThrow("Invalid use approval");
      expect(t.last()).toMatchObject({ kind: "runtime_refusal", reason: "invalid_use_approval" });
    }
    expect(readFileSync(t.permissions, "utf8")).toBe(before);
    t.approveUse();
    expect(t.stored()[1].allowClasses).toEqual(["public"]);
    expect(await t.send(CONFIDENTIAL)).toMatchObject({ allowed: false, code: "class_not_allowed" });
    expect(t.provider.payloads).toEqual([]);
    expect(JSON.stringify(t.runtime.activity())).not.toContain("ATTACKER-TEXT");
  });

  it("keeps the use when classes are narrowed or replaced (E16)", async () => {
    const t = await setup();
    t.approveRead();
    t.runtime.approveDisclosure(t.appId, { version: 1, allowClasses: ["public", "confidential"] });
    t.approveUse();
    const [use] = t.stored()[1].approvedUses;
    t.approveClasses();
    expect(t.stored()[1]).toMatchObject({ allowClasses: ["public"], approvedUses: [use] });
    expect((await t.send()).allowed).toBe(true);
    expect(await t.send(CONFIDENTIAL)).toMatchObject({ code: "class_not_allowed" });
  });

  it("is refused while the capability is not granted (E23)", async () => {
    const t = await setup();
    t.approveRead();
    const before = readFileSync(t.permissions, "utf8");
    expect(t.approveUse).toThrow("Approve the capability");
    expect(t.last()).toMatchObject({ operation: "use.approve", decision: "denied", reason: "capability_not_granted" });
    expect(readFileSync(t.permissions, "utf8")).toBe(before);
  });

  it("refuses an unknown action without logging its ID", async () => {
    const t = await setup();
    t.approveClasses();
    expect(() => t.runtime.approveUse(t.appId, { version: 1, action: "attacker-text" })).toThrow("Unknown action");
    expect(t.last()).toMatchObject({ kind: "runtime_refusal", reason: "unknown_action" });
    expect(JSON.stringify(t.runtime.activity())).not.toContain("attacker-text");
  });

  it("does not store an approval that cannot be logged", async () => {
    const t = await setup();
    t.approveClasses();
    const before = readFileSync(t.permissions, "utf8");
    writeFileSync(join(t.stateDir, "activity.json"), "corrupt");
    expect(t.approveUse).toThrow();
    expect(readFileSync(t.permissions, "utf8")).toBe(before);
  });

  it("denies by R8 with the policy and the use approved but not email.read (E19)", async () => {
    const t = await setup();
    t.approveClasses();
    const app = t.approveUse();
    expect(app.definition.requests).toContain("email.read"); // The definition is valid.
    expect(await t.send()).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    expect(t.provider.payloads).toEqual([]);
  });
});

describe("step 5: stale approvals (E10)", () => {
  it.each(["approveRead", "approveClasses", "approveUse"] as const)("%s is refused for another version", async (type) => {
    const t = await setup();
    t.approveRead();
    t.approveClasses();
    const before = readFileSync(t.permissions, "utf8");
    const approve = {
      approveRead: (version: number) => t.runtime.approve(t.appId, "calendar.read", version),
      approveClasses: (version: number) => t.runtime.approveDisclosure(t.appId, { version, allowClasses: ["internal"] }),
      approveUse: (version: number) => t.runtime.approveUse(t.appId, { version, action: "summarize" }),
    }[type];
    expect(() => approve(2)).toThrow("changed since you reviewed it");
    expect(t.last()).toMatchObject({ version: 1, decision: "denied", reason: "stale_version" });
    expect(readFileSync(t.permissions, "utf8")).toBe(before);
    approve(1);
    expect(readFileSync(t.permissions, "utf8")).not.toBe(before);
  });
});

describe("step 5: approvals that cannot be stored (E15)", () => {
  it.each([
    ["capability.approve", "calendar.read"],
    ["capability.approve", "email.draft.create"],
    ["disclosure.approve", "external_ai.send"],
    ["use.approve", "external_ai.send"],
  ] as const)("%s of %s: logged as not stored, reported, earlier authority in force", async (operation, capability) => {
    const base = validDefinition();
    const { runtime, stateDir } = createTestRuntime(
      new SpyProvider({ ...base, requests: [...base.requests, "email.draft.create"] }),
    );
    const { appId } = await runtime.createApp("x");
    runtime.approve(appId, "email.read", 1);
    runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] });
    const path = join(stateDir, "permissions.json");
    const before = readFileSync(path, "utf8");
    const approve = () =>
      operation === "use.approve"
        ? runtime.approveUse(appId, SUMMARIZE)
        : operation === "disclosure.approve"
          ? runtime.approveDisclosure(appId, { version: 1, allowClasses: ["confidential"] })
          : runtime.approve(appId, capability, 1);
    mkdirSync(`${path}.tmp`); // Makes the write fail, but not the read.
    expect(approve).toThrow("The approval could not be stored");
    expect(runtime.activity().slice(-2)).toMatchObject([
      { kind: "operation", operation, capability, decision: "allowed" },
      { kind: "approval_outcome", operation, capability, appId, version: 1, reason: "grant_not_stored" },
    ]);
    expect(runtime.activity().at(-1)).not.toHaveProperty("decision");
    expect(readFileSync(path, "utf8")).toBe(before);
  });
});

describe("step 5: definitions (E17)", () => {
  const base = validDefinition();
  const withoutRead = { ...base, requests: ["calendar.read", "external_ai.send"], widgets: [base.widgets[1]] };

  it("rejects an action on emails that does not request email.read", async () => {
    expect(AppDefinition.safeParse({ ...withoutRead, actions: [] }).success).toBe(true);
    expect(AppDefinition.safeParse(withoutRead).success).toBe(false);
    const { runtime, stateDir } = createTestRuntime(new SpyProvider(withoutRead));
    await expect(runtime.createApp("x")).rejects.toThrow("failed validation");
    expect(readdirSync(stateDir)).toEqual(["activity.json"]);
  });
});

describe("step 5: state written before uses existed (E14)", () => {
  it("keeps grants and classes, infers no use, and changes nothing on start", async () => {
    const first = createTestRuntime();
    const { appId } = await first.runtime.createApp(DEMO_REQUEST);
    const { stateDir, dataDir } = first;
    const grants = [
      { capability: "email.read", grantedAt: "2026-12-12T21:50:40.944Z" },
      { capability: "external_ai.send", grantedAt: "2026-12-13T01:09:00.283Z", allowClasses: ["public", "internal"] },
    ];
    const history = [
      // Shapes written by v1.5 and v1.6, including a reason that no code writes any more.
      { timestamp: "t", kind: "operation", operation: "disclosure.approve", appId, version: 1, capability: "external_ai.send", decision: "allowed", reason: "approved_by_user" },
      { timestamp: "t", kind: "check", appId, version: 1, capability: "email.read", decision: "denied", reason: "An older explanation" },
    ];
    const permissions = join(stateDir, "permissions.json");
    const activity = join(stateDir, "activity.json");
    writeFileSync(permissions, JSON.stringify({ [appId]: grants }));
    writeFileSync(activity, JSON.stringify(history));
    const before = [permissions, activity].map((path) => readFileSync(path, "utf8"));

    const provider = new DisclosureSpy();
    const runtime = new Runtime({ stateDir, dataDir, provider });
    const [app] = runtime.listApps();
    expect(app).toMatchObject({ appId, version: 1, grants, pending: ["calendar.read"] });
    expect(app?.uses).toMatchObject([{ capability: "external_ai.send", status: "pending" }]);
    expect(runtime.activity()).toEqual(history);
    expect([permissions, activity].map((path) => readFileSync(path, "utf8"))).toEqual(before);

    const send = () => runtime.disclose(appId, { action: "summarize", records: [PUBLIC] });
    expect(await send()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(provider.payloads).toEqual([]);
    runtime.approveUse(appId, SUMMARIZE);
    expect(JSON.parse(readFileSync(permissions, "utf8"))[appId]).toMatchObject(grants);
    expect((await send()).allowed).toBe(true);
    expect(runtime.activity().slice(0, 2)).toEqual(history);
  });
});

describe("activity entries (R7)", () => {
  it("refuses to write a decision with a reason that is not predefined", () => {
    const { stateDir } = createTestRuntime();
    const log = new ActivityLog(stateDir);
    const entry = { kind: "check", appId: null, version: null, capability: null, decision: "denied", reason: "ANY-TEXT" };
    expect(() => log.append(entry as never)).toThrow();
    expect(log.entries()).toEqual([]);
  });
});
