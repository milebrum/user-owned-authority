import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AppDefinition } from "../runtime/apps/schema.ts";
import { DEMO_REQUEST } from "../runtime/intelligence/stub.ts";
import { checkCapability, pendingCapabilities, type Grant } from "../runtime/policy/engine.ts";
import { PermissionStore } from "../runtime/policy/store.ts";
import { createTestRuntime, validDefinition } from "./helpers.ts";

const grant = (capability: Grant["capability"]): Grant => ({ capability, grantedAt: "2026-12-14T09:00:00Z" });

describe("step 2: authorize", () => {
  it("has no grants until the user approves", async () => {
    const { runtime, stateDir } = createTestRuntime();
    const app = await runtime.createApp(DEMO_REQUEST);
    expect(app.grants).toEqual([]);
    expect(app.pending).toEqual(["email.read", "calendar.read", "external_ai.send"]);
    expect(existsSync(join(stateDir, "permissions.json"))).toBe(false);

    runtime.approve(app.appId, "email.read", 1);
    const after = runtime.approve(app.appId, "calendar.read", 1);
    expect(after.pending).toEqual(["external_ai.send"]);
    const stored = JSON.parse(readFileSync(join(stateDir, "permissions.json"), "utf8"));
    expect(Object.keys(stored)).toEqual([app.appId]);
    expect(stored[app.appId]).toMatchObject([{ capability: "email.read" }, { capability: "calendar.read" }]);
  });

  it("grants only to the approved app", async () => {
    const { runtime } = createTestRuntime();
    const first = await runtime.createApp(DEMO_REQUEST);
    const second = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(first.appId, "email.read", 1);
    expect(runtime.listApps().find((app) => app.appId === second.appId)?.grants).toEqual([]);
  });

  it("refuses to approve a capability the app does not request", async () => {
    const { runtime, stateDir } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    expect(() => runtime.approve(appId, "email.send", 1)).toThrow("does not request");
    expect(existsSync(join(stateDir, "permissions.json"))).toBe(false);
    expect(runtime.activity().at(-1)).toMatchObject({ capability: "email.send", decision: "denied" });
  });

  it("never grants disclosure through the ordinary approval path", async () => {
    const { runtime, stateDir } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    expect(() => runtime.approve(appId, "external_ai.send", 1)).toThrow("needs its own approval");
    expect(existsSync(join(stateDir, "permissions.json"))).toBe(false);
    expect(runtime.listApps()[0]?.pending).toContain("external_ai.send");
    expect(runtime.activity().at(-1)).toMatchObject({
      operation: "capability.approve",
      capability: "external_ai.send",
      decision: "denied",
    });
  });

  it.each(["app_00000000-0000-0000-0000-000000000000", "../data", "__proto__"])(
    "refuses unknown app ID %s",
    (appId) => {
      const { runtime } = createTestRuntime();
      expect(() => runtime.approve(appId, "email.read", 1)).toThrow("Unknown app");
      const [entry, ...others] = runtime.activity();
      expect(others).toEqual([]);
      expect(entry).toMatchObject({ kind: "runtime_refusal", reason: "unknown_app", appId: null });
    },
  );

  it("does not log an approval that cannot be stored", async () => {
    const { runtime, stateDir } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    writeFileSync(join(stateDir, "permissions.json"), "corrupt");
    expect(() => runtime.approve(appId, "email.read", 1)).toThrow("cannot be read");
    expect(runtime.activity().at(-1)).toMatchObject({ kind: "runtime_refusal", reason: "state_unreadable", appId });
    expect(JSON.stringify(runtime.activity())).not.toContain("capability.approve");
  });

  it("logs approval", async () => {
    const { runtime } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(appId, "email.read", 1);
    expect(runtime.activity().at(-1)).toMatchObject({
      kind: "operation",
      operation: "capability.approve",
      appId,
      version: 1,
      capability: "email.read",
      decision: "allowed",
    });
  });

  it("does not grant when the approval cannot be logged", async () => {
    const { runtime, stateDir } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    writeFileSync(join(stateDir, "activity.json"), "corrupt");
    expect(() => runtime.approve(appId, "email.read", 1)).toThrow();
    expect(existsSync(join(stateDir, "permissions.json"))).toBe(false);
  });

  it.each(["approve", "capability.approve", "revoke", "app.delete"])(
    "rejects an app action naming the trusted operation %s",
    (capability) => {
      const base = validDefinition();
      const definition = { ...base, actions: [{ ...base.actions[0], capability }] };
      expect(AppDefinition.safeParse(definition).success).toBe(false);
    },
  );
});

describe("policy engine", () => {
  it("denies by default", () => {
    expect(checkCapability("email.read", ["email.read"], [])).toMatchObject({ allowed: false });
  });

  it("allows a requested and granted capability", () => {
    expect(checkCapability("email.read", ["email.read"], [grant("email.read")]).allowed).toBe(true);
  });

  it("ignores a grant the current version does not request", () => {
    expect(checkCapability("email.read", [], [grant("email.read")]).allowed).toBe(false);
  });

  it("does not let one grant cover another capability", () => {
    expect(checkCapability("email.read", ["email.read"], [grant("calendar.read")]).allowed).toBe(false);
  });

  it("denies an ungranted action without suggesting an alternative, which needs a valid request (R5)", () => {
    const decision = checkCapability("email.send", ["email.send"], []);
    expect(decision).toMatchObject({ allowed: false, capability: "email.send" });
    expect(decision).not.toHaveProperty("alternative"); // See step-6-enforce.test.ts for when one is given.
  });

  it("never allows an action on its grant alone (R1)", () => {
    expect(checkCapability("email.send", ["email.send"], [grant("email.send")]).allowed).toBe(false);
  });

  it("never allows disclosure through the general check, which sees no records", () => {
    const decision = checkCapability("external_ai.send", ["external_ai.send"], [grant("external_ai.send")]);
    expect(decision.allowed).toBe(false);
  });
});

describe("removed capabilities (R3)", () => {
  it("lose their stored grant, and need fresh approval when reintroduced", () => {
    const { stateDir } = createTestRuntime();
    const store = new PermissionStore(stateDir);
    const requestedAtFirst = ["email.read", "calendar.read"] as const;
    store.grant("app_a", "email.read");
    store.grant("app_a", "calendar.read");
    store.grant("app_b", "email.read");

    store.removeObsolete("app_a", { requests: ["calendar.read"], actions: [] });
    expect(store.grantsFor("app_a").map((g) => g.capability)).toEqual(["calendar.read"]);
    expect(store.grantsFor("app_b").map((g) => g.capability)).toEqual(["email.read"]);

    store.removeObsolete("app_a", { requests: [...requestedAtFirst], actions: [] });
    const grants = store.grantsFor("app_a");
    expect(pendingCapabilities(requestedAtFirst, grants)).toEqual(["email.read"]);
    expect(checkCapability("email.read", requestedAtFirst, grants).allowed).toBe(false);
  });
});
