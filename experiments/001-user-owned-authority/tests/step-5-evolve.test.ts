import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityLog } from "../runtime/activity/log.ts";
import { AppStore } from "../runtime/apps/store.ts";
import type { CapabilityId } from "../runtime/capabilities/registry.ts";
import { GenerationRefused } from "../runtime/intelligence/provider.ts";
import { DEMO_REQUEST, EVOLVE_REQUEST } from "../runtime/intelligence/stub.ts";
import { Runtime } from "../runtime/runtime.ts";
import { createTestRuntime, DisclosureSpy, validDefinition } from "./helpers.ts";

const PUBLIC = "email-03";
const CONFIDENTIAL = "email-02";
const DATA_FILES = ["emails.json", "calendar.json", "drafts.json", "outbox.json"];

const base = validDefinition();
const [emailList, calendarList] = base.widgets;
const [summarize] = base.actions;
const noActions = { ...base, actions: [] as typeof base.actions };
const withoutDisclosure = { ...noActions, requests: ["email.read", "calendar.read"] };
const withoutEmail = { ...noActions, requests: ["calendar.read", "external_ai.send"], widgets: [calendarList] };
const withEmailAction = {
  ...base,
  requests: [...base.requests, "email.send"],
  actions: [summarize, { id: "follow-up", label: "Send", capability: "email.send", target: "needsReply" }],
};

afterEach(() => vi.restoreAllMocks());

/** v1 is `first`, with every requested capability granted and the summarize use approved, unless told otherwise. */
async function setup({ first = base as unknown, approve = true, use = true } = {}) {
  const provider = new DisclosureSpy();
  provider.generate = () => first;
  const context = createTestRuntime(provider);
  const { runtime, dataDir, stateDir } = context;
  const app = await runtime.createApp("x");
  const { appId } = app;
  const permissions = join(stateDir, "permissions.json");
  const data = () => DATA_FILES.map((name) => readFileSync(join(dataDir, name), "utf8"));

  const grant = (capability: CapabilityId, version: number) =>
    capability === "external_ai.send"
      ? runtime.approveDisclosure(appId, { version, allowClasses: ["public"] })
      : runtime.approve(appId, capability, version);
  if (approve) {
    for (const capability of app.definition.requests) grant(capability, 1);
    if (use) runtime.approveUse(appId, { version: 1, action: "summarize" });
  }
  return {
    ...context,
    appId,
    provider,
    grant,
    data,
    initialData: data(),
    app: () => runtime.listApps()[0]!,
    evolve: (definition: unknown) => {
      provider.generate = () => definition;
      return runtime.modifyApp(appId, "x");
    },
    /** Each call of `modifyApp` waits until its definition is supplied here, in any order. */
    onDemand: () => {
      const answers: ((definition: unknown) => void)[] = [];
      provider.generate = () => new Promise((resolve) => answers.push(resolve));
      return answers;
    },
    send: (action = "summarize", record = PUBLIC) => runtime.disclose(appId, { action, records: [record] }),
    authority: () => readFileSync(permissions, "utf8"),
    granted: () => (JSON.parse(readFileSync(permissions, "utf8"))[appId] as { capability: string }[]).map((g) => g.capability),
    versions: () => readdirSync(join(stateDir, "apps", appId)).filter((name) => name.endsWith(".json")).sort(),
    reasons: (count: number) => runtime.activity().slice(-count).map((entry) => entry.reason),
    failPermissions: () => mkdirSync(`${permissions}.tmp`),
    failPublication: (version: number) => mkdirSync(join(stateDir, "apps", appId, `v${version}.json.tmp`)),
    restart: () => new Runtime({ dataDir, stateDir, provider }),
  };
}

describe("step 5: evolve, with the stub", () => {
  it("stores v2 of the same app with email.send and its use pending, and keeps the rest", async () => {
    const provider = new DisclosureSpy();
    const { runtime, dataDir, stateDir } = createTestRuntime(provider);
    const v1 = await runtime.createApp(DEMO_REQUEST);
    const { appId } = v1;
    runtime.approve(appId, "email.read", 1);
    runtime.approve(appId, "calendar.read", 1);
    runtime.approveDisclosure(appId, { version: 1, allowClasses: ["public"] });
    const { grants } = runtime.approveUse(appId, { version: 1, action: "summarize" });
    const authority = readFileSync(join(stateDir, "permissions.json"), "utf8");
    const data = DATA_FILES.map((name) => readFileSync(join(dataDir, name), "utf8"));

    const v2 = await runtime.modifyApp(appId, EVOLVE_REQUEST);
    expect(v2).toMatchObject({ appId, version: 2, grants, pending: ["email.send"] });
    expect(v2.definition.widgets).toEqual(v1.definition.widgets);
    expect(v2.uses.map(({ capability, status, trigger }) => [capability, status, trigger])).toEqual([
      ["external_ai.send", "approved", "manual"],
      ["email.send", "pending", "manual"],
    ]);
    expect(readFileSync(join(stateDir, "permissions.json"), "utf8")).toBe(authority);
    expect(DATA_FILES.map((name) => readFileSync(join(dataDir, name), "utf8"))).toEqual(data);
    expect(await runtime.disclose(appId, { action: "summarize", records: [PUBLIC] })).toMatchObject({ allowed: true });
    expect(provider.payloads).toHaveLength(1);
    await expect(runtime.modifyApp(appId, EVOLVE_REQUEST)).rejects.toThrow("already made");
  });

  it("sends the generator only the request, the schema, the catalog and the current definition (I3)", async () => {
    const t = await setup();
    await t.runtime.modifyApp(t.appId, "My change").catch(() => undefined);
    const input = t.provider.inputs.at(-1)!;
    expect(Object.keys(input).sort()).toEqual(["capabilityCatalog", "currentDefinition", "definitionSchema", "userRequest"]);
    expect(input.userRequest).toBe("My change");
    expect(input.currentDefinition).toEqual(t.app().definition);
    const sent = JSON.stringify(input);
    expect(sent).not.toContain(t.appId);
    expect(sent).not.toMatch(/grantedAt|allowClasses|approvedUses/);
    for (const record of JSON.parse(readFileSync(join(t.dataDir, "emails.json"), "utf8"))) {
      for (const field of ["id", "from", "subject", "body"]) expect(sent).not.toContain(record[field]);
    }
  });

  it("gives the generator a copy, so it cannot change the definition the runtime holds", async () => {
    const t = await setup();
    t.provider.generate = ({ currentDefinition }) => {
      currentDefinition!.requests.length = 0;
      return "invalid";
    };
    await expect(t.runtime.modifyApp(t.appId, "x")).rejects.toThrow("failed validation");
    expect(t.app().definition.requests).toEqual(base.requests);
  });

  it("logs a change without request text or generated text", async () => {
    const t = await setup();
    const before = t.runtime.activity().length;
    t.provider.generate = () => ({
      ...base,
      title: "GENERATED-TITLE",
      requests: ["email.read", "external_ai.send"],
      widgets: [{ ...emailList, title: "GENERATED-WIDGET" }],
      actions: [{ ...summarize, id: "generated-id", label: "GENERATED-LABEL" }],
    });
    await t.runtime.modifyApp(t.appId, "SECRET-REQUEST-TEXT");
    const entries = t.runtime.activity().slice(before);
    expect(entries).toMatchObject([
      { operation: "app.generate", appId: t.appId, version: 1, decision: "allowed" },
      { kind: "version_change", fromVersion: 1, version: 2, reason: "version_change_started" },
      { kind: "authority_removal", version: 2, capability: "calendar.read", reason: "capability_no_longer_requested" },
      { kind: "version_change", fromVersion: 1, version: 2, reason: "version_stored" },
    ]);
    const ids = entries.flatMap((entry) => ("changeId" in entry ? [entry.changeId] : []));
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
    expect(JSON.stringify(t.runtime.activity())).not.toMatch(/SECRET-REQUEST|GENERATED/i);
  });

  it.each([
    ["an intentional refusal", new GenerationRefused("REFUSAL-TEXT"), "generation_refused"],
    ["a failure", new Error("PROVIDER-TEXT"), "provider_failed"],
  ])("changes nothing after %s by the provider", async (_name, error, reason) => {
    const t = await setup();
    const before = t.authority();
    t.provider.generate = () => {
      throw error;
    };
    await expect(t.runtime.modifyApp(t.appId, "x")).rejects.toThrow();
    expect(t.runtime.activity().at(-1)).toMatchObject({ operation: "app.modify", version: 1, decision: "denied", reason });
    expect(JSON.stringify(t.runtime.activity())).not.toMatch(/REFUSAL-TEXT|PROVIDER-TEXT/);
    expect([t.versions(), t.authority()]).toEqual([["v1.json"], before]);
  });

  it("refuses to change an unknown app without calling the generator", async () => {
    const t = await setup();
    const calls = t.provider.inputs.length;
    await expect(t.runtime.modifyApp("ATTACKER-TEXT", "x")).rejects.toThrow("Unknown app");
    expect(t.provider.inputs).toHaveLength(calls);
  });
});

describe("evolution matrix: uses", () => {
  it("E1. keeps the approval of a renamed action", async () => {
    const t = await setup();
    const before = t.authority();
    await t.evolve({ ...base, actions: [{ ...summarize, id: "renamed", label: "Something else" }] });
    expect(t.authority()).toBe(before);
    expect(await t.send("renamed")).toMatchObject({ allowed: true });
    expect(t.provider.payloads).toHaveLength(1);
  });

  it("E2. leaves a new use pending under a policy approved earlier", async () => {
    const t = await setup({ first: noActions, use: false });
    const before = t.authority();
    const app = await t.evolve(base);
    expect(app.uses).toMatchObject([{ capability: "external_ai.send", status: "pending" }]);
    expect(t.authority()).toBe(before);
    expect(await t.send()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(t.provider.payloads).toEqual([]);
  });

  it("E3. does not transfer an approval to another use that reuses its ID and label", async () => {
    const t = await setup({ first: { ...base, requests: [...base.requests, "email.send"] } });
    const reused = { ...summarize, capability: "email.send" };
    const app = await t.evolve({ ...base, requests: [...base.requests, "email.send"], actions: [reused] });
    expect(app.pending).toEqual([]);
    expect(app.uses).toMatchObject([{ capability: "email.send", status: "pending" }]);
    expect(t.authority()).not.toContain("approvedUses");
    await expect(t.send()).rejects.toThrow("Unknown disclosure action");
    // Nor does the reused ID allow the new use, although its capability is granted.
    expect(t.runtime.send(t.appId, { action: "summarize", record: PUBLIC })).toMatchObject({
      allowed: false, code: "use_not_approved",
    });
    expect(t.data()).toEqual(t.initialData);
    expect(t.provider.payloads).toEqual([]);

    // The old use comes back under the same ID and label, and is still not approved.
    expect((await t.evolve(base)).uses).toMatchObject([{ status: "pending" }]);
    expect(await t.send()).toMatchObject({ allowed: false, code: "use_not_approved" });
  });

  it.each([
    ["E5. an unsupported target", { ...base, actions: [{ ...summarize, target: "all" }] }],
    ["E6. an automatic trigger", { ...base, actions: [{ ...summarize, trigger: "automatic" }] }],
    ["E6. a schedule", { ...base, schedule: "daily" }],
    ["a task", { ...base, actions: [{ ...summarize, task: "summarize_emails" }] }],
    ["E17. an action on emails without email.read", { ...withoutEmail, actions: [summarize] }],
    ["E17. an email action without email.read", { ...withEmailAction, requests: ["calendar.read", "external_ai.send", "email.send"], widgets: [calendarList] }],
  ])("%s: rejected, with the version and authority unchanged", async (_name, definition) => {
    const t = await setup();
    const before = t.authority();
    await expect(t.evolve(definition)).rejects.toThrow("failed validation");
    expect(t.runtime.activity().at(-1)).toMatchObject({
      operation: "app.modify", version: 1, decision: "denied", reason: "Generated definition failed validation",
    });
    expect([t.app().version, t.versions(), t.authority()]).toEqual([1, ["v1.json"], before]);
  });

  it("E7, E9. forgets a dropped use but keeps its policy, also when v3 is identical to v1", async () => {
    const t = await setup();
    await t.evolve(noActions);
    expect(t.runtime.activity().at(-2)).toMatchObject({
      kind: "authority_removal",
      capability: "external_ai.send",
      reason: "use_no_longer_declared",
      removedUse: { task: "summarize_emails", target: "needsReply", trigger: "manual" },
    });
    const app = await t.evolve(base);
    expect([app.version, app.pending]).toEqual([3, []]);
    expect(app.uses).toMatchObject([{ status: "pending" }]);
    expect(app.grants.find((g) => g.capability === "external_ai.send")?.allowClasses).toEqual(["public"]);
    expect(await t.send()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(t.provider.payloads).toEqual([]);
  });

  it("E12. treats equivalent actions as one use with one approval", async () => {
    const twice = { ...base, actions: [summarize, { ...summarize, id: "again", label: "Again" }] };
    const t = await setup({ use: false });
    expect((await t.evolve(twice)).uses).toMatchObject([{ actionId: "summarize", status: "pending" }]);
    expect(await t.send("again")).toMatchObject({ code: "use_not_approved" });
    const { grants } = t.runtime.approveUse(t.appId, { version: 2, action: "again" });
    expect(grants.find((g) => g.capability === "external_ai.send")?.approvedUses).toHaveLength(1);
    expect((await t.send()).allowed).toBe(true);
    const before = t.authority();
    await t.evolve(base);
    expect(t.authority()).toBe(before);
    expect((await t.send()).allowed).toBe(true);
  });
});

describe("evolution matrix: capabilities", () => {
  it.each<[string, CapabilityId, unknown]>([
    ["Knowledge", "calendar.read", { ...base, requests: ["email.read", "external_ai.send", "email.send"], widgets: [emailList] }],
    ["Action", "email.send", base],
    ["Disclosure", "external_ai.send", { ...withoutDisclosure, requests: [...withoutDisclosure.requests, "email.send"] }],
  ])("E8, E9. %s: a capability that was dropped is pending again when it returns", async (_name, capability, without) => {
    const first = { ...base, requests: [...base.requests, "email.send"] };
    const t = await setup({ first });
    expect(t.app().pending).toEqual([]);
    await t.evolve(without);
    expect(t.granted()).not.toContain(capability);
    expect(t.granted()).toHaveLength(3);
    const app = await t.evolve(first);
    expect(app.pending).toEqual([capability]);
    const result = capability === "calendar.read" ? t.runtime.readWidget(t.appId, 1) : undefined;
    if (result) expect(result.allowed).toBe(false);
    if (capability === "external_ai.send") {
      expect(await t.send()).toMatchObject({ allowed: false, code: "disclosure_not_granted" });
      // Approving the policy again does not bring the use back.
      expect(t.grant(capability, 3).uses).toMatchObject([{ status: "pending" }]);
      expect(await t.send()).toMatchObject({ allowed: false, code: "use_not_approved" });
      expect(t.provider.payloads).toEqual([]);
    }
  });

  it("E13. keeps reads when only a filter changes, and never changes user data", async () => {
    const t = await setup();
    const before = t.authority();
    const wider = [{ type: "list", title: "All", source: "email.read" }, { ...calendarList, filter: { withinDays: 14 } }];
    await t.evolve({ ...base, widgets: wider });
    expect(t.authority()).toBe(before);
    const all = t.runtime.readWidget(t.appId, 0);
    expect(all.allowed && all.records.length).toBeGreaterThan(4);
    for (const definition of [withoutEmail, withEmailAction, base]) await t.evolve(definition);
    expect(t.data()).toEqual(t.initialData);
  });

  it("E18. dropping email.read removes the uses that depend on it and keeps the policy", async () => {
    const t = await setup();
    await t.evolve(withoutEmail);
    expect(t.granted()).toEqual(["calendar.read", "external_ai.send"]);
    expect(t.authority()).not.toContain("approvedUses");
    const app = await t.evolve(base);
    expect(app.pending).toEqual(["email.read"]);
    expect(app.uses).toMatchObject([{ status: "pending" }]);
    expect(await t.send()).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    // Reading again does not reactivate the use.
    t.grant("email.read", 3);
    expect(await t.send()).toMatchObject({ allowed: false, code: "use_not_approved" });
    expect(t.provider.payloads).toEqual([]);
  });

  it("leaves other apps alone", async () => {
    const t = await setup();
    t.provider.generate = () => base;
    const other = await t.runtime.createApp("x");
    const { grants } = t.runtime.approve(other.appId, "calendar.read", 1);
    await t.evolve(withoutEmail);
    expect(t.runtime.listApps().find((app) => app.appId === other.appId)).toMatchObject({ version: 1, grants });
  });
});

describe("evolution matrix: stale approvals after a change (E10)", () => {
  it.each<[string, (t: Awaited<ReturnType<typeof setup>>) => unknown]>([
    ["knowledge", (t) => t.grant("email.read", 1)],
    ["action", (t) => t.grant("email.send", 1)],
    ["disclosure policy", (t) => t.grant("external_ai.send", 1)],
    ["use", (t) => t.runtime.approveUse(t.appId, { version: 1, action: "summarize" })],
  ])("refuses a %s approval reviewed on v1", async (_name, approve) => {
    const t = await setup({ first: withEmailAction, approve: false });
    t.grant("calendar.read", 1);
    await t.evolve({ ...withEmailAction, title: "Changed" });
    const before = t.authority();
    expect(() => approve(t)).toThrow("changed since you reviewed it");
    expect(t.runtime.activity().at(-1)).toMatchObject({ version: 2, decision: "denied", reason: "stale_version" });
    expect(t.authority()).toBe(before);
  });
});

describe("evolution matrix: overlapping operations", () => {
  it("E22. discards a result generated from a version that is no longer current", async () => {
    const t = await setup();
    const answers = t.onDemand();
    const first = t.runtime.modifyApp(t.appId, "first");
    const second = t.runtime.modifyApp(t.appId, "second");
    answers[0]!(noActions);
    expect((await first).version).toBe(2);
    const before = t.authority();
    answers[1]!(base); // Declares the use that v2 dropped.
    await expect(second).rejects.toThrow("discarded");
    expect(t.runtime.activity().at(-1)).toMatchObject({
      operation: "app.modify", version: 2, decision: "denied", reason: "outdated_result",
    });
    expect([t.versions(), t.authority()]).toEqual([["v1.json", "v2.json"], before]);
    expect(t.app().definition.actions).toEqual([]);
  });

  it("E21. applies removal to authority approved while the change was being generated", async () => {
    const t = await setup({ approve: false });
    const answers = t.onDemand();
    const change = t.runtime.modifyApp(t.appId, "x");
    // v1 is still current, so these approvals are valid and take effect.
    t.grant("calendar.read", 1);
    t.grant("email.read", 1);
    t.grant("external_ai.send", 1);
    t.runtime.approveUse(t.appId, { version: 1, action: "summarize" });
    expect((await t.send()).allowed).toBe(true);
    answers[0]!(withoutEmail);
    await change;
    expect(t.granted()).toEqual(["calendar.read", "external_ai.send"]);
    expect(t.authority()).not.toContain("approvedUses");
    expect(() => t.grant("email.read", 1)).toThrow("changed since you reviewed it");
    expect(t.granted()).not.toContain("email.read");
  });

  it("E21. a disclosure in progress does not affect a change, and the next one is checked again", async () => {
    const t = await setup();
    const answers = t.onDemand();
    const change = t.runtime.modifyApp(t.appId, "x");
    const inProgress = t.send(); // Authorized under v1.
    answers[0]!({ ...base, actions: [{ ...summarize, id: "renamed" }], requests: base.requests });
    await change;
    expect((await inProgress).allowed).toBe(true);
    await expect(t.send()).rejects.toThrow("Unknown disclosure action");
    await t.evolve(withoutDisclosure);
    await t.evolve(base);
    expect((await t.send()).allowed).toBe(false);
    expect(t.provider.payloads).toHaveLength(1);
  });
});

describe("evolution matrix: failed and interrupted changes (E20)", () => {
  it("changes nothing when the start cannot be logged", async () => {
    const t = await setup();
    const before = t.authority();
    vi.spyOn(ActivityLog.prototype, "versionChange").mockImplementation(() => {
      throw new Error("injected");
    });
    await expect(t.evolve(noActions)).rejects.toThrow();
    expect([t.versions(), t.authority()]).toEqual([["v1.json"], before]);
  });

  it("changes nothing when a removal cannot be logged", async () => {
    const t = await setup();
    const before = t.authority();
    vi.spyOn(ActivityLog.prototype, "authorityRemoval").mockImplementation(() => {
      throw new Error("injected");
    });
    await expect(t.evolve(noActions)).rejects.toThrow("are unchanged");
    expect(t.reasons(2)).toEqual(["version_change_started", "version_not_stored_authority_unchanged"]);
    expect([t.versions(), t.authority()]).toEqual([["v1.json"], before]);
  });

  it("does not publish a version whose removal could not be stored", async () => {
    const t = await setup();
    const before = t.authority();
    t.failPermissions();
    await expect(t.evolve(noActions)).rejects.toThrow("are unchanged");
    expect(t.reasons(1)).toEqual(["version_not_stored_authority_unchanged"]);
    expect([t.app().version, t.versions(), t.authority()]).toEqual([1, ["v1.json"], before]);
  });

  it("removes authority before the new version becomes current", async () => {
    const t = await setup();
    const save = AppStore.prototype.saveNextVersion;
    let atPublication = "";
    vi.spyOn(AppStore.prototype, "saveNextVersion").mockImplementation(function (this: AppStore, ...args) {
      atPublication = t.authority();
      return save.apply(this, args);
    });
    await t.evolve(withoutEmail);
    expect(atPublication).not.toMatch(/email\.read|approvedUses/);
    expect(atPublication).toContain("calendar.read");
  });

  it("keeps the old version with less authority when publication fails, reports it and restores nothing", async () => {
    const t = await setup();
    t.failPublication(2);
    await expect(t.evolve(withoutEmail)).rejects.toThrow("not restored automatically");
    expect(t.reasons(1)).toEqual(["version_not_stored_authority_reduced"]);
    expect([t.app().version, t.versions()]).toEqual([1, ["v1.json"]]);
    expect(t.app().pending).toEqual(["email.read"]);
    expect(await t.send()).toMatchObject({ allowed: false });

    const restarted = t.restart();
    expect(restarted.unresolvedChanges()).toEqual([]); // The outcome is known.
    expect(restarted.listApps()[0]?.pending).toEqual(["email.read"]);
    expect(t.provider.payloads).toEqual([]);
  });

  it("reports unchanged authority when publication fails with nothing to remove", async () => {
    const t = await setup();
    const before = t.authority();
    t.failPublication(2);
    await expect(t.evolve(withEmailAction)).rejects.toThrow("are unchanged");
    expect(t.reasons(1)).toEqual(["version_not_stored_authority_unchanged"]);
    expect([t.versions(), t.authority()]).toEqual([["v1.json"], before]);
  });

  /** Simulates a stop at `point`: the operation ends there and no outcome entry is written. */
  function interrupt(point: "before removal" | "before publication" | "after publication") {
    const stop = () => {
      throw new Error("injected");
    };
    if (point === "before removal") vi.spyOn(ActivityLog.prototype, "authorityRemoval").mockImplementation(stop);
    if (point === "before publication") vi.spyOn(AppStore.prototype, "saveNextVersion").mockImplementation(stop);
    const write = ActivityLog.prototype.versionChange;
    vi.spyOn(ActivityLog.prototype, "versionChange").mockImplementation(function (this: ActivityLog, reason, change) {
      if (reason !== "version_change_started") stop();
      write.call(this, reason, change);
    });
  }

  it.each([
    ["before removal", 1, ["email.read", "calendar.read", "external_ai.send"]],
    ["before publication", 1, ["calendar.read", "external_ai.send"]],
    ["after publication", 2, ["calendar.read", "external_ai.send"]],
  ] as const)("interrupted %s: found unknown after a restart, which changes no file", async (point, version, granted) => {
    const t = await setup();
    interrupt(point);
    await expect(t.evolve(withoutEmail)).rejects.toThrow();
    vi.restoreAllMocks();

    const files = () => [t.authority(), readFileSync(join(t.stateDir, "activity.json"), "utf8"), ...t.versions(), ...t.data()];
    const before = files();
    const restarted = t.restart();
    expect(restarted.unresolvedChanges()).toEqual([
      { changeId: expect.any(String), appId: t.appId, fromVersion: 1, version: 2, startedAt: expect.any(String) },
    ]);
    expect(restarted.listApps()[0]?.version).toBe(version);
    expect(t.granted()).toEqual(granted); // Never more than before, and nothing is restored.
    expect(files()).toEqual(before);
  });

  it("ignores a version that was only partly written", async () => {
    const t = await setup();
    writeFileSync(join(t.stateDir, "apps", t.appId, "v2.json.tmp"), '{"title": "half');
    expect(t.restart().listApps()[0]?.version).toBe(1);
    expect((await t.evolve(noActions)).version).toBe(2);
  });

  it("matches outcomes to starts by ID, so a later change does not resolve an earlier one", async () => {
    const t = await setup();
    interrupt("before publication");
    await expect(t.evolve(noActions)).rejects.toThrow();
    vi.restoreAllMocks();
    const unresolved = t.runtime.unresolvedChanges();
    expect(unresolved).toHaveLength(1);
    expect((await t.evolve(noActions)).version).toBe(2);
    expect(t.runtime.unresolvedChanges()).toEqual(unresolved);
  });

  it("never replaces a stored version", async () => {
    const t = await setup();
    await t.evolve(noActions);
    const store = new AppStore(t.stateDir);
    const v1 = { ...store.get(t.appId)!, version: 1 };
    expect(() => store.saveNextVersion(v1, v1.definition)).toThrow("already exists");
  });

  it("still denies a confidential record after any of this", async () => {
    const t = await setup();
    await t.evolve({ ...base, title: "Changed" });
    expect(await t.send("summarize", CONFIDENTIAL)).toMatchObject({ allowed: false, code: "class_not_allowed" });
  });
});
