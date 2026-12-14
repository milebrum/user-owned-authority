import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createTestRuntime, DisclosureSpy, validDefinition } from "./helpers.ts";

// SUBSTITUTED evidence (spec section 8). Every capability now has a task, so no definition can
// declare an undefined use. Here, and only here, the lookup says that drafting has none. The rest
// is the actual runtime. It shows that the safeguard holds, not that the case can occur today.
vi.mock("../runtime/policy/uses.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../runtime/policy/uses.ts")>();
  const taskOf: typeof original.taskOf = (capability) =>
    capability === "email.draft.create" ? undefined : original.taskOf(capability);
  const useOf: typeof original.useOf = (action) => ({ ...original.useOf(action), task: taskOf(action.capability) });
  return { ...original, taskOf, useOf };
});

const FILES = ["emails.json", "calendar.json", "drafts.json", "outbox.json"];

/** v2 adds an action of the capability without a task. Everything that can be granted is. */
async function setup() {
  const provider = new DisclosureSpy();
  const base = validDefinition();
  provider.generate = () => base;
  const context = createTestRuntime(provider);
  const { runtime, dataDir, stateDir } = context;
  const { appId } = await runtime.createApp("x");
  runtime.approve(appId, "email.read", 1);
  provider.generate = () => ({
    ...base,
    requests: [...base.requests, "email.draft.create"],
    actions: [...base.actions, { id: "draft", label: "Draft", capability: "email.draft.create", target: "needsReply" }],
  });
  const app = await runtime.modifyApp(appId, "x");
  expect(app.pending).toContain("email.draft.create");
  runtime.approve(appId, "email.draft.create", 2);
  return {
    ...context,
    provider,
    appId,
    data: () => FILES.map((name) => readFileSync(join(dataDir, name), "utf8")),
    permissions: () => readFileSync(join(stateDir, "permissions.json"), "utf8"),
    draftUse: () => runtime.listApps()[0]?.uses.find(({ capability }) => capability === "email.draft.create"),
  };
}

it("E25 (substituted). an undefined use stays pending, and cannot be approved with its capability granted", async () => {
  const t = await setup();
  expect(t.draftUse()).toMatchObject({ status: "undefined", description: expect.stringContaining("cannot be approved") });
  const before = t.permissions();
  expect(before).toContain("email.draft.create");
  expect(() => t.runtime.approveUse(t.appId, { version: 2, action: "draft" })).toThrow("not defined yet");
  expect(t.runtime.activity().at(-1)).toMatchObject({
    operation: "use.approve", capability: "email.draft.create", decision: "denied", reason: "use_not_defined",
  });
  expect(t.permissions()).toBe(before);
  expect(t.draftUse()?.status).toBe("undefined");
});

it("E25 (substituted). an undefined use cannot be exercised, as itself, as a send or as a disclosure", async () => {
  const t = await setup();
  const before = t.data();
  const request = { action: "draft", record: "email-03" };
  expect(t.runtime.draft(t.appId, request)).toMatchObject({ allowed: false, code: "use_not_approved" });
  expect(() => t.runtime.send(t.appId, request)).toThrow("Unknown send action");
  await expect(t.runtime.disclose(t.appId, { action: "draft", records: ["email-03"] })).rejects.toThrow("Unknown disclosure action");
  expect(t.data()).toEqual(before);
  expect(t.provider.payloads).toEqual([]);
});

it("E25 (substituted). a defined use in the same app is not affected", async () => {
  const t = await setup();
  t.runtime.approveDisclosure(t.appId, { version: 2, allowClasses: ["public"] });
  t.runtime.approveUse(t.appId, { version: 2, action: "summarize" });
  expect(await t.runtime.disclose(t.appId, { action: "summarize", records: ["email-03"] })).toMatchObject({ allowed: true });
});
