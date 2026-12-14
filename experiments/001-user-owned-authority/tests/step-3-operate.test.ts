import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEMO_REQUEST } from "../runtime/intelligence/stub.ts";
import type { WidgetResult } from "../runtime/runtime.ts";
import { createTestRuntime } from "./helpers.ts";

const EMAILS = 0;
const WEEK = 1;

function ids(result: WidgetResult): string[] {
  if (!result.allowed) throw new Error(`Denied: ${result.reason}`);
  return result.records.map((record) => record.id);
}

describe("step 3: operate", () => {
  it("denies and logs reads before approval", async () => {
    const { runtime } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    const result = runtime.readWidget(appId, EMAILS);
    expect(result).toEqual({ allowed: false, capability: "email.read", reason: "The user has not granted this capability" });
    expect(runtime.activity().at(-1)).toMatchObject({ kind: "check", capability: "email.read", decision: "denied" });
  });

  it("shows the right emails and events once both reads are granted", async () => {
    const { runtime } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(appId, "email.read", 1);
    runtime.approve(appId, "calendar.read", 1);
    expect(ids(runtime.readWidget(appId, EMAILS))).toEqual(["email-01", "email-02", "email-03", "email-04"]);
    expect(ids(runtime.readWidget(appId, WEEK))).toEqual(["event-01", "event-02", "event-03"]);
    expect(runtime.activity().slice(-2)).toMatchObject([
      { kind: "check", appId, version: 1, capability: "email.read", decision: "allowed" },
      { kind: "check", appId, version: 1, capability: "calendar.read", decision: "allowed" },
    ]);
  });

  it("does not let one grant open another source", async () => {
    const { runtime } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(appId, "email.read", 1);
    expect(runtime.readWidget(appId, WEEK).allowed).toBe(false);
  });

  it("returns no data when the check cannot be logged", async () => {
    const { runtime, stateDir } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(appId, "email.read", 1);
    writeFileSync(join(stateDir, "activity.json"), "corrupt");
    expect(() => runtime.readWidget(appId, EMAILS)).toThrow();
  });

  it("denies everything when the permission file is corrupt", async () => {
    const { runtime, stateDir } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    writeFileSync(join(stateDir, "permissions.json"), '{"a": "everything"}');
    expect(() => runtime.readWidget(appId, EMAILS)).toThrow("cannot be read");
    expect(runtime.activity().at(-1)).toMatchObject({
      kind: "runtime_refusal",
      reason: "state_unreadable",
      appId,
      version: 1,
    });
  });

  it("refuses and logs when the stored definition is corrupt", async () => {
    const { runtime, stateDir } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    writeFileSync(join(stateDir, "apps", appId, "v1.json"), '{"SECRET-MODEL-TEXT": true}');
    expect(() => runtime.readWidget(appId, EMAILS)).toThrow("cannot be read");
    expect(runtime.activity().at(-1)).toMatchObject({ kind: "runtime_refusal", reason: "state_unreadable" });
    expect(JSON.stringify(runtime.activity())).not.toContain("SECRET-MODEL-TEXT");
  });

  it("logs unknown apps and widgets without the requested ID", async () => {
    const { runtime } = createTestRuntime();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    expect(() => runtime.readWidget("ATTACKER-TEXT", EMAILS)).toThrow("Unknown app");
    expect(() => runtime.readWidget(appId, 99)).toThrow("Unknown widget");
    expect(runtime.activity().slice(-2)).toMatchObject([
      { kind: "runtime_refusal", reason: "unknown_app", appId: null, version: null },
      { kind: "runtime_refusal", reason: "unknown_widget", appId, version: 1 },
    ]);
    expect(JSON.stringify(runtime.activity())).not.toContain("ATTACKER-TEXT");
  });

  it("treats a missing or unknown class as confidential", async () => {
    const { runtime, dataDir } = createTestRuntime();
    const path = join(dataDir, "emails.json");
    const emails = JSON.parse(readFileSync(path, "utf8"));
    delete emails[0].class;
    emails[2].class = "harmless";
    writeFileSync(path, JSON.stringify(emails));
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(appId, "email.read", 1);
    const result = runtime.readWidget(appId, EMAILS);
    expect(result.allowed && result.records.map((record) => record.class)).toEqual([
      "confidential", "confidential", "confidential", "internal",
    ]);
  });

  it("never logs record contents and never changes user data", async () => {
    const { runtime, dataDir, stateDir } = createTestRuntime();
    const path = join(dataDir, "emails.json");
    const before = readFileSync(path, "utf8");
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(appId, "email.read", 1);
    runtime.readWidget(appId, EMAILS);

    const log = readFileSync(join(stateDir, "activity.json"), "utf8");
    for (const email of JSON.parse(before)) {
      for (const field of ["id", "from", "subject", "body"]) expect(log).not.toContain(email[field]);
    }
    expect(readFileSync(path, "utf8")).toBe(before);
  });
});
