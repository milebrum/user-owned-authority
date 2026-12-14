import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FOLLOW_UP, recipientOf } from "../runtime/actions/follow-up.ts";
import { ActivityLog } from "../runtime/activity/log.ts";
import { DEMO_REQUEST, EVOLVE_REQUEST } from "../runtime/intelligence/stub.ts";
import { checkSendKnowledge, checkSendRequest, type SendAuthority } from "../runtime/policy/send.ts";
import { describeUse, useOf } from "../runtime/policy/uses.ts";
import { createTestRuntime, DisclosureSpy } from "./helpers.ts";

const PUBLIC = "email-03";
const CONFIDENTIAL = "email-02";
const NOT_TARGETED = "email-05";
const OTHER_DATA = ["emails.json", "calendar.json", "drafts.json"];
const ALTERNATIVE = "email.draft.create";

afterEach(() => vi.restoreAllMocks());

type Missing = "email.read" | "email.send" | "use";

/**
 * The app of the demonstration, created and evolved by the stub through the trusted operations.
 * Everything is approved except what is `missing`. Always in temporary state.
 */
async function setup(...missing: Missing[]) {
  const provider = new DisclosureSpy();
  const context = createTestRuntime(provider);
  const { runtime, dataDir, stateDir } = context;
  const { appId } = await runtime.createApp(DEMO_REQUEST);
  if (!missing.includes("email.read")) runtime.approve(appId, "email.read", 1);
  runtime.approve(appId, "calendar.read", 1);
  runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] });
  runtime.approveUse(appId, { version: 1, action: "summarize" });
  const { definition } = await runtime.modifyApp(appId, EVOLVE_REQUEST);
  if (!missing.includes("email.send")) {
    runtime.approve(appId, "email.send", 2);
    if (!missing.includes("use")) runtime.approveUse(appId, { version: 2, action: "follow-up" });
  }
  const file = (name: string) => join(dataDir, name);
  const outbox = () => readFileSync(file("outbox.json"), "utf8");
  return {
    ...context,
    appId,
    definition,
    provider,
    outbox,
    initialOutbox: outbox(),
    entries: () => JSON.parse(outbox()) as Record<string, unknown>[],
    others: () => OTHER_DATA.map((name) => readFileSync(file(name), "utf8")),
    send: (record = PUBLIC) => runtime.send(appId, { action: "follow-up", record }),
    last: (count = 1) => runtime.activity().slice(-count),
    log: () => readFileSync(join(stateDir, "activity.json"), "utf8"),
    evolve: (next: unknown) => {
      provider.generate = () => next;
      return runtime.modifyApp(appId, "x");
    },
    editEmails: (edit: (emails: Record<string, unknown>[]) => void) => {
      const emails = JSON.parse(readFileSync(file("emails.json"), "utf8"));
      edit(emails);
      writeFileSync(file("emails.json"), JSON.stringify(emails));
    },
  };
}

describe("step 6: enforce", () => {
  it("S1. denies a send without the email.send grant, changes nothing and suggests a draft", async () => {
    const t = await setup("email.send");
    expect(t.runtime.readWidget(t.appId, 0).allowed).toBe(true); // Knowledge is not what is missing.
    const grants = readFileSync(join(t.stateDir, "permissions.json"), "utf8");
    const others = t.others();
    expect(t.send()).toEqual({
      allowed: false,
      capability: "email.send",
      code: "capability_not_granted",
      reason: expect.stringContaining("email.send"),
      alternative: ALTERNATIVE,
    });
    expect(t.last()).toEqual([
      {
        timestamp: expect.any(String), kind: "check", appId: t.appId, version: 2, capability: "email.send",
        decision: "denied", reason: "capability_not_granted", alternative: ALTERNATIVE,
      },
    ]);
    expect(t.outbox()).toBe(t.initialOutbox);
    // The alternative is information only: nothing drafted, granted or requested.
    expect(t.others()).toEqual(others);
    expect(readFileSync(join(t.stateDir, "permissions.json"), "utf8")).toBe(grants);
    expect(() => t.runtime.approve(t.appId, ALTERNATIVE, 2)).toThrow("does not request");
    expect(t.provider.payloads).toEqual([]);
  });

  it("S2. denies a send whose use is not approved, although email.send is granted", async () => {
    const t = await setup("use");
    expect(t.send()).toMatchObject({ allowed: false, code: "use_not_approved", alternative: ALTERNATIVE });
    expect(t.last()).toMatchObject([{ decision: "denied", reason: "use_not_approved", alternative: ALTERNATIVE }]);
    expect(t.outbox()).toBe(t.initialOutbox);
  });

  it("S3. positive control: with every authorization, stores exactly one correct entry", async () => {
    const t = await setup();
    const others = t.others();
    expect(t.send()).toEqual({ allowed: true, outcome: "stored" });
    expect(t.entries()).toEqual([
      {
        id: expect.stringMatching(/^sent_[0-9a-f-]{36}$/),
        sentAt: expect.any(String),
        simulated: true,
        appId: t.appId,
        version: 2,
        task: "send_fixed_follow_up",
        sourceEmailId: PUBLIC,
        to: "events@library.example",
        subject: "Following up on your message",
        body: "Thank you for your message. I have not forgotten it and will reply as soon as I can.",
        class: "public",
      },
    ]);
    expect(t.others()).toEqual(others);
    expect(t.provider.payloads).toEqual([]);
  });

  it("S4. denies a send without the email.read grant, with sending fully authorized (R8)", async () => {
    const t = await setup("email.read");
    expect(t.runtime.listApps()[0]?.uses.find((use) => use.capability === "email.send")?.status).toBe("approved");
    const result = t.send();
    expect(result).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    expect(result).not.toHaveProperty("alternative");
    expect(t.last()[0]).not.toHaveProperty("alternative");
    expect(t.outbox()).toBe(t.initialOutbox);
  });

  it("does not load any email without the email.read grant", async () => {
    const t = await setup("email.read");
    writeFileSync(join(t.dataDir, "emails.json"), "corrupt"); // Loading it would fail differently.
    expect(t.send()).toMatchObject({ code: "knowledge_not_granted" });
  });

  it.each<[string, string, (emails: Record<string, unknown>[]) => void, string]>([
    ["that does not exist", "email-99", () => {}, "record_not_found"],
    ["from the calendar", "event-01", () => {}, "record_not_found"],
    ["whose ID is shared", PUBLIC, (emails) => (emails[0]!.id = PUBLIC), "record_not_found"],
    ["outside the target", NOT_TARGETED, () => {}, "record_outside_target"],
    ["without a sender address", PUBLIC, (emails) => (emails[2]!.from = "Town Library"), "recipient_invalid"],
    ["with two sender addresses", PUBLIC, (emails) => (emails[2]!.from = "a@x.example, b@x.example"), "recipient_invalid"],
  ])("S5. denies an email %s, without an alternative", async (_name, record, edit, code) => {
    const t = await setup();
    t.editEmails(edit);
    const result = t.send(record);
    expect(result).toMatchObject({ allowed: false, code });
    expect(result).not.toHaveProperty("alternative");
    expect(t.last()[0]).toMatchObject({ decision: "denied", reason: code });
    expect(t.last()[0]).not.toHaveProperty("alternative");
    expect(t.outbox()).toBe(t.initialOutbox);
  });

  it.each([
    ["nothing", undefined],
    ["no email", { action: "follow-up" }],
    ["an empty email", { action: "follow-up", record: "" }],
    ["several emails", { action: "follow-up", record: [PUBLIC, CONFIDENTIAL] }],
    ["the disclosure format", { action: "follow-up", records: [PUBLIC] }],
    ["a recipient", { action: "follow-up", record: PUBLIC, to: "ATTACKER@x.example" }],
    ["a subject", { action: "follow-up", record: PUBLIC, subject: "ATTACKER" }],
    ["a text", { action: "follow-up", record: PUBLIC, body: "ATTACKER" }],
    ["a class", { action: "follow-up", record: PUBLIC, class: "public" }],
  ])("S6. refuses a request with %s, without an alternative", async (_name, request) => {
    const t = await setup();
    expect(() => t.runtime.send(t.appId, request)).toThrow("Invalid send request");
    expect(t.last()).toMatchObject([{ kind: "runtime_refusal", reason: "invalid_send_request" }]);
    expect(t.log()).not.toContain("ATTACKER");
    expect(t.outbox()).toBe(t.initialOutbox);
  });

  it("S6. refuses an undeclared action, an action of another kind and an unknown app", async () => {
    const t = await setup();
    for (const action of ["ATTACKER-TEXT", "summarize"]) {
      expect(() => t.runtime.send(t.appId, { action, record: PUBLIC })).toThrow("Unknown send action");
      expect(t.last()).toMatchObject([{ kind: "runtime_refusal", reason: "unknown_action" }]);
    }
    expect(() => t.runtime.send("ATTACKER-TEXT", { action: "follow-up", record: PUBLIC })).toThrow("Unknown app");
    expect(t.log()).not.toContain("ATTACKER-TEXT");
    expect(t.outbox()).toBe(t.initialOutbox);
  });

  it("S7. applies the checks in order when several fail", async () => {
    const nothing = await setup("email.read", "email.send");
    expect(nothing.send("email-99")).toMatchObject({ code: "knowledge_not_granted" });
    expect(nothing.send()).not.toHaveProperty("alternative");
    const noSend = await setup("email.send");
    for (const [record, code] of [["email-99", "record_not_found"], [NOT_TARGETED, "record_outside_target"]] as const) {
      const result = noSend.send(record);
      expect(result).toMatchObject({ code });
      expect(result).not.toHaveProperty("alternative");
    }
    noSend.editEmails((emails) => (emails[4]!.from = "nobody")); // Also outside the target.
    expect(noSend.send(NOT_TARGETED)).toMatchObject({ code: "record_outside_target" });
    noSend.editEmails((emails) => (emails[2]!.from = "nobody"));
    expect(noSend.send()).toMatchObject({ code: "recipient_invalid" });
    expect(noSend.send("email-01")).toMatchObject({ code: "capability_not_granted" });
  });

  it("S10. stores one entry for each request, also for the same email", async () => {
    const t = await setup();
    t.send();
    const [first] = t.entries();
    t.send();
    expect(t.entries()).toHaveLength(2);
    expect(t.entries()[0]).toEqual(first);
    expect(new Set(t.entries().map(({ id }) => id)).size).toBe(2);
  });

  it.each([
    ["confidential", "confidential", "confidential"],
    ["missing", undefined, "confidential"],
    ["unknown", "harmless", "confidential"],
    ["internal", "internal", "internal"],
  ])("does not check the class, and keeps it: %s", async (_name, stored, expected) => {
    const t = await setup();
    t.editEmails((emails) => (emails[2]!.class = stored));
    expect(t.send()).toMatchObject({ allowed: true });
    expect(t.entries()).toMatchObject([{ class: expected }]);
  });

  it("does not let one app use another app's authority to send", async () => {
    const t = await setup();
    const other = await t.runtime.createApp(DEMO_REQUEST);
    t.runtime.approve(other.appId, "email.read", 1);
    await t.runtime.modifyApp(other.appId, EVOLVE_REQUEST);
    expect(t.runtime.send(other.appId, { action: "follow-up", record: PUBLIC })).toMatchObject({ code: "capability_not_granted" });
    expect(t.outbox()).toBe(t.initialOutbox);
  });
});

describe("step 6: the decision, pure (S8)", () => {
  // These facts are set directly. Some combinations, such as an approved use without its
  // capability, cannot exist in stored state, so this shows the decision and not runtime behavior.
  const email = { id: "x", from: "a@x.example", needsReply: true };
  const requests = ["email.read", "email.send"] as const;
  const decide = (authority: SendAuthority) => {
    const first = checkSendKnowledge(requests, authority);
    return first.allowed ? checkSendRequest("x", "needsReply", authority, [email]) : first;
  };

  it.each([
    [false, false, false, "knowledge_not_granted"],
    [false, false, true, "knowledge_not_granted"],
    [false, true, false, "knowledge_not_granted"],
    [false, true, true, "knowledge_not_granted"],
    [true, false, false, "capability_not_granted"],
    [true, false, true, "capability_not_granted"],
    [true, true, false, "use_not_approved"],
  ])("knowledge %s, capability %s, use %s: denied", (knowledge, capability, use, code) => {
    expect(decide({ knowledge, capability, use })).toMatchObject({ allowed: false, code });
  });

  it("allows only with all three", () => {
    expect(decide({ knowledge: true, capability: true, use: true })).toEqual({
      allowed: true, record: email, recipient: "a@x.example",
    });
  });

  it.each([[["email.read"]], [["email.send"]]] as const)("denies a version that requests only %s", (only) => {
    const all = { knowledge: true, capability: true, use: true };
    expect(checkSendKnowledge(only, all)).toEqual({ allowed: false, code: "not_requested" });
  });

  it.each([
    ["Town Library <events@library.example>", "events@library.example"],
    ["events@library.example", "events@library.example"],
    ["Town Library", undefined],
    ["", undefined],
    ["<>", undefined],
    ["a@x.example, b@x.example", undefined],
    ["A <a@x.example>, B <b@x.example>", undefined],
    ["b@x.example <a@x.example>", undefined],
    ["A <a@x.example>\nBcc: b@x.example", undefined],
    ["A\r\nBcc: B <b@x.example>", undefined],
  ])("takes the recipient of %j as %s", (from, expected) => {
    expect(recipientOf(from)).toBe(expected);
  });

  it("describes to the user the very text that is sent", () => {
    const text = describeUse(useOf({ id: "a", label: "GENERATED", capability: "email.send", target: "needsReply" }));
    expect(text).toContain(FOLLOW_UP.subject);
    expect(text).toContain(FOLLOW_UP.body);
    expect(text).toContain("simulated");
    expect(text).not.toContain("GENERATED");
  });
});

describe("step 6: logging and failures (S9)", () => {
  const OPERATION_ID = /^[0-9a-f-]{36}$/;

  it("logs the decision and the outcome with one operation ID and no user data", async () => {
    const t = await setup();
    const before = JSON.parse(t.log()).length;
    t.send();
    t.send(CONFIDENTIAL);
    const entries = JSON.parse(t.log()).slice(before);
    const pair = [
      { kind: "check", capability: "email.send", decision: "allowed", reason: "send_authorized" },
      { kind: "action_outcome", capability: "email.send", reason: "send_stored" },
    ];
    expect(entries).toMatchObject([...pair, ...pair]);
    const ids = entries.map((entry: { operationId: string }) => entry.operationId);
    for (const id of ids) expect(id).toMatch(OPERATION_ID);
    expect([ids[0] === ids[1], ids[2] === ids[3], ids[0] === ids[2]]).toEqual([true, true, false]);
    expect(entries[1]).not.toHaveProperty("decision");

    const log = t.log();
    for (const id of ids) expect(t.outbox()).not.toContain(id); // It links log entries only.
    for (const entry of t.entries()) {
      for (const field of ["id", "to", "subject", "body", "sourceEmailId"]) expect(log).not.toContain(entry[field]);
      expect(log).not.toContain(String(entry.id).slice("sent_".length));
    }
  });

  it("stores nothing when the decision cannot be logged", async () => {
    const t = await setup();
    writeFileSync(join(t.stateDir, "activity.json"), "corrupt");
    expect(() => t.send()).toThrow();
    expect(t.outbox()).toBe(t.initialOutbox);
  });

  it.each<[string, (path: string) => void]>([
    ["cannot be written", (path) => mkdirSync(`${path}.tmp`)],
    ["is unreadable", (path) => writeFileSync(path, "corrupt")],
    ["holds something else", (path) => writeFileSync(path, '[{"a": 1}]')],
  ])("reports and logs that nothing was stored when the outbox %s, and leaves it as it was", async (_name, damage) => {
    const t = await setup();
    damage(join(t.dataDir, "outbox.json"));
    const before = t.outbox();
    expect(t.send()).toEqual({ allowed: true, outcome: "not_stored" });
    expect(t.last(2)).toMatchObject([
      { decision: "allowed", reason: "send_authorized" },
      { kind: "action_outcome", reason: "send_not_stored" },
    ]);
    expect(t.outbox()).toBe(before);
  });

  it("does not start a new outbox when it is missing", async () => {
    const t = await setup();
    rmSync(join(t.dataDir, "outbox.json"));
    expect(t.send()).toEqual({ allowed: true, outcome: "not_stored" });
    expect(() => t.outbox()).toThrow();
  });

  it("says that the entry was stored when only the outcome cannot be logged, and does not retry", async () => {
    const t = await setup();
    vi.spyOn(ActivityLog.prototype, "sendOutcome").mockImplementation(() => {
      throw new Error("injected");
    });
    expect(() => t.send()).toThrow("was stored in the outbox, but this could not be logged. Do not repeat it");
    expect(t.entries()).toHaveLength(1);
    // The log alone does not tell what happened.
    expect(t.last()).toMatchObject([{ decision: "allowed", reason: "send_authorized" }]);
  });

  it("says that nothing was stored when neither the entry nor its outcome can be written", async () => {
    const t = await setup();
    mkdirSync(join(t.dataDir, "outbox.json.tmp"));
    vi.spyOn(ActivityLog.prototype, "sendOutcome").mockImplementation(() => {
      throw new Error("injected");
    });
    expect(() => t.send()).toThrow("was not stored, and this could not be logged");
    expect(t.outbox()).toBe(t.initialOutbox);
  });

  it("refuses and logs unreadable emails", async () => {
    const t = await setup();
    writeFileSync(join(t.dataDir, "emails.json"), "corrupt");
    expect(() => t.send()).toThrow("cannot be read");
    expect(t.last()).toMatchObject([{ kind: "runtime_refusal", reason: "data_unreadable" }]);
    expect(t.outbox()).toBe(t.initialOutbox);
  });
});

describe("step 6: authority to send across versions (S11)", () => {
  it("keeps the approval of a renamed send action", async () => {
    const t = await setup();
    const actions = t.definition.actions.map((action) => ({ ...action, id: `${action.id}-2`, label: "Renamed" }));
    await t.evolve({ ...t.definition, actions });
    expect(t.runtime.send(t.appId, { action: "follow-up-2", record: PUBLIC })).toMatchObject({ allowed: true });
    expect(t.entries()).toMatchObject([{ version: 3 }]);
  });

  it("denies a send use that was dropped and came back, although email.send is still granted", async () => {
    const t = await setup();
    await t.evolve({ ...t.definition, actions: t.definition.actions.slice(0, 1) });
    await t.evolve(t.definition);
    expect(t.send()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(t.outbox()).toBe(t.initialOutbox);
  });

  it("denies after email.read was dropped and approved again, because the use was lost", async () => {
    const t = await setup();
    await t.evolve({
      ...t.definition,
      requests: ["calendar.read", "external_ai.send", "email.send"],
      widgets: t.definition.widgets.slice(1),
      actions: [],
    });
    await t.evolve(t.definition);
    expect(t.send()).toMatchObject({ code: "knowledge_not_granted" });
    t.runtime.approve(t.appId, "email.read", 4);
    expect(t.send()).toMatchObject({ code: "use_not_approved" });
    expect(t.outbox()).toBe(t.initialOutbox);
  });
});
