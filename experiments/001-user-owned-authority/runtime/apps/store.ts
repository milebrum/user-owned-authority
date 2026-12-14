import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { StoredAppState } from "./deletion.ts";
import { AppDefinition } from "./schema.ts";

const APP_ID = /^app_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Identity lives beside the definition, never inside it. */
export interface StoredApp {
  appId: string;
  version: number;
  definition: AppDefinition;
}

/** Random, so neither a model nor a title can influence or reuse an identity. */
export function newAppId(): string {
  return `app_${randomUUID()}`;
}

export class AppStore {
  readonly #dir: string;
  /** Beside the active apps, so nothing in it is ever listed or loaded as an app. */
  readonly #deletingDir: string;

  constructor(stateDir: string) {
    this.#dir = join(stateDir, "apps");
    this.#deletingDir = join(stateDir, "deleting");
  }

  saveFirstVersion(appId: string, definition: AppDefinition): StoredApp {
    const dir = join(this.#dir, appId);
    mkdirSync(this.#dir, { recursive: true });
    mkdirSync(dir); // Throws if the ID already exists.
    return this.#publish(appId, 1, definition);
  }

  /** Makes a new version current. The caller must remove obsolete authority first (R3). */
  saveNextVersion(current: StoredApp, definition: AppDefinition): StoredApp {
    return this.#publish(current.appId, current.version + 1, definition);
  }

  /**
   * Writes beside the final name and then renames, so a version is either complete or not there,
   * and an interruption leaves the earlier version current. Never replaces a stored version.
   */
  #publish(appId: string, version: number, definition: AppDefinition): StoredApp {
    const path = join(this.#dir, appId, `v${version}.json`);
    if (existsSync(path)) throw new Error("This version already exists");
    writeFileSync(`${path}.tmp`, `${JSON.stringify(definition, null, 2)}\n`);
    renameSync(`${path}.tmp`, path);
    return { appId, version, definition };
  }

  /** Latest version, or undefined. The ID format check also prevents path traversal. */
  get(appId: string): StoredApp | undefined {
    const dir = join(this.#dir, appId);
    if (!APP_ID.test(appId) || !existsSync(dir)) return undefined;
    const version = versionsIn(dir).at(-1);
    if (version === undefined) return undefined;
    const stored: unknown = JSON.parse(readFileSync(join(dir, `v${version}.json`), "utf8"));
    return { appId, version, definition: AppDefinition.parse(stored) };
  }

  /** Whether the app ever had this version. `app` must come from this store. */
  hasVersion({ appId, version: current }: StoredApp, version: number): boolean {
    return version <= current && existsSync(join(this.#dir, appId, `v${version}.json`));
  }

  list(): StoredApp[] {
    if (!existsSync(this.#dir)) return [];
    return readdirSync(this.#dir)
      .map((appId) => this.get(appId))
      .filter((app) => app !== undefined);
  }

  /** The stored version numbers, oldest first. Parses no definition, so an unreadable one does not matter. */
  versions(appId: string): number[] {
    return this.locate(appId).active === "app" ? versionsIn(join(this.#dir, appId)) : [];
  }

  /** What is stored under this ID, without following symbolic links. Throws if it cannot be established. */
  locate(appId: string): Pick<StoredAppState, "active" | "leftover"> {
    requireAppId(appId);
    const active = entryIn(this.#dir, appId);
    return {
      active: active === "folder" ? (versionsIn(join(this.#dir, appId)).length > 0 ? "app" : "other") : active,
      leftover: entryIn(this.#deletingDir, appId),
    };
  }

  /** IDs with something in `state/deleting/`. Other names there are ignored. */
  leftovers(): string[] {
    return existsSync(this.#deletingDir) ? readdirSync(this.#deletingDir).filter(isAppId) : [];
  }

  /**
   * Takes every version out of active storage in one atomic rename. Never replaces anything: a
   * rename over an empty folder would succeed, so the destination is checked first.
   */
  moveToDeleting(appId: string): void {
    const { active, leftover } = this.locate(appId);
    if (active !== "app") throw new Error("The app is not in active storage");
    if (leftover !== "none") throw new Error("The destination already exists");
    mkdirSync(this.#deletingDir, { recursive: true });
    renameSync(join(this.#dir, appId), join(this.#deletingDir, appId));
  }

  /** Deletes exactly this app's leftover folder. Links inside it are removed, not followed. */
  removeLeftover(appId: string): void {
    if (this.locate(appId).leftover !== "folder") throw new Error("There is no leftover folder");
    rmSync(join(this.#deletingDir, appId), { recursive: true });
  }
}

/** Exactly the format that `newAppId` produces, so an ID can never be a path. */
export function isAppId(value: string): boolean {
  return APP_ID.test(value);
}

function requireAppId(appId: string): void {
  if (!isAppId(appId)) throw new Error("Invalid app ID");
}

function versionsIn(dir: string): number[] {
  return readdirSync(dir)
    .map((name) => Number(/^v([1-9]\d*)\.json$/.exec(name)?.[1] ?? 0))
    .filter((version) => version > 0)
    .toSorted((a, b) => a - b);
}

/** A folder reached through a link, or that is itself a link, is `other`. */
function entryIn(parent: string, name: string): "none" | "folder" | "other" {
  const container = lstatSync(parent, { throwIfNoEntry: false });
  if (!container) return "none";
  if (!container.isDirectory()) return "other";
  const entry = lstatSync(join(parent, name), { throwIfNoEntry: false });
  if (!entry) return "none";
  return entry.isDirectory() ? "folder" : "other";
}
