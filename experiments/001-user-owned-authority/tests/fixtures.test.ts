import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { initializeData } from "../runtime/data/initialize.ts";
import { DEMO_REQUEST, StubProvider } from "../runtime/intelligence/stub.ts";
import { Runtime } from "../runtime/runtime.ts";
import { COMMITTED_FIXTURES } from "./helpers.ts";

const FILES = ["calendar.json", "drafts.json", "emails.json", "outbox.json"];

/** A temporary copy of the fixtures, with no working data yet. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), "milena-os-test-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const fixturesDir = join(root, "fixtures");
  cpSync(COMMITTED_FIXTURES, fixturesDir, { recursive: true });
  return { root, fixturesDir, dataDir: join(root, "data"), stateDir: join(root, "state") };
}

/** Relative path and content hash of every file below a folder. */
function snapshot(dir: string): Record<string, string> {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return Object.fromEntries(
    files.map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [path.slice(dir.length), createHash("sha256").update(readFileSync(path)).digest("hex")];
    }),
  );
}

describe("working data initialization", () => {
  it("creates a complete copy of the fixtures on first start", () => {
    const { root, fixturesDir, dataDir } = setup();
    expect(initializeData(fixturesDir, dataDir)).toBe("created");
    expect(readdirSync(dataDir).sort()).toEqual(FILES);
    expect(snapshot(dataDir)).toEqual(snapshot(fixturesDir));
    expect(readdirSync(root).sort()).toEqual(["data", "fixtures"]);
  });

  it("preserves changed data on repeated starts, even when the fixtures change", () => {
    const { fixturesDir, dataDir } = setup();
    initializeData(fixturesDir, dataDir);
    writeFileSync(join(dataDir, "drafts.json"), '[{"id":"draft-01"}]');
    writeFileSync(join(dataDir, "notes.txt"), "added by the user");
    writeFileSync(join(fixturesDir, "emails.json"), "[]");
    const before = snapshot(dataDir);

    expect(initializeData(fixturesDir, dataDir)).toBe("existing");
    expect(initializeData(fixturesDir, dataDir)).toBe("existing");
    expect(snapshot(dataDir)).toEqual(before);
  });

  it("stops without changing anything when existing data is incomplete", () => {
    const { fixturesDir, dataDir } = setup();
    initializeData(fixturesDir, dataDir);
    writeFileSync(join(dataDir, "drafts.json"), '[{"id":"draft-01"}]');
    rmSync(join(dataDir, "emails.json"));
    const before = snapshot(dataDir);

    expect(() => initializeData(fixturesDir, dataDir)).toThrow("lacks emails.json. Nothing was changed");
    expect(snapshot(dataDir)).toEqual(before);
  });

  it("leaves no partial data when copying fails, and succeeds once the cause is fixed", () => {
    const { root, fixturesDir, dataDir } = setup();
    const outbox = readFileSync(join(fixturesDir, "outbox.json"));
    rmSync(join(fixturesDir, "outbox.json")); // The last file copied.

    expect(() => initializeData(fixturesDir, dataDir)).toThrow("outbox.json");
    expect(readdirSync(root)).toEqual(["fixtures"]);

    writeFileSync(join(fixturesDir, "outbox.json"), outbox);
    expect(initializeData(fixturesDir, dataDir)).toBe("created");
  });

  it("ignores and keeps the leftovers of an interrupted start", () => {
    const { root, fixturesDir, dataDir } = setup();
    const leftover = `${dataDir}.incomplete-abc123`;
    mkdirSync(leftover);
    writeFileSync(join(leftover, "emails.json"), "[{");

    expect(initializeData(fixturesDir, dataDir)).toBe("created");
    expect(snapshot(dataDir)).toEqual(snapshot(fixturesDir));
    expect(existsSync(leftover)).toBe(true);
    expect(readdirSync(root)).toHaveLength(3);
  });

  it("keeps apps, grants and the activity log across a restart and a data reset", async () => {
    const { fixturesDir, dataDir, stateDir } = setup();
    const start = () => {
      initializeData(fixturesDir, dataDir);
      return new Runtime({ dataDir, stateDir, provider: new StubProvider() });
    };
    const first = start();
    const { appId } = await first.createApp(DEMO_REQUEST);
    first.approve(appId, "email.read", 1);
    const before = snapshot(stateDir);

    start();
    expect(snapshot(stateDir)).toEqual(before);

    rmSync(dataDir, { recursive: true });
    const afterReset = start();
    expect(snapshot(stateDir)).toEqual(before);
    expect(afterReset.readWidget(appId, 0).allowed).toBe(true);
  });
});

describe("fixture integrity", () => {
  it("initialization and steps 1-3 never change the fixtures", async () => {
    const { fixturesDir, dataDir, stateDir } = setup();
    const before = snapshot(fixturesDir);
    initializeData(fixturesDir, dataDir);
    const runtime = new Runtime({ dataDir, stateDir, provider: new StubProvider() });
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(appId, "email.read", 1);
    runtime.approve(appId, "calendar.read", 1);
    runtime.readWidget(appId, 0);
    runtime.readWidget(appId, 1);
    expect(snapshot(fixturesDir)).toEqual(before);
  });

  it("the committed fixtures are complete, classified and start without drafts or sent items", () => {
    const read = (name: string) => JSON.parse(readFileSync(join(COMMITTED_FIXTURES, name), "utf8"));
    expect(readdirSync(COMMITTED_FIXTURES).sort()).toEqual(FILES);
    expect(read("drafts.json")).toEqual([]);
    expect(read("outbox.json")).toEqual([]);

    const records: { id: string; class: string }[] = [...read("emails.json"), ...read("calendar.json")];
    expect(records).toHaveLength(16);
    expect(new Set(records.map((record) => record.id)).size).toBe(16);
    for (const record of records) expect(["public", "internal", "confidential"]).toContain(record.class);
  });
});
