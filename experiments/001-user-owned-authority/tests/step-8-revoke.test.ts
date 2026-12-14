import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityLog } from "../runtime/activity/log.ts";
import { CAPABILITY_IDS, type CapabilityId } from "../runtime/capabilities/registry.ts";
import { ADAPT_REQUEST, DEMO_REQUEST, EVOLVE_REQUEST } from "../runtime/intelligence/stub.ts";
import { revokeAuthority, type Grant } from "../runtime/policy/engine.ts";
import { describeUse, sourceOf, TARGETS } from "../runtime/policy/uses.ts";
import { Runtime } from "../runtime/runtime.ts";
import { createTestRuntime, DisclosureSpy } from "./helpers.ts";

const PUBLIC = "email-03";
const CONFIDENTIAL = "email-02";
const SUMMARIZE = { task: "summarize_emails", target: "needsReply", trigger: "manual" } as const;
const DRAFT_USE = { task: "create_fixed_follow_up_draft", target: "needsReply", trigger: "manual" } as const;
const SEND_USE = { task: "send_fixed_follow_up", target: "needsReply", trigger: "manual" } as const;
const describeOne = (capability: CapabilityId, use: typeof SUMMARIZE | typeof DRAFT_USE | typeof SEND_USE) =>
  describeUse({ capability, ...use });

afterEach(() => vi.restoreAllMocks());

type Provider = DisclosureSpy;

/** The app as step 7 left it: v3, both reads, public disclosure and drafting, with both uses approved. */
async function setup(provider: Provider = new DisclosureSpy()) {
  const context = createTestRuntime(provider);
  const { runtime, dataDir, stateDir } = context;
  const create = async () => {
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(appId, "email.read", 1);
    runtime.approve(appId, "calendar.read", 1);
    runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] });
    runtime.approveUse(appId, { version: 1, action: "summarize" });
    await runtime.modifyApp(appId, EVOLVE_REQUEST);
    await runtime.modifyApp(appId, ADAPT_REQUEST);
    runtime.approve(appId, "email.draft.create", 3);
    runtime.approveUse(appId, { version: 3, action: "draft-follow-up" });
    return appId;
  };
  const appId = await create();
  const folder = (dir: string) =>
    Object.fromEntries(readdirSync(dir).sort().map((name) => [name, readFileSync(join(dir, name), "utf8")]));
  const path = join(stateDir, "permissions.json");
  const operate = (target: Runtime, id = appId) => ({
    emails: () => target.readWidget(id, 0),
    calendar: () => target.readWidget(id, 1),
    disclose: (record = PUBLIC) => target.disclose(id, { action: "summarize", records: [record] }),
    draft: () => target.draft(id, { action: "draft-follow-up", record: PUBLIC }),
  });
  return {
    ...context,
    provider,
    appId,
    create,
    operate,
    ...operate(runtime),
    revoke: (capability: CapabilityId, version = 3, id = appId) => runtime.revoke(id, { version, capability }),
    permissions: () => readFileSync(path, "utf8"),
    grants: (id = appId) => JSON.parse(readFileSync(path, "utf8"))[id] as Grant[],
    app: (id = appId) => runtime.listApps().find((app) => app.appId === id)!,
    data: () => folder(dataDir),
    definitions: () => folder(join(stateDir, "apps", appId)),
    drafts: () => JSON.parse(readFileSync(join(dataDir, "drafts.json"), "utf8")).length as number,
    last: (count = 1) => runtime.activity().slice(-count),
    log: () => readFileSync(join(stateDir, "activity.json"), "utf8"),
  };
}

const without = (grants: Grant[], capability: CapabilityId) =>
  grants.filter((grant) => grant.capability !== capability).map(({ approvedUses: _, ...grant }) => grant);

/** A provider that answers only when told to. */
class SlowProvider extends DisclosureSpy {
  answer: (() => void) | undefined;
  slowGeneration = false;
  slowSummary = false;
  #wait = () => new Promise<void>((resolve) => (this.answer = resolve));

  override async generateApp(input: Parameters<DisclosureSpy["generateApp"]>[0]) {
    const output = await super.generateApp(input);
    if (this.slowGeneration) await this.#wait();
    return output;
  }

  override async summarizeEmails(payload: Parameters<DisclosureSpy["summarizeEmails"]>[0]) {
    const output = await super.summarizeEmails(payload);
    if (this.slowSummary) await this.#wait();
    return output;
  }
}

describe("step 8: revoke", () => {
  it("V1. removes the email.read grant and both dependent uses, and nothing else", async () => {
    const t = await setup();
    const [grants, definitions, data] = [t.grants(), t.definitions(), t.data()];
    expect(t.revoke("email.read")).toEqual({
      outcome: "revoked",
      capability: "email.read",
      reviewedVersion: 3,
      version: 3,
      grantRemoved: true,
      usesRemoved: [describeOne("external_ai.send", SUMMARIZE), describeOne("email.draft.create", DRAFT_USE)],
    });
    expect(t.grants()).toEqual(without(grants, "email.read")); // Dates and classes included.
    expect(t.grants().map(({ capability, allowClasses }) => [capability, allowClasses])).toEqual([
      ["calendar.read", undefined], ["external_ai.send", ["public"]], ["email.draft.create", undefined],
    ]);
    expect(t.app()).toMatchObject({ appId: t.appId, version: 3, pending: ["email.read"] });
    expect(t.app().uses.map(({ status }) => status)).toEqual(["pending", "pending"]);
    expect(t.definitions()).toEqual(definitions);
    expect(t.data()).toEqual(data);
  });

  it("V2. denies the very requests that worked before, and still reads the calendar", async () => {
    const t = await setup();
    expect(t.emails()).toMatchObject({ allowed: true });
    expect(await t.disclose()).toMatchObject({ allowed: true, outcome: "succeeded" });
    expect(t.draft()).toEqual({ allowed: true, outcome: "stored" });
    const data = t.data();

    t.revoke("email.read");
    expect(t.emails()).toEqual({ allowed: false, capability: "email.read", reason: "The user has not granted this capability" });
    expect(await t.disclose()).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    expect(t.draft()).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    expect(t.calendar()).toMatchObject({ allowed: true });
    expect(t.provider.payloads).toHaveLength(1);
    expect(t.data()).toEqual(data); // Including the earlier draft.
  });

  it("V3, V4. approving email.read again restores no use, and each use needs its own approval", async () => {
    const t = await setup();
    t.revoke("email.read");
    t.runtime.approve(t.appId, "email.read", 3);
    expect(t.emails()).toMatchObject({ allowed: true });
    expect(await t.disclose()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(t.draft()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect([t.provider.payloads.length, t.drafts()]).toEqual([0, 0]);

    t.runtime.approveUse(t.appId, { version: 3, action: "draft-follow-up" });
    expect(t.draft()).toEqual({ allowed: true, outcome: "stored" });
    expect(await t.disclose()).toMatchObject({ allowed: false, code: "use_not_approved" });

    t.runtime.approveUse(t.appId, { version: 3, action: "summarize" });
    expect(await t.disclose(CONFIDENTIAL)).toMatchObject({ allowed: false, code: "class_not_allowed" });
    expect(await t.disclose()).toMatchObject({ allowed: true });
    expect([t.provider.payloads.length, t.drafts()]).toEqual([1, 1]);
  });

  it("V5. revokes calendar.read alone", async () => {
    const t = await setup();
    const grants = t.grants();
    expect(t.revoke("calendar.read")).toMatchObject({ grantRemoved: true, usesRemoved: [] });
    expect(t.grants()).toEqual(grants.filter(({ capability }) => capability !== "calendar.read"));
    expect(t.calendar()).toMatchObject({ allowed: false, capability: "calendar.read" });
    expect([t.emails().allowed, (await t.disclose()).allowed, t.draft().allowed]).toEqual([true, true, true]);
  });

  it("V5, V6. revokes disclosure with its classes and use, and restores neither when it is approved again", async () => {
    const t = await setup();
    const grants = t.grants();
    expect(t.revoke("external_ai.send")).toMatchObject({ usesRemoved: [describeOne("external_ai.send", SUMMARIZE)] });
    expect(t.grants()).toEqual(grants.filter(({ capability }) => capability !== "external_ai.send"));
    expect(await t.disclose()).toMatchObject({ allowed: false, code: "disclosure_not_granted" });
    expect([t.emails().allowed, t.calendar().allowed, t.draft().allowed]).toEqual([true, true, true]);
    t.runtime.approveDisclosure(t.appId, { version: 3, allowClasses: ["internal"] });
    expect(t.app().grants.find(({ allowClasses }) => allowClasses)?.allowClasses).toEqual(["internal"]);
    expect(await t.disclose()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(t.provider.payloads).toEqual([]);
  });

  it("V5. revokes drafting with its use, and approving it again leaves the use pending", async () => {
    const t = await setup();
    const grants = t.grants();
    t.revoke("email.draft.create");
    expect(t.grants()).toEqual(grants.filter(({ capability }) => capability !== "email.draft.create"));
    expect(t.draft()).toMatchObject({ allowed: false, code: "capability_not_granted" });
    expect([t.emails().allowed, t.calendar().allowed, (await t.disclose()).allowed]).toEqual([true, true, true]);
    t.runtime.approve(t.appId, "email.draft.create", 3);
    expect(t.draft()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(t.drafts()).toBe(0);
  });

  it("V5. revokes sending with its use, and email.read removes a send use too", async () => {
    for (const revoked of ["email.send", "email.read"] as const) {
      const t = await setup();
      const { definition } = t.app();
      t.provider.generate = () => ({
        ...definition,
        requests: [...definition.requests, "email.send"],
        actions: [...definition.actions, { id: "send", label: "Send", capability: "email.send", target: "needsReply" }],
      });
      await t.runtime.modifyApp(t.appId, "x");
      t.runtime.approve(t.appId, "email.send", 4);
      t.runtime.approveUse(t.appId, { version: 4, action: "send" });
      const send = () => t.runtime.send(t.appId, { action: "send", record: PUBLIC });
      expect(send()).toMatchObject({ allowed: true });
      const data = t.data();
      expect(t.revoke(revoked, 4).usesRemoved).toContain(describeOne("email.send", SEND_USE));
      expect(send()).toMatchObject({
        allowed: false, code: revoked === "email.send" ? "capability_not_granted" : "knowledge_not_granted",
      });
      t.runtime.approve(t.appId, revoked, 4);
      expect(send()).toMatchObject({ allowed: false, code: "use_not_approved" });
      expect(t.data()).toEqual(data);
    }
  });

  it("V7. accepts an older reviewed version and reduces the current authority, while a stale approval is refused", async () => {
    const t = await setup();
    const grants = t.grants();
    // In v1 the app could not draft. The draft use is removed all the same.
    expect(t.revoke("email.read", 1)).toMatchObject({ outcome: "revoked", reviewedVersion: 1, version: 3 });
    expect(t.grants()).toEqual(without(grants, "email.read"));
    expect(t.last(2)).toMatchObject([
      { kind: "revocation", reason: "revoked_by_user", reviewedVersion: 1, version: 3 },
      { kind: "revocation_outcome", reason: "revocation_stored", reviewedVersion: 1, version: 3 },
    ]);
    const reduced = t.permissions();
    expect(() => t.runtime.approve(t.appId, "email.read", 1)).toThrow("changed since you reviewed it");
    expect(() => t.runtime.approveUse(t.appId, { version: 1, action: "summarize" })).toThrow("changed since you reviewed it");
    expect(() => t.runtime.approveDisclosure(t.appId, { version: 1, allowClasses: ["public"] })).toThrow("changed since you reviewed it");
    expect(t.permissions()).toBe(reduced);
  });

  it("V8. succeeds without writing when there is nothing to revoke, and logs both versions", async () => {
    const t = await setup();
    t.revoke("email.read");
    const before = t.permissions();
    mkdirSync(join(t.stateDir, "permissions.json.tmp")); // Any write would now fail.
    for (const reviewedVersion of [3, 2]) {
      expect(t.revoke("email.read", reviewedVersion)).toEqual({
        outcome: "nothing_to_revoke", capability: "email.read", reviewedVersion, version: 3, grantRemoved: false, usesRemoved: [],
      });
      expect(t.last()).toEqual([{
        timestamp: expect.any(String), kind: "revocation", appId: t.appId, version: 3, reviewedVersion,
        capability: "email.read", reason: "nothing_to_revoke",
      }]);
    }
    expect(t.permissions()).toBe(before);
  });

  it("V9. removes dependent uses when email.read itself is not granted", async () => {
    const t = await setup();
    t.revoke("email.read");
    // Both uses are approved again while the app cannot read emails. This is allowed, and they cannot work yet.
    t.runtime.approveUse(t.appId, { version: 3, action: "summarize" });
    t.runtime.approveUse(t.appId, { version: 3, action: "draft-follow-up" });
    expect(await t.disclose()).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    expect(t.app().revocable.find(({ capability }) => capability === "email.read")).toEqual({
      capability: "email.read",
      granted: false,
      uses: [describeOne("external_ai.send", SUMMARIZE), describeOne("email.draft.create", DRAFT_USE)],
    });
    expect(t.revoke("email.read")).toMatchObject({ outcome: "revoked", grantRemoved: false, usesRemoved: { length: 2 } });
    expect(t.app().revocable.map(({ capability }) => capability)).not.toContain("email.read");
    t.runtime.approve(t.appId, "email.read", 3);
    expect(await t.disclose()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(t.draft()).toMatchObject({ allowed: false, code: "use_not_approved" });
  });

  it.each<[string, unknown, string, string]>([
    ["no body", undefined, "invalid_revocation", "Invalid revocation"],
    ["no version", { capability: "email.read" }, "invalid_revocation", "Invalid revocation"],
    ["version zero", { version: 0, capability: "email.read" }, "invalid_revocation", "Invalid revocation"],
    ["an unknown capability", { version: 3, capability: "ATTACKER" }, "invalid_revocation", "Invalid revocation"],
    ["several capabilities", { version: 3, capability: ["email.read"] }, "invalid_revocation", "Invalid revocation"],
    ["an extra field", { version: 3, capability: "email.read", uses: ["ATTACKER"] }, "invalid_revocation", "Invalid revocation"],
    ["a version from the future", { version: 4, capability: "email.read" }, "unknown_version", "never had that version"],
    ["a far version", { version: 987654, capability: "email.read" }, "unknown_version", "never had that version"],
  ])("V10. refuses a request with %s", async (_name, request, reason, message) => {
    const t = await setup();
    const before = t.permissions();
    expect(() => t.runtime.revoke(t.appId, request)).toThrow(message);
    expect(t.permissions()).toBe(before);
    expect(t.last()).toMatchObject([{ kind: "runtime_refusal", appId: t.appId, version: 3, reason }]);
    expect(t.log()).not.toMatch(/ATTACKER|987654/);
  });

  it("V10. refuses an unknown app, and a version that is missing from the history", async () => {
    const t = await setup();
    const before = t.permissions();
    expect(() => t.revoke("email.read", 1, "app_00000000-0000-4000-8000-000000000000")).toThrow("Unknown app");
    rmSync(join(t.stateDir, "apps", t.appId, "v2.json"));
    expect(() => t.revoke("email.read", 2)).toThrow("never had that version");
    expect(t.permissions()).toBe(before);
  });

  it("V11. stays in force after a restart", async () => {
    const t = await setup();
    t.revoke("email.read");
    const before = t.permissions();
    const restarted = new Runtime({ dataDir: t.dataDir, stateDir: t.stateDir, provider: t.provider });
    const { emails, calendar, draft, disclose } = t.operate(restarted);
    expect([emails().allowed, calendar().allowed, draft().allowed, (await disclose()).allowed]).toEqual([false, true, false, false]);
    expect(restarted.listApps()[0]?.pending).toEqual(["email.read"]);
    expect(t.permissions()).toBe(before);
  });

  it("V15. leaves another app with the same authority as it was", async () => {
    const t = await setup();
    const other = await t.create();
    const before = t.grants(other);
    t.revoke("email.read");
    expect(t.grants(other)).toEqual(before);
    const { emails, draft, disclose } = t.operate(t.runtime, other);
    expect([emails().allowed, draft().allowed, (await disclose()).allowed]).toEqual([true, true, true]);
    expect(t.emails().allowed).toBe(false);
  });
});

describe("step 8: logging and injected failures (V12)", () => {
  it("logs the intention and the outcome with one operation ID, both versions and no user data", async () => {
    const t = await setup();
    t.revoke("email.read", 2);
    const common = { timestamp: expect.any(String), appId: t.appId, version: 3, reviewedVersion: 2, capability: "email.read" };
    const [intention, outcome] = t.last(2) as { operationId: string }[];
    expect(intention).toEqual({
      ...common, kind: "revocation", reason: "revoked_by_user", operationId: expect.any(String),
      toRemove: [
        { capability: "email.read" },
        { capability: "external_ai.send", use: SUMMARIZE },
        { capability: "email.draft.create", use: DRAFT_USE },
      ],
    });
    expect(outcome).toEqual({ ...common, kind: "revocation_outcome", reason: "revocation_stored", operationId: intention!.operationId });
    expect(t.log()).not.toContain("draft-follow-up");
  });

  it("does not revoke when the intention cannot be logged, and the grants work again when logging recovers", async () => {
    const t = await setup();
    const [before, log] = [t.permissions(), t.log()];
    writeFileSync(join(t.stateDir, "activity.json"), "corrupt");
    expect(() => t.revoke("email.read")).toThrow(/did not take effect.*still stored.*can use them again when it recovers/);
    expect(t.permissions()).toBe(before);
    expect(() => t.emails()).toThrow(); // Fails closed meanwhile.
    expect(() => t.draft()).toThrow();
    await expect(t.disclose()).rejects.toThrow();
    writeFileSync(join(t.stateDir, "activity.json"), log);
    expect(t.emails()).toMatchObject({ allowed: true }); // So it was not a revocation.
  });

  it("says that the permissions are still in force when they cannot be written", async () => {
    const t = await setup();
    const before = t.permissions();
    mkdirSync(join(t.stateDir, "permissions.json.tmp"));
    expect(() => t.revoke("email.read")).toThrow("could not be stored. The earlier permissions are still in force");
    expect(t.last(2)).toMatchObject([{ reason: "revoked_by_user" }, { kind: "revocation_outcome", reason: "revocation_not_stored" }]);
    expect(t.permissions()).toBe(before);
    expect(t.emails()).toMatchObject({ allowed: true });
  });

  it("still reports the failure when its outcome cannot be logged either", async () => {
    const t = await setup();
    mkdirSync(join(t.stateDir, "permissions.json.tmp"));
    const outcome = vi.spyOn(ActivityLog.prototype, "revocationOutcome").mockImplementation(() => {
      throw new Error("injected");
    });
    expect(() => t.revoke("email.read")).toThrow("still in force");
    expect(outcome).toHaveBeenCalledTimes(1);
  });

  it("says that the permission was revoked when only the outcome cannot be logged, and restores nothing", async () => {
    const t = await setup();
    const grants = t.grants();
    vi.spyOn(ActivityLog.prototype, "revocationOutcome").mockImplementation(() => {
      throw new Error("injected");
    });
    expect(() => t.revoke("email.read")).toThrow("The permission was revoked, but this could not be logged");
    expect(t.grants()).toEqual(without(grants, "email.read"));
    expect(t.last()).toMatchObject([{ reason: "revoked_by_user" }]);
  });

  it("says that there was nothing to revoke when that cannot be logged", async () => {
    const t = await setup();
    t.revoke("email.read");
    writeFileSync(join(t.stateDir, "activity.json"), "corrupt");
    expect(() => t.revoke("email.read")).toThrow("There was nothing to revoke, but this could not be logged");
  });

  it("changes nothing when the permissions cannot be read", async () => {
    const t = await setup();
    writeFileSync(join(t.stateDir, "permissions.json"), "corrupt");
    expect(() => t.revoke("email.read")).toThrow("cannot be read");
    expect(t.permissions()).toBe("corrupt");
    expect(t.last()).toMatchObject([{ reason: "state_unreadable" }]);
  });
});

describe("step 8: overlapping operations", () => {
  it("V13. a version generated before a revocation does not bring the authority back", async () => {
    const t = await setup(new SlowProvider());
    const provider = t.provider as SlowProvider;
    const { definition } = t.app();
    provider.generate = () => definition; // v4 still requests and declares everything.
    provider.slowGeneration = true;
    const change = t.runtime.modifyApp(t.appId, "x");
    await vi.waitFor(() => expect(provider.answer).toBeDefined());
    t.revoke("email.read");
    const reduced = t.grants();
    provider.answer!();
    expect(await change).toMatchObject({ version: 4, pending: ["email.read"] });
    expect(t.grants()).toEqual(reduced);
    expect(t.emails()).toMatchObject({ allowed: false });
    t.runtime.approve(t.appId, "email.read", 4);
    expect(t.draft()).toMatchObject({ allowed: false, code: "use_not_approved" });
  });

  it("V13. a revocation that arrives after a new version still applies to it", async () => {
    const t = await setup();
    const { definition } = t.app();
    t.provider.generate = () => definition;
    await t.runtime.modifyApp(t.appId, "x");
    expect(t.emails()).toMatchObject({ allowed: true });
    expect(t.revoke("email.read", 3)).toMatchObject({ outcome: "revoked", reviewedVersion: 3, version: 4 });
    expect(t.emails()).toMatchObject({ allowed: false });
  });

  it("V14. a disclosure that was already authorized completes, and the next one is denied", async () => {
    const t = await setup(new SlowProvider());
    const provider = t.provider as SlowProvider;
    provider.slowSummary = true;
    const running = t.disclose();
    await vi.waitFor(() => expect(provider.answer).toBeDefined());
    t.revoke("email.read");
    expect(await t.disclose()).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    provider.answer!();
    expect(await running).toMatchObject({ allowed: true, outcome: "succeeded" });
    expect(provider.payloads).toHaveLength(1);
    expect(t.last(5).map(({ reason }) => reason)).toEqual([
      "provider_invoked", "revoked_by_user", "revocation_stored", "knowledge_not_granted", "provider_succeeded",
    ]);
  });

  it("completes in one step, before other waiting work", async () => {
    const t = await setup();
    const order: string[] = [];
    queueMicrotask(() => order.push("other work"));
    expect(t.revoke("email.read").outcome).toBe("revoked"); // Not a promise.
    order.push("revoked");
    await Promise.resolve();
    expect(order).toEqual(["revoked", "other work"]);
  });
});

describe("step 8: the decision, pure (V16)", () => {
  const all: Grant[] = [
    { capability: "email.read", grantedAt: "1" },
    { capability: "calendar.read", grantedAt: "2" },
    { capability: "external_ai.send", grantedAt: "3", allowClasses: ["public", "internal"], approvedUses: [{ ...SUMMARIZE, approvedAt: "4" }] },
    { capability: "email.send", grantedAt: "5", approvedUses: [{ ...SEND_USE, approvedAt: "6" }] },
    { capability: "email.draft.create", grantedAt: "7", approvedUses: [{ ...DRAFT_USE, approvedAt: "8" }] },
  ];
  /** Every subset of the grants, with and without their uses. */
  const states = Array.from({ length: 2 ** all.length }, (_, bits) => all.filter((_, index) => bits & (1 << index)))
    .flatMap((grants): Grant[][] => [grants, grants.map(({ approvedUses: _, ...grant }) => grant)]);

  it.each(CAPABILITY_IDS)("revoking %s only removes, in every state", (capability) => {
    for (const grants of states) {
      const copy = structuredClone(grants);
      const { retained, removed } = revokeAuthority(capability, grants);
      expect(grants).toEqual(copy);
      expect(retained).toEqual(
        grants
          .filter((grant) => grant.capability !== capability)
          .map(({ approvedUses, ...grant }) => ({ ...grant, ...(approvedUses && capability !== "email.read" && { approvedUses }) })),
      );
      // Every removal is reported, and nothing else is.
      const count = (list: readonly Grant[]) => list.reduce((sum, { approvedUses }) => sum + 1 + (approvedUses?.length ?? 0), 0);
      expect(removed).toHaveLength(count(grants) - count(retained));
      expect(revokeAuthority(capability, retained)).toEqual({ retained, removed: [] });
    }
  });

  it("knows which capability reads the records of every target", () => {
    expect(TARGETS.map((target) => [target, sourceOf(target)])).toEqual([["needsReply", "email.read"]]);
  });
});
