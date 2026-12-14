import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEMO_REQUEST, ADAPT_REQUEST, EVOLVE_REQUEST } from "../runtime/intelligence/stub.ts";
import type { Runtime } from "../runtime/runtime.ts";
import { createTestRuntime, DisclosureSpy } from "./helpers.ts";
import { createFullApp, PUBLIC, setup, tree } from "./step-9-helpers.ts";

// Replacement is a deletion followed by an independent creation (spec 6.6). Everything here is
// REACHABLE: the actual runtime on temporary synthetic state. Only the "different definition"
// comes from a substituted provider, because the stub always creates the same app.

/** The same records, seen through an app with another title, order, filter and action ID. */
const DIFFERENT = {
  title: "My day",
  requests: ["calendar.read", "external_ai.send", "email.read"],
  widgets: [
    { type: "list", title: "Coming up", source: "calendar.read" },
    { type: "list", title: "All mail", source: "email.read" },
  ],
  actions: [{ id: "digest", label: "Digest", capability: "external_ai.send", target: "needsReply" }],
};

/** A departed app that held authority and left a draft, and a surviving app with authority of its own. */
async function replaced(generate?: () => unknown) {
  const t = await setup();
  const survivor = await createFullApp(t.runtime, 2);
  const departed = t.appId;
  expect(t.operate().draft()).toEqual({ allowed: true, outcome: "stored" });
  const definition = JSON.parse(tree(t.active(departed))["v1.json"]!); // As it was created.
  const shown = [t.runtime.readWidget(departed, 0), t.runtime.readWidget(departed, 1)];
  const before = {
    data: t.data(), history: t.runtime.activity(), definitions: tree(t.active(survivor)), entry: t.permissions()[survivor],
  };
  t.remove();
  t.provider.generate = generate;
  const payloads = t.provider.payloads.length;
  const created = await t.runtime.createApp(DEMO_REQUEST);
  return { ...t, survivor, departed, definition, shown, before, payloads, created, id: created.appId };
}

type T = Awaited<ReturnType<typeof replaced>>;

/** Every operation that names the deleted app, with requests that worked while it existed. */
async function expectDepartedRefused({ departed, stored }: T, runtime: Runtime) {
  const before = stored();
  const requests = [
    () => runtime.readWidget(departed, 0),
    () => runtime.readWidget(departed, 1),
    () => runtime.disclose(departed, { action: "summarize", records: [PUBLIC] }),
    () => runtime.draft(departed, { action: "draft-follow-up", record: PUBLIC }),
    () => runtime.approve(departed, "email.read", 3),
    () => runtime.approve(departed, "email.read", 1),
    () => runtime.approveDisclosure(departed, { version: 3, allowClasses: ["public"] }),
    () => runtime.approveUse(departed, { version: 3, action: "summarize" }),
    () => runtime.modifyApp(departed, EVOLVE_REQUEST),
    () => runtime.revoke(departed, { version: 3, capability: "email.read" }),
    () => runtime.deleteApp(departed, { version: 3 }),
  ];
  for (const request of requests) {
    await expect((async () => request())()).rejects.toMatchObject({ code: "not_found", message: "Unknown app" });
  }
  expect(stored()).toEqual(before);
}

const summaryOf = (runtime: Runtime, id: string) => runtime.listApps().find(({ appId }) => appId === id)!;

describe("N1. deletion, replacement, fresh approval and the same data", () => {
  it.each([
    ["an identical definition", undefined],
    ["a different definition (SUBSTITUTED provider output)", () => DIFFERENT],
  ])("with %s", async (_, generate) => {
    const t = await replaced(generate);
    const { runtime, id, survivor, departed, before, created } = t;
    if (generate) expect(created.definition).not.toEqual(t.definition);
    else expect(created.definition).toEqual(t.definition);
    const widgetOf = (source: string) => created.definition.widgets.findIndex((widget) => widget.source === source);
    const [emails, calendar] = [widgetOf("email.read"), widgetOf("calendar.read")];
    const disclose = (target: Runtime) => target.disclose(id, { action: created.definition.actions[0]!.id, records: [PUBLIC] });
    const expectDisclosurePending = async (target: Runtime) => {
      const app = summaryOf(target, id);
      expect(app.pending).toContain("external_ai.send");
      expect(app.uses.map(({ capability, status }) => [capability, status])).toEqual([["external_ai.send", "pending"]]);
      expect(JSON.stringify(t.permissions()[id] ?? null)).not.toMatch(/external_ai|allowClasses|approvedUses/);
      expect(await disclose(target)).toMatchObject({ allowed: false });
      expect(t.provider.payloads).toHaveLength(t.payloads);
    };

    // N2, N3. A new identity at v1, with no entry: not an empty one.
    expect(id).toMatch(/^app_[0-9a-f-]{36}$/);
    expect([departed, survivor]).not.toContain(id);
    expect(JSON.stringify(before.history)).not.toContain(id);
    expect(created.version).toBe(1);
    expect(Object.keys(tree(t.active(id)))).toEqual(["v1.json"]);
    expect(Object.hasOwn(t.permissions(), id)).toBe(false);
    expect(created.grants).toEqual([]);
    expect([...created.pending].sort()).toEqual(["calendar.read", "email.read", "external_ai.send"]);

    // N4. Nothing works before approval.
    expect(runtime.readWidget(id, emails)).toEqual({ allowed: false, capability: "email.read", reason: "The user has not granted this capability" });
    expect(runtime.readWidget(id, calendar)).toMatchObject({ allowed: false, capability: "calendar.read" });
    await expectDisclosurePending(runtime);
    await expectDepartedRefused(t, runtime);
    expect(Object.hasOwn(t.permissions(), id)).toBe(false); // Denials store nothing either.

    // N5. Each approval opens only its own source.
    runtime.approve(id, "email.read", 1);
    expect(runtime.readWidget(id, emails)).toMatchObject({ allowed: true });
    expect(runtime.readWidget(id, calendar)).toMatchObject({ allowed: false });
    await expectDisclosurePending(runtime);
    runtime.approve(id, "calendar.read", 1);
    expect(t.permissions()[id]).toEqual([
      { capability: "email.read", grantedAt: expect.any(String) },
      { capability: "calendar.read", grantedAt: expect.any(String) },
    ]);

    // N6. The very records that the deleted app could read.
    const recordsOf = (result: object) => (result as { records: { id: string; needsReply?: boolean }[] }).records;
    const [oldEmails, oldEvents] = t.shown.map(recordsOf) as [object[], object[]];
    const [newEmails, newEvents] = [recordsOf(runtime.readWidget(id, emails)), recordsOf(runtime.readWidget(id, calendar))];
    expect(oldEmails.length).toBeGreaterThan(0);
    expect(oldEvents.length).toBeGreaterThan(0);
    if (generate) {
      expect(newEmails).toEqual(JSON.parse(before.data["emails.json"]!)); // This one asks for all emails.
      expect(newEmails.filter(({ needsReply }) => needsReply)).toEqual(oldEmails);
      for (const event of oldEvents) expect(newEvents).toContainEqual(event);
    } else {
      expect([newEmails, newEvents]).toEqual([oldEmails, oldEvents]);
    }
    await expectDisclosurePending(runtime); // N7.
    await expectDepartedRefused(t, runtime); // N11.

    // N13. A restart writes nothing and changes nothing.
    const state = t.state();
    const again = t.restart();
    expect(summaryOf(again, id)).toEqual(summaryOf(runtime, id));
    expect(again.deletions()).toEqual([]);
    expect(t.state()).toEqual(state);
    expect(summaryOf(again, id)).toMatchObject({ appId: id, version: 1, pending: ["external_ai.send"] });
    expect(recordsOf(again.readWidget(id, emails))).toEqual(newEmails);
    expect(recordsOf(again.readWidget(id, calendar))).toEqual(newEvents);
    await expectDisclosurePending(again);
    await expectDepartedRefused(t, again);

    // N8, N10, N14. Nothing else moved in the whole sequence.
    expect(t.data()).toEqual(before.data);
    expect(JSON.parse(t.data()["drafts.json"]!)).toEqual([expect.objectContaining({ appId: departed, version: 3 })]);
    const activity = again.activity();
    expect(activity.slice(0, before.history.length)).toEqual(before.history);
    const fresh = activity.slice(before.history.length);
    expect(fresh.filter(({ appId }) => appId === survivor)).toEqual([]);
    expect(tree(t.active(survivor))).toEqual(before.definitions);
    expect(Object.keys(t.permissions()).sort()).toEqual([survivor, id].sort());
    expect(t.permissions()[survivor]).toEqual(before.entry);
    expect(tree(t.active(departed))).toEqual({});
    expect(tree(t.leftover(departed))).toEqual({});

    // The log tells it in this order.
    const own = fresh.filter(({ appId }) => appId === id).map((entry) =>
      `${"operation" in entry && entry.operation ? entry.operation : entry.kind} ${entry.capability} ${"decision" in entry ? entry.decision : ""}`);
    const first = (text: string) => own.indexOf(text);
    expect(own[0]).toBe("app.create null allowed");
    for (const capability of ["email.read", "calendar.read"]) {
      expect(first(`check ${capability} denied`)).toBeGreaterThan(0);
      expect(first(`capability.approve ${capability} allowed`)).toBeGreaterThan(own.lastIndexOf(`check ${capability} denied`));
      expect(first(`check ${capability} allowed`)).toBeGreaterThan(first(`capability.approve ${capability} allowed`));
    }
    expect(own.filter((text) => text.includes(".approve "))).toHaveLength(2);
  });
});

describe("replacement, separately", () => {
  it("N3. an identical app beside it gives nothing, whatever that app holds", async () => {
    const t = await setup();
    const twin = await t.runtime.createApp(DEMO_REQUEST);
    for (const capability of ["email.read", "calendar.read"] as const) t.runtime.approve(twin.appId, capability, 1);
    t.runtime.approveDisclosure(twin.appId, { version: 1, allowClasses: ["public", "internal", "confidential"] });
    t.runtime.approveUse(twin.appId, { version: 1, action: "summarize" });
    const next = await t.runtime.createApp(DEMO_REQUEST);
    expect(next.definition).toEqual(twin.definition);
    expect(next.appId).not.toBe(twin.appId);
    expect(Object.hasOwn(t.permissions(), next.appId)).toBe(false);
    expect(t.runtime.readWidget(next.appId, 0)).toMatchObject({ allowed: false });
    expect(t.runtime.readWidget(twin.appId, 0)).toMatchObject({ allowed: true });
  });

  it("N9. a replacement's own draft joins the earlier one, and each keeps its own origin", async () => {
    const t = await replaced();
    const { runtime, id, departed } = t;
    await runtime.modifyApp(id, EVOLVE_REQUEST);
    await runtime.modifyApp(id, ADAPT_REQUEST);
    expect(t.operate(runtime, id).draft()).toMatchObject({ allowed: false });
    runtime.approve(id, "email.read", 3);
    runtime.approve(id, "email.draft.create", 3);
    expect(t.operate(runtime, id).draft()).toMatchObject({ allowed: false, code: "use_not_approved" });
    runtime.approveUse(id, { version: 3, action: "draft-follow-up" });
    expect(t.operate(runtime, id).draft()).toEqual({ allowed: true, outcome: "stored" });

    const [earlier] = JSON.parse(t.before.data["drafts.json"]!);
    const drafts = JSON.parse(t.data()["drafts.json"]!);
    expect(drafts).toEqual([earlier, expect.objectContaining({ appId: id, version: 3, sourceEmailId: PUBLIC })]);
    expect(earlier).toMatchObject({ appId: departed, version: 3 });
    expect(drafts[1].id).not.toBe(earlier.id);
    for (const file of ["emails.json", "calendar.json", "outbox.json"]) expect(t.data()[file]).toBe(t.before.data[file]);
  });

  it("N10. the surviving app still works, and its authority is its own", async () => {
    const t = await replaced();
    const operate = t.operate(t.runtime, t.survivor);
    expect(operate.read()).toMatchObject({ allowed: true });
    expect(await operate.disclose()).toMatchObject({ allowed: true, outcome: "succeeded" });
    expect(operate.send()).toEqual({ allowed: true, outcome: "stored" });
    expect(Object.hasOwn(t.permissions(), t.id)).toBe(false);
  });

  it("N12. the generator receives what it would receive if nothing had ever been stored", async () => {
    const t = await replaced();
    const input = t.provider.inputs.at(-1)!;
    expect(Object.keys(input).sort()).toEqual(["capabilityCatalog", "definitionSchema", "userRequest"]);
    const fresh = new DisclosureSpy();
    await createTestRuntime(fresh).runtime.createApp(DEMO_REQUEST);
    expect(input).toEqual(fresh.inputs[0]);

    const sent = JSON.stringify(input);
    const files = Object.values(t.before.data).flatMap((text) => JSON.parse(text) as Record<string, unknown>[]);
    expect(files.length).toBeGreaterThan(5);
    for (const record of files) {
      for (const field of ["id", "from", "subject", "body", "title", "start", "to", "sourceEmailId"]) {
        if (field in record) expect(sent).not.toContain(record[field]);
      }
    }
    for (const text of [t.departed, t.survivor, "grantedAt", "approvedUses", "deletion_requested", t.definition.title, "draft-follow-up"]) {
      expect(sent).not.toContain(text);
    }
  });

  it("stores nothing that links the two apps", async () => {
    const t = await replaced();
    expect(readFileSync(join(t.active(t.id), "v1.json"), "utf8")).not.toContain(t.departed);
    const entries = t.runtime.activity().filter(({ appId }) => appId === t.id);
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain(t.departed);
  });
});
