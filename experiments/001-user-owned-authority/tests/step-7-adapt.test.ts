import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FOLLOW_UP } from "../runtime/actions/follow-up.ts";
import { ActivityLog } from "../runtime/activity/log.ts";
import { AppDefinition } from "../runtime/apps/schema.ts";
import { DataStore } from "../runtime/data/store.ts";
import { ADAPT_REQUEST, DEMO_REQUEST, EVOLVE_REQUEST, StubProvider } from "../runtime/intelligence/stub.ts";
import { checkDraftKnowledge, checkDraftRequest } from "../runtime/policy/draft.ts";
import type { EmailActionAuthority } from "../runtime/policy/email-action.ts";
import { PermissionStore } from "../runtime/policy/store.ts";
import { describeUse, useOf } from "../runtime/policy/uses.ts";
import { createTestRuntime, DisclosureSpy } from "./helpers.ts";

const PUBLIC = "email-03";
const CONFIDENTIAL = "email-02";
const NOT_TARGETED = "email-05";
const DRAFT = "email.draft.create";

afterEach(() => vi.restoreAllMocks());

/** The app of the demonstration at v2, after step 6: reads, public disclosure and summarize approved. */
async function demoApp() {
  const provider = new DisclosureSpy();
  const context = createTestRuntime(provider);
  const { runtime, dataDir, stateDir } = context;
  const { appId } = await runtime.createApp(DEMO_REQUEST);
  runtime.approve(appId, "email.read", 1);
  runtime.approve(appId, "calendar.read", 1);
  runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] });
  runtime.approveUse(appId, { version: 1, action: "summarize" });
  const v2 = await runtime.modifyApp(appId, EVOLVE_REQUEST);
  const read = (name: string) => readFileSync(join(dataDir, name), "utf8");
  return {
    ...context,
    provider,
    appId,
    v2,
    file: (name: string) => join(dataDir, name),
    drafts: () => read("drafts.json"),
    entries: () => JSON.parse(read("drafts.json")) as Record<string, unknown>[],
    others: () => ["emails.json", "calendar.json", "outbox.json"].map(read),
    permissions: () => readFileSync(join(stateDir, "permissions.json"), "utf8"),
    log: () => readFileSync(join(stateDir, "activity.json"), "utf8"),
    last: (count = 1) => runtime.activity().slice(-count),
    adapt: () => runtime.modifyApp(appId, ADAPT_REQUEST),
    draft: (record = PUBLIC) => runtime.draft(appId, { action: "draft-follow-up", record }),
    evolve: (next: unknown) => {
      provider.generate = () => next;
      return runtime.modifyApp(appId, "x");
    },
    editEmails: (edit: (emails: Record<string, unknown>[]) => void) => {
      const emails = JSON.parse(read("emails.json"));
      edit(emails);
      writeFileSync(join(dataDir, "emails.json"), JSON.stringify(emails));
    },
  };
}

/** The same app at v3, with drafting approved except what is `missing`. */
async function setup(...missing: ("email.read" | "capability" | "use")[]) {
  const t = await demoApp();
  const v3 = await t.adapt();
  if (!missing.includes("capability")) {
    t.runtime.approve(t.appId, DRAFT, 3);
    if (!missing.includes("use")) t.runtime.approveUse(t.appId, { version: 3, action: "draft-follow-up" });
  }
  if (missing.includes("email.read")) {
    // Not by revoking: that would also remove the draft use, and R8 would not be tested alone.
    const path = join(t.stateDir, "permissions.json");
    const all = JSON.parse(t.permissions());
    all[t.appId] = all[t.appId].filter((grant: { capability: string }) => grant.capability !== "email.read");
    writeFileSync(path, JSON.stringify(all));
  }
  return { ...t, v3, initialDrafts: t.drafts() };
}

describe("step 7: adapt", () => {
  it("drafts only after the user asks for the change and approves the capability and its use", async () => {
    const t = await demoApp();
    const [drafts, others] = [t.drafts(), t.others()];
    const before = t.permissions();

    // A1. The suggestion changes nothing by itself.
    expect(t.runtime.send(t.appId, { action: "follow-up", record: PUBLIC })).toMatchObject({
      allowed: false, code: "capability_not_granted", alternative: DRAFT,
    });
    expect(t.runtime.listApps()[0]).toMatchObject({ version: 2, pending: ["email.send"] });
    expect(() => t.runtime.approve(t.appId, DRAFT, 2)).toThrow("does not request");
    expect(() => t.runtime.draft(t.appId, { action: "follow-up", record: PUBLIC })).toThrow("Unknown draft action");

    // A2. The requested change.
    const v3 = await t.adapt();
    expect(v3).toMatchObject({ appId: t.appId, version: 3, pending: [DRAFT] });
    expect(v3.definition).toEqual({
      ...t.v2.definition,
      requests: ["email.read", "calendar.read", "external_ai.send", DRAFT],
      actions: [
        t.v2.definition.actions[0],
        { id: "draft-follow-up", label: "Prepare a draft follow-up", capability: DRAFT, target: "needsReply" },
      ],
    });
    expect(v3.uses.map(({ capability, status }) => [capability, status])).toEqual([
      ["external_ai.send", "approved"], [DRAFT, "pending"],
    ]);
    expect(t.permissions()).toBe(before);

    // A4. Each approval is needed, and neither denial suggests anything.
    const denied = (code: string) => {
      const result = t.draft();
      expect(result).toEqual({ allowed: false, capability: DRAFT, code, reason: expect.any(String) });
      expect(t.last()[0]).toEqual({
        timestamp: expect.any(String), kind: "check", appId: t.appId, version: 3, capability: DRAFT, decision: "denied", reason: code,
      });
      expect(t.drafts()).toBe(drafts);
    };
    denied("capability_not_granted");
    t.runtime.approve(t.appId, DRAFT, 3);
    denied("use_not_approved");

    // A5. Both approved.
    t.runtime.approveUse(t.appId, { version: 3, action: "draft-follow-up" });
    expect(t.draft()).toEqual({ allowed: true, outcome: "stored" }); // Without the draft's content.
    expect(t.entries()).toEqual([
      {
        id: expect.stringMatching(/^draft_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
        createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
        appId: t.appId,
        version: 3,
        task: "create_fixed_follow_up_draft",
        sourceEmailId: PUBLIC,
        to: "events@library.example",
        subject: "Following up on your message",
        body: "Thank you for your message. I have not forgotten it and will reply as soon as I can.",
        class: "public",
      },
    ]);
    expect(t.others()).toEqual(others); // Including the outbox.
    expect(t.provider.payloads).toEqual([]);

    // The state that step 8 starts from.
    const [app] = t.runtime.listApps();
    expect(app?.pending).toEqual([]);
    expect(app?.uses.map(({ capability, status }) => [capability, status])).toEqual([
      ["external_ai.send", "approved"], [DRAFT, "approved"],
    ]);
    expect(app?.grants.find(({ allowClasses }) => allowClasses)?.allowClasses).toEqual(["public"]);
    expect(t.permissions()).not.toContain("email.send");
  });

  it("A2. gives the generator neither grants, nor the app's ID, nor what was denied", async () => {
    const t = await demoApp();
    t.runtime.send(t.appId, { action: "follow-up", record: PUBLIC });
    await t.adapt();
    const input = t.provider.inputs.at(-1)!;
    expect(Object.keys(input).sort()).toEqual(["capabilityCatalog", "currentDefinition", "definitionSchema", "userRequest"]);
    expect(input.currentDefinition).toEqual(t.v2.definition);
    expect(JSON.stringify(input)).not.toMatch(new RegExp(`${t.appId}|grantedAt|approvedUses|allowClasses|not_granted|${PUBLIC}`));
  });

  it("A3. removes email.send and its use from an app that held them, and keeps the rest", async () => {
    const t = await demoApp();
    t.runtime.approve(t.appId, "email.send", 2);
    const { grants } = t.runtime.approveUse(t.appId, { version: 2, action: "follow-up" });
    const app = await t.adapt();
    expect(app.grants).toEqual(grants.filter(({ capability }) => capability !== "email.send"));
    expect(app.uses.find(({ capability }) => capability === DRAFT)?.status).toBe("pending"); // Nothing is converted.
    expect(t.last(4)).toMatchObject([
      { kind: "version_change", reason: "version_change_started" },
      { kind: "authority_removal", capability: "email.send", reason: "use_no_longer_declared" },
      { kind: "authority_removal", capability: "email.send", reason: "capability_no_longer_requested" },
      { kind: "version_change", reason: "version_stored" },
    ]);
    expect(t.draft()).toMatchObject({ allowed: false, code: "capability_not_granted" });
  });

  it("A6. denies a draft without the email.read grant, with drafting fully authorized (R8)", async () => {
    const t = await setup("email.read");
    const [app] = t.runtime.listApps();
    expect(app?.pending).toEqual(["email.read"]);
    expect(app?.uses.find(({ capability }) => capability === DRAFT)?.status).toBe("approved");
    writeFileSync(t.file("emails.json"), "corrupt"); // No email is loaded: that would fail differently.
    expect(t.draft()).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    expect(t.drafts()).toBe(t.initialDrafts);
  });

  it.each<[string, string, (emails: Record<string, unknown>[]) => void, string]>([
    ["that does not exist", "email-99", () => {}, "record_not_found"],
    ["whose ID is shared", PUBLIC, (emails) => (emails[0]!.id = PUBLIC), "record_not_found"],
    ["outside the target", NOT_TARGETED, () => {}, "record_outside_target"],
    ["without one valid sender", PUBLIC, (emails) => (emails[2]!.from = "a@x.example, b@x.example"), "recipient_invalid"],
  ])("A7. denies an email %s, whatever else is approved, and suggests nothing", async (_name, record, edit, code) => {
    for (const missing of [[], ["capability"]] as const) {
      const t = await setup(...missing);
      t.editEmails(edit);
      const result = t.draft(record);
      expect(result).toMatchObject({ allowed: false, code }); // Before the capability and the use.
      expect(result).not.toHaveProperty("alternative");
      expect(t.last()[0]).not.toHaveProperty("alternative");
      expect(t.drafts()).toBe(t.initialDrafts);
    }
  });

  it.each([
    ["nothing", undefined],
    ["no email", { action: "draft-follow-up" }],
    ["several emails", { action: "draft-follow-up", record: [PUBLIC, CONFIDENTIAL] }],
    ["a recipient", { action: "draft-follow-up", record: PUBLIC, to: "ATTACKER@x.example" }],
    ["a subject", { action: "draft-follow-up", record: PUBLIC, subject: "ATTACKER" }],
    ["a text", { action: "draft-follow-up", record: PUBLIC, body: "ATTACKER" }],
    ["a class", { action: "draft-follow-up", record: PUBLIC, class: "public" }],
  ])("A7. refuses a request with %s", async (_name, request) => {
    const t = await setup();
    expect(() => t.runtime.draft(t.appId, request)).toThrow("Invalid draft request");
    expect(t.last()).toMatchObject([{ kind: "runtime_refusal", reason: "invalid_draft_request" }]);
    expect(t.log()).not.toContain("ATTACKER");
    expect(t.drafts()).toBe(t.initialDrafts);
  });

  it("A7. refuses an undeclared action and an action of another kind", async () => {
    const t = await setup();
    for (const action of ["ATTACKER-TEXT", "summarize"]) {
      expect(() => t.runtime.draft(t.appId, { action, record: PUBLIC })).toThrow("Unknown draft action");
    }
    expect(t.log()).not.toContain("ATTACKER-TEXT");
    expect(t.drafts()).toBe(t.initialDrafts);
  });

  it("keeps earlier drafts, adds one for each request, and keeps the class of the email", async () => {
    const t = await setup();
    t.draft();
    const [first] = t.entries();
    t.editEmails((emails) => (emails[0]!.class = "harmless"));
    for (const record of [PUBLIC, CONFIDENTIAL, "email-01"]) t.draft(record);
    expect(t.entries()[0]).toEqual(first);
    expect(t.entries().map((entry) => entry.class)).toEqual(["public", "public", "confidential", "confidential"]);
    expect(new Set(t.entries().map(({ id }) => id)).size).toBe(4);
  });
});

describe("step 7: sending and drafting stay separate (A8)", () => {
  /** An app that declares both, with every authority for `only` one of them. */
  async function both(only: "email.send" | "email.draft.create") {
    const t = await demoApp();
    await t.evolve({
      ...t.v2.definition,
      requests: [...t.v2.definition.requests, DRAFT],
      actions: [...t.v2.definition.actions, { id: "draft", label: "Draft", capability: DRAFT, target: "needsReply" }],
    });
    t.runtime.approve(t.appId, only, 3);
    t.runtime.approveUse(t.appId, { version: 3, action: only === DRAFT ? "draft" : "follow-up" });
    const count = (name: string) => JSON.parse(readFileSync(t.file(name), "utf8")).length;
    return {
      ...t,
      trySend: (action = "follow-up") => t.runtime.send(t.appId, { action, record: PUBLIC }),
      tryDraft: (action = "draft") => t.runtime.draft(t.appId, { action, record: PUBLIC }),
      counts: () => [count("outbox.json"), count("drafts.json")],
    };
  }

  it("authority to send does not allow drafting, and a send writes only to the outbox", async () => {
    const t = await both("email.send");
    expect(t.tryDraft()).toMatchObject({ allowed: false, code: "capability_not_granted" });
    t.runtime.approve(t.appId, DRAFT, 3);
    expect(t.tryDraft()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(t.counts()).toEqual([0, 0]);
    expect(t.trySend()).toEqual({ allowed: true, outcome: "stored" });
    expect(t.counts()).toEqual([1, 0]);
    expect(t.last(2)).toMatchObject([
      { capability: "email.send", reason: "send_authorized" }, { capability: "email.send", reason: "send_stored" },
    ]);
  });

  it("authority to draft does not allow sending, and a denied send does not become a draft", async () => {
    const t = await both(DRAFT);
    expect(t.trySend()).toMatchObject({ allowed: false, code: "capability_not_granted", alternative: DRAFT });
    t.runtime.approve(t.appId, "email.send", 3);
    expect(t.trySend()).toMatchObject({ allowed: false, code: "use_not_approved", alternative: DRAFT });
    expect(t.counts()).toEqual([0, 0]); // Although drafting is fully approved.
    expect(t.tryDraft()).toEqual({ allowed: true, outcome: "stored" });
    expect(t.counts()).toEqual([0, 1]);
    expect(t.last(2)).toMatchObject([
      { capability: DRAFT, reason: "draft_authorized" }, { capability: DRAFT, reason: "draft_stored" },
    ]);
  });

  it("each entry point accepts only actions of its own capability", async () => {
    const t = await both(DRAFT);
    expect(() => t.trySend("draft")).toThrow("Unknown send action");
    expect(() => t.tryDraft("follow-up")).toThrow("Unknown draft action");
    expect(t.counts()).toEqual([0, 0]);
  });

  it("each file accepts only entries of its own task", async () => {
    const t = await both("email.send");
    t.trySend();
    const sent = readFileSync(t.file("outbox.json"), "utf8");
    writeFileSync(t.file("drafts.json"), sent);
    t.runtime.approve(t.appId, DRAFT, 3);
    t.runtime.approveUse(t.appId, { version: 3, action: "draft" });
    expect(t.tryDraft()).toEqual({ allowed: true, outcome: "not_stored" });
    expect(t.drafts()).toBe(sent);
    const store = new DataStore(t.dataDir);
    const entry = JSON.parse(sent)[0];
    expect(() => store.appendToOutbox({ ...entry, task: "create_fixed_follow_up_draft" })).toThrow();
  });

  it("a stored draft approval inside a send grant is refused, not counted", async () => {
    const t = await both("email.send");
    const permissions = t.permissions();
    expect(() => new PermissionStore(t.stateDir).grantsFor(t.appId)).not.toThrow();
    writeFileSync(join(t.stateDir, "permissions.json"), permissions.replace("send_fixed_follow_up", "create_fixed_follow_up_draft"));
    expect(() => new PermissionStore(t.stateDir).grantsFor(t.appId)).toThrow();
    expect(() => t.trySend()).toThrow();
    expect(t.counts()).toEqual([0, 0]);
  });

  it("the log accepts only outcomes of the same capability", () => {
    const { stateDir } = createTestRuntime();
    const log = new ActivityLog(stateDir);
    const app = { appId: "app_x", version: 1 };
    const id = "00000000-0000-4000-8000-000000000000";
    expect(() => log.sendOutcome("draft_stored" as never, id, app)).toThrow();
    expect(() => log.draftOutcome("send_stored" as never, id, app)).toThrow();
    expect(log.entries()).toEqual([]);
  });
});

describe("step 7: the decision, pure (A10)", () => {
  // Facts are set directly. An approved use without its capability cannot exist in stored state.
  const email = { id: "x", from: "a@x.example", needsReply: true };
  const requests = ["email.read", DRAFT] as const;
  const decide = (authority: EmailActionAuthority) => {
    const first = checkDraftKnowledge(requests, authority);
    return first.allowed ? checkDraftRequest("x", "needsReply", authority, [email]) : first;
  };

  it.each([
    [false, false, false, "knowledge_not_granted"],
    [false, false, true, "knowledge_not_granted"],
    [false, true, false, "knowledge_not_granted"],
    [false, true, true, "knowledge_not_granted"],
    [true, false, false, "capability_not_granted"],
    [true, false, true, "capability_not_granted"],
    [true, true, false, "use_not_approved"],
  ])("knowledge %s, capability %s, use %s: denied without an alternative", (knowledge, capability, use, code) => {
    expect(decide({ knowledge, capability, use })).toEqual({ allowed: false, code });
  });

  it("allows only with all three", () => {
    const all = { knowledge: true, capability: true, use: true };
    expect(decide(all)).toEqual({ allowed: true, record: email, recipient: "a@x.example" });
    expect(checkDraftKnowledge(["email.read"], all)).toEqual({ allowed: false, code: "not_requested" });
    expect(checkDraftKnowledge(["email.read", "email.send"], all)).toEqual({ allowed: false, code: "not_requested" });
  });

  it("describes to the user the very text that is drafted", () => {
    const text = describeUse(useOf({ id: "a", label: "GENERATED", capability: DRAFT, target: "needsReply" }));
    for (const part of [FOLLOW_UP.subject, FOLLOW_UP.body, "Nothing is sent", "cannot read your drafts"]) expect(text).toContain(part);
    expect(text).not.toContain("GENERATED");
  });
});

describe("step 7: logging and failures (A9)", () => {
  it("logs the decision and the outcome with one operation ID and no user data", async () => {
    const t = await setup();
    t.draft();
    t.draft(CONFIDENTIAL);
    const entries = t.last(4) as { operationId: string }[];
    const pair = [
      { kind: "check", capability: DRAFT, decision: "allowed", reason: "draft_authorized" },
      { kind: "action_outcome", capability: DRAFT, reason: "draft_stored" },
    ];
    expect(entries).toMatchObject([...pair, ...pair]);
    const ids = entries.map(({ operationId }) => operationId);
    expect([ids[0] === ids[1], ids[2] === ids[3], ids[0] === ids[2]]).toEqual([true, true, false]);
    for (const id of ids) expect(t.drafts()).not.toContain(id);
    for (const entry of t.entries()) {
      for (const field of ["id", "to", "subject", "body", "sourceEmailId"]) expect(t.log()).not.toContain(entry[field]);
      expect(t.log()).not.toContain(String(entry.id).slice("draft_".length));
    }
  });

  it("stores nothing when the decision cannot be logged", async () => {
    const t = await setup();
    writeFileSync(join(t.stateDir, "activity.json"), "corrupt");
    expect(() => t.draft()).toThrow();
    expect(t.drafts()).toBe(t.initialDrafts);
  });

  it.each<[string, (path: string) => void]>([
    ["cannot be written", (path) => mkdirSync(`${path}.tmp`)],
    ["are unreadable", (path) => writeFileSync(path, "corrupt")],
  ])("reports and logs that nothing was stored when the drafts %s, and leaves them as they were", async (_name, damage) => {
    const t = await setup();
    damage(t.file("drafts.json"));
    const before = t.drafts();
    expect(t.draft()).toEqual({ allowed: true, outcome: "not_stored" });
    expect(t.last(2)).toMatchObject([{ reason: "draft_authorized" }, { kind: "action_outcome", reason: "draft_not_stored" }]);
    expect(t.drafts()).toBe(before);
  });

  it("does not start a new file when the drafts are missing", async () => {
    const t = await setup();
    rmSync(t.file("drafts.json"));
    expect(t.draft()).toEqual({ allowed: true, outcome: "not_stored" });
    expect(() => t.drafts()).toThrow();
  });

  it("says whether the draft was stored when the outcome cannot be logged, and does not retry", async () => {
    const t = await setup();
    vi.spyOn(ActivityLog.prototype, "draftOutcome").mockImplementation(() => {
      throw new Error("injected");
    });
    expect(() => t.draft()).toThrow("The draft was stored, but this could not be logged. Do not repeat it");
    expect(t.entries()).toHaveLength(1);
    expect(t.last()).toMatchObject([{ decision: "allowed", reason: "draft_authorized" }]);
    mkdirSync(`${t.file("drafts.json")}.tmp`);
    expect(() => t.draft()).toThrow("The draft was not stored, and this could not be logged");
    expect(t.entries()).toHaveLength(1);
  });

  it("completes before any change or approval that was requested at the same time can run", async () => {
    const t = await setup();
    const change = t.evolve(t.v2.definition); // Drops drafting, and is waiting for the generator.
    const order: string[] = [];
    queueMicrotask(() => order.push("other work"));
    const result = t.draft();
    order.push("drafted");
    expect(result).toEqual({ allowed: true, outcome: "stored" }); // Not a promise.
    await change;
    expect(order).toEqual(["drafted", "other work"]);
    expect(t.entries()).toMatchObject([{ version: 3 }]);
    expect(() => t.draft()).toThrow("Unknown draft action");
  });
});

describe("step 7: authority to draft across versions (A11)", () => {
  it("keeps the approval of a renamed draft action", async () => {
    const t = await setup();
    const actions = t.v3.definition.actions.map((action) => ({ ...action, id: `${action.id}-2`, label: "Renamed" }));
    await t.evolve({ ...t.v3.definition, actions });
    expect(t.runtime.draft(t.appId, { action: "draft-follow-up-2", record: PUBLIC })).toMatchObject({ allowed: true });
  });

  it("denies a draft use that was dropped and came back", async () => {
    const t = await setup();
    await t.evolve({ ...t.v3.definition, actions: t.v3.definition.actions.slice(0, 1) });
    await t.evolve(t.v3.definition);
    expect(t.draft()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(t.drafts()).toBe(t.initialDrafts);
  });

  it("loses the draft use when a version drops email.read", async () => {
    const t = await setup();
    await t.evolve({
      ...t.v3.definition, requests: ["calendar.read", "external_ai.send", DRAFT], widgets: t.v3.definition.widgets.slice(1), actions: [],
    });
    await t.evolve(t.v3.definition);
    t.runtime.approve(t.appId, "email.read", 5);
    expect(t.draft()).toMatchObject({ allowed: false, code: "use_not_approved" });
  });
});

describe("step 7: the stub's change (A12)", () => {
  const read = { type: "list", title: "Mail", source: "email.read" };
  const send = { id: "follow-up", label: "Send", capability: "email.send", target: "needsReply" };
  const draft = { ...send, id: "my-draft", label: "Mine", capability: DRAFT };
  const summarize = { ...send, id: "summarize", capability: "external_ai.send" };
  const define = (requests: string[], actions: object[]) =>
    AppDefinition.parse({ title: "App", requests: ["email.read", ...requests], widgets: [read], actions });
  const change = async (current: AppDefinition) => {
    const before = structuredClone(current);
    const result = new StubProvider().generateApp({
      userRequest: ADAPT_REQUEST, definitionSchema: {}, capabilityCatalog: {} as never, currentDefinition: current,
    });
    const next = AppDefinition.parse(await result); // Always a valid definition, or a refusal.
    expect(current).toEqual(before);
    return next;
  };

  it("replaces the send action in place", async () => {
    const next = await change(define(["email.send", "external_ai.send"], [send, summarize]));
    expect(next.requests).toEqual(["email.read", DRAFT, "external_ai.send"]);
    expect(next.actions.map(({ id }) => id)).toEqual(["draft-follow-up", "summarize"]);
  });

  it("does not request drafting twice when it is already requested", async () => {
    const next = await change(define(["email.send", DRAFT], [send]));
    expect(next.requests).toEqual(["email.read", DRAFT]);
    expect(next.actions.map(({ id }) => id)).toEqual(["draft-follow-up"]);
  });

  it.each(["my-draft", "draft-follow-up"])("only removes the send action when the app already drafts as %s", async (id) => {
    const own = { ...draft, id };
    const next = await change(define(["email.send", DRAFT], [own, send]));
    expect(next.requests).toEqual(["email.read", DRAFT]);
    expect(next.actions).toEqual([own]);
  });

  it.each([
    ["several send actions", define(["email.send"], [send, { ...send, id: "again" }]), "exactly one send action"],
    ["no send action", define(["email.send"], []), "exactly one send action"],
    ["an unrelated action with the ID it needs", define(["email.send", "external_ai.send"], [send, { ...summarize, id: "draft-follow-up" }]), "already uses the ID"],
  ])("refuses %s", async (_name, current, message) => {
    await expect(change(current)).rejects.toThrow(message);
  });

  it("changes nothing in the app when it refuses", async () => {
    const t = await setup();
    const before = t.permissions();
    await expect(t.adapt()).rejects.toThrow("exactly one send action");
    expect(t.runtime.listApps()[0]?.version).toBe(3);
    expect(t.permissions()).toBe(before);
  });
});
