import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_REQUEST } from "../runtime/intelligence/stub.ts";
import { createFullApp, setup } from "./step-9-helpers.ts";

// SUBSTITUTED: real IDs never collide, so this file replaces the random source with chosen values.
// Everything else is the actual runtime.

const random = vi.hoisted(() => ({ next: [] as string[] }));
vi.mock("node:crypto", async (original) => {
  const actual = await original<typeof import("node:crypto")>();
  return { ...actual, randomUUID: () => random.next.shift() ?? actual.randomUUID() };
});
beforeEach(() => void (random.next = []));

const TAKEN = "00000000-0000-4000-8000-00000000000a";
const FREE = "00000000-0000-4000-8000-00000000000b";
const ID = `app_${TAKEN}`;

type T = Awaited<ReturnType<typeof setup>>;
const write = (t: T, permissions: object) => writeFileSync(t.permissionsPath, JSON.stringify(permissions));
const ENTRY = [{ capability: "email.read", grantedAt: "2026-12-13T00:00:00.000Z" }];

/** Each leaves exactly one of the four reasons. */
const COLLISIONS: [string, (t: T) => void][] = [
  ["an active folder", (t) => mkdirSync(t.active(ID))],
  ["a leftover folder", (t) => mkdirSync(t.leftover(ID), { recursive: true })],
  ["a permissions entry without an app", (t) => write(t, { ...t.permissions(), [ID]: ENTRY })],
  ["an empty permissions entry", (t) => write(t, { ...t.permissions(), [ID]: [] })],
];

describe("identities are never reused (D19)", () => {
  it.each(COLLISIONS)("takes another ID when the first one has %s", async (_, occupy) => {
    const t = await setup();
    occupy(t);
    const before = t.stored();
    random.next = [TAKEN, FREE];
    const created = await t.runtime.createApp(DEMO_REQUEST);
    expect(created).toMatchObject({ appId: `app_${FREE}`, version: 1, grants: [] });
    expect(created.pending).toEqual(created.definition.requests);
    expect(t.stored()).toMatchObject(before); // What was there is as it was.
    expect(t.runtime.readWidget(`app_${FREE}`, 0)).toMatchObject({ allowed: false });
  });

  it("takes another ID when the first one belonged to a deleted app", async () => {
    const t = await setup();
    random.next = [TAKEN];
    expect(await createFullApp(t.runtime)).toBe(ID);
    t.runtime.deleteApp(ID, { version: 3 });
    expect(Object.keys(t.stored()).some((name) => name.includes(ID))).toBe(false); // Only the log remembers it.
    random.next = [TAKEN, FREE];
    expect(await t.runtime.createApp(DEMO_REQUEST)).toMatchObject({ appId: `app_${FREE}`, grants: [] });
    expect(() => t.runtime.readWidget(ID, 0)).toThrow("Unknown app");
  });

  it("creates nothing if every ID is taken, or if the check is impossible", async () => {
    const t = await setup();
    mkdirSync(t.active(ID));
    random.next = Array<string>(10).fill(TAKEN);
    const before = t.stored();
    await expect(t.runtime.createApp(DEMO_REQUEST)).rejects.toThrow(/unused identity for it could not be established/);
    expect(t.last()).toMatchObject([{ reason: "state_unreadable" }]);
    expect(t.stored()).toEqual(before);
    rmSync(t.active(ID), { recursive: true });

    const permissions = readFileSync(t.permissionsPath, "utf8");
    writeFileSync(t.permissionsPath, "corrupt");
    random.next = [];
    await expect(t.runtime.createApp(DEMO_REQUEST)).rejects.toThrow(/unused identity/);
    expect(Object.keys(t.stored()).filter((name) => /^apps\/[^/]+$/.test(name))).toEqual([`apps/${t.appId}`]);
    writeFileSync(t.permissionsPath, permissions);

    writeFileSync(join(t.stateDir, "activity.json"), "corrupt");
    await expect(t.runtime.createApp(DEMO_REQUEST)).rejects.toThrow();
    expect(Object.keys(t.stored()).filter((name) => /^apps\/[^/]+$/.test(name))).toEqual([`apps/${t.appId}`]);
  });
});
