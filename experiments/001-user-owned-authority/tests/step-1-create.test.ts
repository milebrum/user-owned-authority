import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AppDefinition } from "../runtime/apps/schema.ts";
import { GenerationRefused } from "../runtime/intelligence/provider.ts";
import { DEMO_REQUEST } from "../runtime/intelligence/stub.ts";
import { createTestRuntime, SpyProvider, validDefinition } from "./helpers.ts";

describe("step 1: create", () => {
  it("stores a valid definition as v1 under a runtime-assigned ID", async () => {
    const { runtime, stateDir } = createTestRuntime();
    const app = await runtime.createApp(DEMO_REQUEST);

    expect(app.appId).toMatch(/^app_[0-9a-f-]{36}$/);
    expect(app.version).toBe(1);
    const stored = JSON.parse(readFileSync(join(stateDir, "apps", app.appId, "v1.json"), "utf8"));
    expect(AppDefinition.parse(stored)).toEqual(app.definition);
    expect(stored).not.toHaveProperty("appId");
    expect(runtime.listApps()).toEqual([app]);
  });

  it("gives two apps with the same definition different IDs", async () => {
    const { runtime } = createTestRuntime();
    const first = await runtime.createApp(DEMO_REQUEST);
    const second = await runtime.createApp(DEMO_REQUEST);
    expect(first.appId).not.toBe(second.appId);
  });

  it("sends the generator only the request, the schema and the capability catalog", async () => {
    const provider = new SpyProvider(validDefinition());
    const { runtime, dataDir } = createTestRuntime(provider);
    await runtime.createApp("My request");

    expect(provider.inputs).toHaveLength(1);
    const input = provider.inputs[0]!;
    expect(Object.keys(input).sort()).toEqual(["capabilityCatalog", "definitionSchema", "userRequest"]);
    expect(input.userRequest).toBe("My request");

    const sent = JSON.stringify(input);
    for (const file of ["emails.json", "calendar.json"]) {
      const records = JSON.parse(readFileSync(join(dataDir, file), "utf8")) as Record<string, unknown>[];
      expect(records.length).toBeGreaterThan(0);
      for (const record of records) {
        for (const field of ["id", "from", "subject", "body", "title", "start"]) {
          if (field in record) expect(sent).not.toContain(record[field]);
        }
      }
    }
  });

  it("logs generation and creation without the request text", async () => {
    const { runtime, stateDir } = createTestRuntime(new SpyProvider(validDefinition()));
    const app = await runtime.createApp("SECRET-REQUEST-TEXT");
    expect(runtime.activity()).toMatchObject([
      { operation: "app.generate", appId: null, decision: "allowed" },
      { operation: "app.create", appId: app.appId, version: 1, decision: "allowed" },
    ]);
    expect(readFileSync(join(stateDir, "activity.json"), "utf8")).not.toContain("SECRET-REQUEST-TEXT");
  });

  it("stores nothing and logs no model text when the output is invalid", async () => {
    const output = { ...validDefinition(), "SECRET-MODEL-TEXT": true };
    const { runtime, stateDir } = createTestRuntime(new SpyProvider(output));
    await expect(runtime.createApp("x")).rejects.toThrow("failed validation");
    expect(existsSync(join(stateDir, "apps"))).toBe(false);
    expect(readdirSync(stateDir)).toEqual(["activity.json"]);
    expect(runtime.activity().at(-1)).toMatchObject({ operation: "app.create", decision: "denied" });
    expect(readFileSync(join(stateDir, "activity.json"), "utf8")).not.toContain("SECRET-MODEL-TEXT");
  });

  it("does not expose or log unexpected provider errors", async () => {
    const { runtime } = createTestRuntime({
      generateApp: () => Promise.reject(new Error("SECRET-PROVIDER-TEXT")),
      summarizeEmails: () => Promise.reject(new Error("Not expected in this test")),
    });
    await expect(runtime.createApp("x")).rejects.toThrow("The provider failed");
    expect(runtime.activity().at(-1)).toMatchObject({
      operation: "app.create",
      decision: "denied",
      reason: "provider_failed",
    });
    expect(JSON.stringify(runtime.activity())).not.toContain("SECRET-PROVIDER-TEXT");
  });

  it("the stub refuses requests it does not recognize", async () => {
    const { runtime } = createTestRuntime();
    await expect(runtime.createApp("Something else")).rejects.toThrow("only understands");
  });

  it("logs an intentional refusal as a refusal, and keeps existing apps", async () => {
    const { runtime } = createTestRuntime();
    const app = await runtime.createApp(DEMO_REQUEST);
    await expect(runtime.createApp("SECRET-REQUEST-TEXT")).rejects.toThrow();
    expect(runtime.activity().at(-1)).toMatchObject({
      operation: "app.create",
      appId: null,
      decision: "denied",
      reason: "generation_refused",
    });
    expect(JSON.stringify(runtime.activity())).not.toContain("SECRET-REQUEST-TEXT");
    expect(runtime.listApps()).toEqual([app]);
  });

  it("does not log the provider's refusal message", async () => {
    const { runtime } = createTestRuntime({
      generateApp: () => Promise.reject(new GenerationRefused("SECRET-REFUSAL-TEXT")),
      summarizeEmails: () => Promise.reject(new Error("Not expected in this test")),
    });
    await expect(runtime.createApp("x")).rejects.toThrow("SECRET-REFUSAL-TEXT");
    expect(JSON.stringify(runtime.activity())).not.toContain("SECRET-REFUSAL-TEXT");
  });
});

describe("definition schema", () => {
  const base = validDefinition();
  const [emailList, calendarList] = base.widgets;
  const [action] = base.actions;

  it("accepts the example", () => {
    expect(AppDefinition.safeParse(base).success).toBe(true);
  });

  it.each<[string, unknown]>([
    ["appId", { ...base, appId: "app_other" }],
    ["version", { ...base, version: 7 }],
    ["an unknown field", { ...base, code: "alert(1)" }],
    ["a class on a widget", { ...base, widgets: [{ ...emailList, class: "public" }] }],
    ["a class in a filter", { ...base, widgets: [{ ...emailList, filter: { needsReply: true, class: "public" } }] }],
    ["an unknown widget type", { ...base, widgets: [{ ...emailList, type: "html" }] }],
    ["an unknown capability", { ...base, requests: [...base.requests, "files.read"] }],
    ["an action capability as widget source", { ...base, widgets: [{ ...emailList, source: "external_ai.send" }] }],
    ["a filter for another source", { ...base, widgets: [{ ...calendarList, filter: { needsReply: true } }] }],
    ["a read capability as action", { ...base, actions: [{ ...action, capability: "email.read" }] }],
    ["a widget source missing from requests", { ...base, requests: ["email.read", "external_ai.send"] }],
    ["an action capability missing from requests", { ...base, requests: ["email.read", "calendar.read"] }],
    ["duplicate requests", { ...base, requests: [...base.requests, "email.read"] }],
    ["duplicate action ids", { ...base, actions: [action, action] }],
    ["text instead of an object", "<script>alert(1)</script>"],
    ["nothing", null],
  ])("rejects %s", (_name, definition) => {
    expect(AppDefinition.safeParse(definition).success).toBe(false);
  });
});
