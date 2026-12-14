import { join } from "node:path";
import { z } from "zod";
import type { AppDefinition } from "../apps/schema.ts";
import { CAPABILITIES, CAPABILITY_IDS, type CapabilityId } from "../capabilities/registry.ts";
import { DATA_CLASSES, type DataClass } from "../data/classes.ts";
import { readJson, writeJson } from "../json-file.ts";
import { retainAuthority, revokeAuthority, type Grant } from "./engine.ts";
import { TARGETS, TASKS, taskOf, TRIGGERS, type UseIdentity } from "./uses.ts";

const StoredUse = z.strictObject({
  task: z.enum(TASKS),
  target: z.enum(TARGETS),
  trigger: z.enum(TRIGGERS),
  approvedAt: z.string(),
});

/**
 * Disclosure grants must list their classes, and no other grant may. A grant may only hold uses
 * whose task its capability performs, so a Knowledge grant holds none. Files from before step 5
 * have no uses and stay valid, with nothing approved.
 */
const StoredGrant = z
  .strictObject({
    capability: z.enum(CAPABILITY_IDS),
    grantedAt: z.string(),
    allowClasses: z.array(z.enum(DATA_CLASSES)).min(1).optional(),
    approvedUses: z.array(StoredUse).optional(),
  })
  .refine((grant) => (CAPABILITIES[grant.capability].dimension === "Disclosure") === (grant.allowClasses !== undefined))
  .refine((grant) => grant.approvedUses?.every((use) => use.task === taskOf(grant.capability)) ?? true);
const Grants = z.array(StoredGrant);
const Permissions = z.record(z.string(), Grants);

/** state/permissions.json. Only trusted operations in the runtime may call the write methods. */
export class PermissionStore {
  readonly #path: string;

  constructor(stateDir: string) {
    this.#path = join(stateDir, "permissions.json");
  }

  grantsFor(appId: string): Grant[] {
    return this.#read()[appId] ?? [];
  }

  grant(appId: string, capability: CapabilityId): void {
    const grants = this.grantsFor(appId);
    if (grants.some((grant) => grant.capability === capability)) return;
    this.#write(appId, [...grants, { capability, grantedAt: new Date().toISOString() }]);
  }

  /** Replaces the earlier classes, so they never accumulate. Keeps the approved uses. */
  grantDisclosure(appId: string, allowClasses: DataClass[]): void {
    const grants = this.grantsFor(appId);
    const previous = grants.find((grant) => grant.capability === "external_ai.send");
    const grantedAt = new Date().toISOString();
    this.#write(appId, [
      ...grants.filter((grant) => grant !== previous),
      { ...previous, capability: "external_ai.send", grantedAt, allowClasses },
    ]);
  }

  /** Stores only the runtime-derived identity. A use cannot exist without its grant. */
  approveUse(appId: string, capability: CapabilityId, { task, target, trigger }: UseIdentity): void {
    const grants = this.grantsFor(appId);
    if (!grants.some((grant) => grant.capability === capability)) throw new Error("The capability is not granted");
    const approved = { task, target, trigger, approvedAt: new Date().toISOString() };
    this.#write(
      appId,
      grants.map((grant) =>
        grant.capability === capability
          ? { ...grant, approvedUses: [...(grant.approvedUses ?? []), approved] }
          : grant,
      ),
    );
  }

  /** Must be called before a new version of an app is stored. Can only remove authority (R3). */
  removeObsolete(appId: string, next: Pick<AppDefinition, "requests" | "actions">): void {
    this.#write(appId, retainAuthority(next, this.grantsFor(appId)).retained);
  }

  /** One atomic write, so a grant is never gone while uses that depend on it remain (R4). */
  revoke(appId: string, capability: CapabilityId): void {
    this.#write(appId, revokeAuthority(capability, this.grantsFor(appId)).retained);
  }

  /** Whether there is an entry at all, and whether it holds any authority. */
  entryFor(appId: string): "none" | "empty" | "some" {
    const entry = this.#read()[appId];
    return !entry ? "none" : entry.length === 0 ? "empty" : "some";
  }

  appIds(): string[] {
    return Object.keys(this.#read());
  }

  /** Removes the app's whole entry in one atomic write, and leaves the others as they are. Writes nothing without one. */
  removeApp(appId: string): void {
    const { [appId]: entry, ...others } = this.#read();
    if (entry) writeJson(this.#path, others);
  }

  #read(): Record<string, Grant[]> {
    return readJson(this.#path, Permissions, {});
  }

  #write(appId: string, grants: Grant[]): void {
    writeJson(this.#path, { ...this.#read(), [appId]: grants });
  }
}
