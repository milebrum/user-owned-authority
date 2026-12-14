import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DataClass } from "../runtime/data/classes.ts";
import { DEMO_REQUEST } from "../runtime/intelligence/stub.ts";
import { PermissionStore } from "../runtime/policy/store.ts";
import { createTestRuntime, DisclosureSpy, SpyProvider, validDefinition } from "./helpers.ts";

const INTERNAL = "email-01";
const CONFIDENTIAL = "email-02";
const PUBLIC = "email-03";
const PUBLIC_NOT_TARGETED = "email-05";
const USE = { task: "summarize_emails", target: "needsReply", trigger: "manual", approvedAt: "" };
const PUBLIC_PAYLOAD = {
  subject: "Community workshop: can you speak?",
  body: "We are announcing a public letter-writing evening in January. Would you give a short talk?",
};

interface Setup {
  read?: boolean;
  classes?: DataClass[];
  /** Approves the summarize use, which needs `classes` first. */
  use?: boolean;
  provider?: DisclosureSpy;
}

/** An app with `email.read` and the summarize use, unless told otherwise, and the given disclosure classes, if any. */
async function setup({ read = true, classes, use = classes !== undefined, provider = new DisclosureSpy() }: Setup = {}) {
  const context = createTestRuntime(provider);
  const { runtime, dataDir, stateDir } = context;
  const { appId } = await runtime.createApp(DEMO_REQUEST);
  if (read) runtime.approve(appId, "email.read", 1);
  if (classes) runtime.approveDisclosure(appId, { version: 1, allowClasses: classes });
  if (use) runtime.approveUse(appId, { version: 1, action: "summarize" });
  return {
    ...context,
    appId,
    provider,
    send: (...records: string[]) => runtime.disclose(appId, { action: "summarize", records }),
    disclosureGrant: () => new PermissionStore(stateDir).grantsFor(appId).find((g) => g.capability === "external_ai.send"),
    editEmails: (edit: (emails: Record<string, unknown>[]) => void) => {
      const path = join(dataDir, "emails.json");
      const emails = JSON.parse(readFileSync(path, "utf8"));
      edit(emails);
      writeFileSync(path, JSON.stringify(emails));
    },
    storeVersion2: (definition: unknown = validDefinition()) => {
      provider.generate = () => definition;
      return runtime.modifyApp(appId, "x");
    },
  };
}

describe("disclosure matrix", () => {
  it("1. no grant, public record: denied", async () => {
    const { send, provider } = await setup();
    expect(await send(PUBLIC)).toMatchObject({ allowed: false, code: "disclosure_not_granted" });
    expect(provider.payloads).toEqual([]);
  });

  it("2. public grant, public record: allowed, with exactly the permitted payload", async () => {
    const { send, provider } = await setup({ classes: ["public"] });
    expect(await send(PUBLIC)).toEqual({ allowed: true, outcome: "succeeded", summary: "A summary" });
    expect(provider.payloads).toEqual([{ task: "summarize_emails", emails: [PUBLIC_PAYLOAD] }]);
  });

  it("3. public grant, confidential record: denied", async () => {
    const { send, provider } = await setup({ classes: ["public"] });
    expect(await send(CONFIDENTIAL)).toMatchObject({ allowed: false, code: "class_not_allowed" });
    expect(provider.payloads).toEqual([]);
  });

  it.each([[[PUBLIC, CONFIDENTIAL]], [[CONFIDENTIAL, PUBLIC]]])(
    "4. public grant, public and confidential records %s: all denied",
    async (records) => {
      const { send, provider } = await setup({ classes: ["public"] });
      expect(await send(...records)).toMatchObject({ allowed: false, code: "class_not_allowed" });
      expect(provider.payloads).toEqual([]);
    },
  );

  it.each([
    { action: "summarize", records: [CONFIDENTIAL], class: "public" },
    { action: "summarize", records: [CONFIDENTIAL], allowClasses: ["confidential"] },
    { action: "summarize", records: [{ id: CONFIDENTIAL, class: "public" }] },
  ])("5. public grant, confidential record claimed to be public: refused (%j)", async (request) => {
    const { runtime, appId, send, provider } = await setup({ classes: ["public"] });
    await expect(runtime.disclose(appId, request)).rejects.toThrow("Invalid disclosure request");
    // Without the claim, the class still comes from the store.
    expect(await send(CONFIDENTIAL)).toMatchObject({ allowed: false, code: "class_not_allowed" });
    expect(provider.payloads).toEqual([]);
  });

  it.each([
    "any text",
    { text: "any text" },
    { action: "summarize", text: "any text" },
    { action: "summarize", records: [PUBLIC], text: "any text" },
    { action: "summarize", records: "any text" },
  ])("6. public grant, arbitrary payload: rejected (%j)", async (request) => {
    const { runtime, appId, provider } = await setup({ classes: ["public"] });
    await expect(runtime.disclose(appId, request)).rejects.toThrow("Invalid disclosure request");
    expect(runtime.activity().at(-1)).toMatchObject({ kind: "runtime_refusal", reason: "invalid_disclosure_request" });
    expect(JSON.stringify(runtime.activity())).not.toContain("any text");
    expect(provider.payloads).toEqual([]);
  });

  it("7. public grant without email.read, public record: denied", async () => {
    const { send, provider } = await setup({ read: false, classes: ["public"] });
    expect(await send(PUBLIC)).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    expect(provider.payloads).toEqual([]);
  });
});

describe("step 4: disclose", () => {
  it("sends only subjects and bodies, whatever classes are granted", async () => {
    const { send, provider } = await setup({ classes: ["public", "internal", "confidential"] });
    await send(CONFIDENTIAL, PUBLIC);
    expect(provider.payloads).toHaveLength(1);
    const [payload] = provider.payloads;
    expect(Object.keys(payload!)).toEqual(["task", "emails"]);
    expect(payload!.emails.map((email) => Object.keys(email))).toEqual([["subject", "body"], ["subject", "body"]]);
    expect(payload!.emails[1]).toEqual(PUBLIC_PAYLOAD);
    expect(JSON.stringify(payload)).not.toMatch(/email-0|\.example|2026-12|confidential|Summarize with/);
  });

  it("works with the stub provider", async () => {
    const { runtime } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(appId, "email.read", 1);
    runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] });
    runtime.approveUse(appId, { version: 1, action: "summarize" });
    const result = await runtime.disclose(appId, { action: "summarize", records: [PUBLIC] });
    expect(result).toMatchObject({ allowed: true, outcome: "succeeded", summary: expect.stringContaining("Simulated") });
  });

  it("does not let a disclosure grant open reads, or a read grant open disclosure", async () => {
    const { runtime, appId } = await setup({ read: false, classes: ["confidential"] });
    expect(runtime.readWidget(appId, 0).allowed).toBe(false);
    const other = await setup();
    expect((await other.send(PUBLIC)).allowed).toBe(false);
  });

  it("does not let one app use another app's disclosure grant", async () => {
    const { runtime, provider } = await setup({ classes: ["public"] });
    const other = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(other.appId, "email.read", 1);
    const result = await runtime.disclose(other.appId, { action: "summarize", records: [PUBLIC] });
    expect(result).toMatchObject({ allowed: false, code: "disclosure_not_granted" });
    expect(provider.payloads).toEqual([]);
  });

  it.each([
    ["missing", undefined],
    ["unknown", "harmless"],
    ["of the wrong type", ["public"]],
  ])("never sends a record whose class is %s, even with every class granted", async (_name, value) => {
    const { runtime, appId, send, editEmails, provider } = await setup({
      classes: ["public", "internal", "confidential"],
    });
    editEmails((emails) => (emails[2]!.class = value));
    const shown = runtime.readWidget(appId, 0);
    expect(shown.allowed && shown.records[2]).toMatchObject({ id: PUBLIC, class: "confidential" });
    expect(await send(INTERNAL, PUBLIC)).toMatchObject({ allowed: false, code: "record_unclassified" });
    expect(provider.payloads).toEqual([]);
  });

  it.each([
    ["outside the target", "record_outside_target", [PUBLIC, PUBLIC_NOT_TARGETED]],
    ["that does not exist", "record_not_found", [PUBLIC, "email-99"]],
    ["from the calendar", "record_not_found", ["event-01"]],
  ])("denies everything when a selection includes a record %s", async (_name, code, records) => {
    const { send, provider } = await setup({ classes: ["public"] });
    expect(await send(...records)).toMatchObject({ allowed: false, code });
    expect(provider.payloads).toEqual([]);
  });

  it("denies an ID shared by two stored records", async () => {
    const { send, editEmails, provider } = await setup({ classes: ["public"] });
    editEmails((emails) => (emails[1]!.id = PUBLIC));
    expect(await send(PUBLIC)).toMatchObject({ allowed: false, code: "record_not_found" });
    expect(provider.payloads).toEqual([]);
  });

  it.each([
    ["an empty selection", { action: "summarize", records: [] }],
    ["duplicate IDs", { action: "summarize", records: [PUBLIC, PUBLIC] }],
    ["no action", { records: [PUBLIC] }],
    ["too many records", { action: "summarize", records: Array.from({ length: 51 }, (_, i) => `email-${i}`) }],
    ["nothing", undefined],
  ])("rejects %s", async (_name, request) => {
    const { runtime, appId, provider } = await setup({ classes: ["public"] });
    await expect(runtime.disclose(appId, request)).rejects.toThrow("Invalid disclosure request");
    expect(provider.payloads).toEqual([]);
  });

  it("refuses an undeclared action, an action of another kind and an unknown app", async () => {
    const { runtime, appId, storeVersion2, provider } = await setup({ classes: ["public"] });
    const base = validDefinition();
    await storeVersion2({
      ...base,
      requests: [...base.requests, "email.send"],
      actions: [...base.actions, { id: "follow-up", label: "Send", capability: "email.send", target: "needsReply" }],
    });
    for (const action of ["ATTACKER-TEXT", "follow-up"]) {
      await expect(runtime.disclose(appId, { action, records: [PUBLIC] })).rejects.toThrow("Unknown disclosure action");
      expect(runtime.activity().at(-1)).toMatchObject({ kind: "runtime_refusal", reason: "unknown_action", appId });
    }
    await expect(runtime.disclose("ATTACKER-TEXT", { action: "summarize", records: [PUBLIC] })).rejects.toThrow("Unknown app");
    expect(JSON.stringify(runtime.activity())).not.toContain("ATTACKER-TEXT");
    expect(provider.payloads).toEqual([]);
  });

  it("keeps a valid grant and an equivalent use across versions (R3)", async () => {
    const { send, storeVersion2, provider } = await setup({ classes: ["public"] });
    await storeVersion2();
    expect((await send(PUBLIC)).allowed).toBe(true);
    expect(provider.payloads).toHaveLength(1);
  });

  it("refuses and logs unreadable emails and permissions", async () => {
    const { send, dataDir, stateDir, runtime, provider } = await setup({ classes: ["public"] });
    writeFileSync(join(dataDir, "emails.json"), "corrupt");
    await expect(send(PUBLIC)).rejects.toThrow("cannot be read");
    expect(runtime.activity().at(-1)).toMatchObject({ kind: "runtime_refusal", reason: "data_unreadable" });
    writeFileSync(join(stateDir, "permissions.json"), "corrupt");
    await expect(send(PUBLIC)).rejects.toThrow("cannot be read");
    expect(runtime.activity().at(-1)).toMatchObject({ kind: "runtime_refusal", reason: "state_unreadable" });
    expect(provider.payloads).toEqual([]);
  });

  it("never changes user data", async () => {
    const { send, dataDir } = await setup({ classes: ["public"] });
    const path = join(dataDir, "emails.json");
    const before = readFileSync(path, "utf8");
    await send(PUBLIC);
    expect(readFileSync(path, "utf8")).toBe(before);
  });
});

describe("disclosure approval", () => {
  it("stores exactly the approved classes and logs the approval", async () => {
    const { runtime, appId, disclosureGrant } = await setup({ classes: ["public", "internal"], use: false });
    expect(disclosureGrant()?.allowClasses).toEqual(["public", "internal"]);
    expect(runtime.listApps()[0]?.pending).toEqual(["calendar.read"]);
    expect(runtime.activity().at(-1)).toMatchObject({
      operation: "disclosure.approve", appId, version: 1, decision: "allowed", reason: "approved_by_user",
    });
  });

  it("keeps an accurate history of approved classes when authority is widened and narrowed", async () => {
    const { runtime, appId, disclosureGrant } = await setup();
    const history: DataClass[][] = [["public"], ["public", "internal", "confidential"], ["internal"]];
    for (const allowClasses of history) {
      const before = runtime.activity();
      runtime.approveDisclosure(appId, { version: 1, allowClasses });
      expect(runtime.activity().slice(0, -1)).toEqual(before); // Earlier entries are untouched.
      expect(disclosureGrant()?.allowClasses).toEqual(allowClasses);
    }
    const approvals = runtime.activity().filter((entry) => "operation" in entry && entry.operation === "disclosure.approve");
    expect(approvals).toMatchObject(history.map((approvedClasses) => ({ decision: "allowed", approvedClasses })));
  });

  it("records an authorization that could not be stored, and leaves the earlier grant in force", async () => {
    const { runtime, appId, stateDir, disclosureGrant } = await setup({ classes: ["public"] });
    mkdirSync(join(stateDir, "permissions.json.tmp")); // Makes the write fail, but not the read.
    expect(() => runtime.approveDisclosure(appId, { version: 1, allowClasses: ["confidential"] })).toThrow("could not be stored");
    expect(runtime.activity().slice(-2)).toMatchObject([
      { reason: "approved_by_user", approvedClasses: ["confidential"] },
      { kind: "approval_outcome", operation: "disclosure.approve", reason: "grant_not_stored" },
    ]);
    expect(disclosureGrant()?.allowClasses).toEqual(["public"]);
  });

  it("still reads and preserves approval entries written before classes were recorded", async () => {
    const { runtime, appId, stateDir } = await setup({ classes: ["public"], use: false });
    const path = join(stateDir, "activity.json");
    const older = JSON.parse(readFileSync(path, "utf8"));
    delete older.at(-1).approvedClasses;
    writeFileSync(path, JSON.stringify(older));
    runtime.approveDisclosure(appId, { version: 1, allowClasses: ["internal"] });
    expect(JSON.parse(readFileSync(path, "utf8")).slice(0, -1)).toEqual(older);
    expect(runtime.activity().at(-1)).toMatchObject({ approvedClasses: ["internal"] });
  });

  it("replaces earlier classes instead of adding to them", async () => {
    const { runtime, appId, send, disclosureGrant, provider } = await setup({ classes: ["public", "internal"] });
    expect((await send(INTERNAL)).allowed).toBe(true);
    runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] });
    expect(disclosureGrant()?.allowClasses).toEqual(["public"]);
    expect(await send(INTERNAL)).toMatchObject({ allowed: false, code: "class_not_allowed" });
    expect(provider.payloads).toHaveLength(1);
    runtime.approveDisclosure(appId, { version: 1, allowClasses: ["confidential"] });
    expect(await send(PUBLIC)).toMatchObject({ allowed: false, code: "class_not_allowed" });
    expect(provider.payloads).toHaveLength(1);
    expect(runtime.listApps()[0]?.grants.map((grant) => grant.capability)).toEqual(["email.read", "external_ai.send"]);
  });

  it.each([
    ["for an older version", 1],
    ["for a version that does not exist yet", 3],
  ])("refuses and logs an approval %s, without changing grants", async (_name, version) => {
    const { runtime, appId, storeVersion2, stateDir } = await setup({ classes: ["public"] });
    const path = join(stateDir, "permissions.json");
    const before = readFileSync(path, "utf8");
    await storeVersion2(); // The app changes between display and approval.
    const approve = () => runtime.approveDisclosure(appId, { version, allowClasses: ["public", "confidential"] });
    expect(approve).toThrow("changed since you reviewed it");
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(runtime.activity().at(-1)).toMatchObject({
      operation: "disclosure.approve", version: 2, decision: "denied", reason: "stale_version",
    });
    expect(runtime.activity().at(-1)).not.toHaveProperty("approvedClasses"); // Nothing was approved.
  });

  it.each([
    ["no version", { allowClasses: ["public"] }],
    ["no classes", { version: 1, allowClasses: [] }],
    ["an unknown class", { version: 1, allowClasses: ["ATTACKER-TEXT"] }],
    ["duplicate classes", { version: 1, allowClasses: ["public", "public"] }],
    ["an extra field", { version: 1, allowClasses: ["public"], appId: "ATTACKER-TEXT" }],
  ])("rejects an approval with %s", async (_name, request) => {
    const { runtime, appId, disclosureGrant } = await setup();
    expect(() => runtime.approveDisclosure(appId, request)).toThrow("Invalid disclosure approval");
    expect(disclosureGrant()).toBeUndefined();
    expect(runtime.activity().at(-1)).toMatchObject({ reason: "invalid_disclosure_approval", appId });
    expect(JSON.stringify(runtime.activity())).not.toContain("ATTACKER-TEXT");
  });

  it("refuses when the app does not request disclosure", async () => {
    const base = validDefinition();
    const provider = new SpyProvider({ ...base, requests: ["email.read", "calendar.read"], actions: [] });
    const { runtime, stateDir } = createTestRuntime(provider);
    const { appId } = await runtime.createApp("x");
    expect(() => runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] })).toThrow("does not request");
    expect(existsSync(join(stateDir, "permissions.json"))).toBe(false);
  });

  it("does not grant when the approval cannot be logged", async () => {
    const { runtime, appId, stateDir, disclosureGrant } = await setup();
    writeFileSync(join(stateDir, "activity.json"), "corrupt");
    expect(() => runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] })).toThrow();
    expect(disclosureGrant()).toBeUndefined();
  });

  it.each([
    ["a disclosure grant without classes", { capability: "external_ai.send" }],
    ["a disclosure grant with no class listed", { capability: "external_ai.send", allowClasses: [] }],
    ["a read grant with classes", { capability: "email.read", allowClasses: ["public"] }],
    ["a read grant with a use", { capability: "email.read", approvedUses: [USE] }],
    ["a use its capability does not perform", { capability: "email.send", approvedUses: [USE] }],
    ["an unknown task", { capability: "external_ai.send", allowClasses: ["public"], approvedUses: [{ ...USE, task: "other" }] }],
    ["an unknown target", { capability: "external_ai.send", allowClasses: ["public"], approvedUses: [{ ...USE, target: "all" }] }],
    ["an unknown trigger", { capability: "external_ai.send", allowClasses: ["public"], approvedUses: [{ ...USE, trigger: "automatic" }] }],
    ["a generated ID in a use", { capability: "external_ai.send", allowClasses: ["public"], approvedUses: [{ ...USE, action: "summarize" }] }],
  ])("does not accept a stored file with %s", (_name, grant) => {
    const { stateDir } = createTestRuntime();
    const store = new PermissionStore(stateDir);
    store.grant("app_a", "email.read");
    writeFileSync(join(stateDir, "permissions.json"), JSON.stringify({ app_a: [{ ...grant, grantedAt: "" }] }));
    expect(() => store.grantsFor("app_a")).toThrow();
  });
});

describe("disclosure logging and provider outcomes", () => {
  it("logs authorization, invocation and outcome separately, with the first two before the call", async () => {
    let atCall: string[] = [];
    const context = await setup({
      classes: ["public"],
      provider: new DisclosureSpy(() => {
        atCall = context.runtime.activity().slice(-2).map((entry) => entry.reason);
        return { summary: "SECRET-SUMMARY" };
      }),
    });
    await context.send(PUBLIC);
    expect(atCall).toEqual(["disclosure_authorized", "provider_invoked"]);
    const entries = context.runtime.activity().slice(-3);
    expect(entries).toMatchObject([
      { kind: "check", capability: "external_ai.send", decision: "allowed", reason: "disclosure_authorized" },
      { kind: "provider_event", reason: "provider_invoked" },
      { kind: "provider_event", reason: "provider_succeeded" },
    ]);
    expect(entries[1]).not.toHaveProperty("decision");
    const log = JSON.stringify(context.runtime.activity());
    for (const text of [PUBLIC, PUBLIC_PAYLOAD.subject, PUBLIC_PAYLOAD.body, "SECRET-SUMMARY"]) {
      expect(log).not.toContain(text);
    }
  });

  it("logs a denial with a fixed code and no provider event", async () => {
    const { runtime, send } = await setup({ classes: ["public"] });
    await send(CONFIDENTIAL);
    expect(runtime.activity().at(-1)).toMatchObject({ kind: "check", decision: "denied", reason: "class_not_allowed" });
    expect(runtime.activity().some((entry) => entry.kind === "provider_event")).toBe(false);
    expect(JSON.stringify(runtime.activity())).not.toContain(CONFIDENTIAL);
  });

  it("does not call the provider when the decision cannot be logged", async () => {
    const { send, stateDir, provider } = await setup({ classes: ["public"] });
    writeFileSync(join(stateDir, "activity.json"), "corrupt");
    await expect(send(PUBLIC)).rejects.toThrow();
    expect(provider.payloads).toEqual([]);
  });

  it("withholds the response when the outcome cannot be logged", async () => {
    const context = await setup({
      classes: ["public"],
      provider: new DisclosureSpy(() => {
        writeFileSync(join(context.stateDir, "activity.json"), "corrupt");
        return { summary: "A summary" };
      }),
    });
    await expect(context.send(PUBLIC)).rejects.toThrow();
    expect(context.provider.payloads).toHaveLength(1);
  });

  it("reports a provider failure without its message", async () => {
    const provider = new DisclosureSpy(() => {
      throw new Error("SECRET-PROVIDER-TEXT");
    });
    const { runtime, send } = await setup({ classes: ["public"], provider });
    expect(await send(PUBLIC)).toEqual({ allowed: true, outcome: "provider_failed" });
    expect(runtime.activity().slice(-3).map((entry) => entry.reason)).toEqual([
      "disclosure_authorized", "provider_invoked", "provider_failed",
    ]);
    expect(JSON.stringify(runtime.activity())).not.toContain("SECRET-PROVIDER-TEXT");
  });

  it.each([
    ["nothing", undefined],
    ["text instead of an object", "SECRET-PROVIDER-TEXT"],
    ["an extra field", { summary: "ok", grant: "SECRET-PROVIDER-TEXT" }],
    ["an empty summary", { summary: " " }],
    ["an oversized summary", { summary: "x".repeat(4001) }],
    ["control characters", { summary: "a\u0000b" }],
    ["a text-direction override", { summary: "a‮b" }],
  ])("discards a response with %s", async (_name, response) => {
    const { runtime, send } = await setup({ classes: ["public"], provider: new DisclosureSpy(() => response) });
    expect(await send(PUBLIC)).toEqual({ allowed: true, outcome: "provider_response_invalid" });
    expect(runtime.activity().at(-1)).toMatchObject({ kind: "provider_event", reason: "provider_response_invalid" });
    expect(JSON.stringify(runtime.activity())).not.toContain("SECRET-PROVIDER-TEXT");
  });
});
