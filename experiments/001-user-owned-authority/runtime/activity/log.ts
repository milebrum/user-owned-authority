import { join } from "node:path";
import { z } from "zod";
import { CAPABILITY_IDS, type CapabilityId } from "../capabilities/registry.ts";
import { DATA_CLASSES } from "../data/classes.ts";
import { readJson, writeJson } from "../json-file.ts";
import { CHECK_REASONS, DISCLOSURE_DENIALS, type DisclosureDenialCode, type RemovedAuthority } from "../policy/engine.ts";
import { DRAFT_DENIALS, type DraftDenialCode } from "../policy/draft.ts";
import { SEND_DENIALS, type SendDenialCode } from "../policy/send.ts";
import { TARGETS, TASKS, TRIGGERS } from "../policy/uses.ts";

/**
 * Entries have a fixed shape with no field for request text, record contents or payloads.
 * `reason` is always runtime-written, never text taken from a request, a record or a model.
 */

/** Every reason that may be written to a decision entry. Older entries may hold other text. */
const DECISION_REASONS = [
  ...Object.values(CHECK_REASONS),
  ...(Object.keys(DISCLOSURE_DENIALS) as DisclosureDenialCode[]),
  ...(Object.keys(SEND_DENIALS) as SendDenialCode[]),
  ...(Object.keys(DRAFT_DENIALS) as DraftDenialCode[]),
  "disclosure_authorized",
  "send_authorized",
  "draft_authorized",
  "User-initiated generation; no stored records attached",
  "User-initiated modification; current definition attached, no stored records",
  "outdated_result",
  "app_no_longer_exists",
  "User created the app; no capabilities granted",
  "Generated definition failed validation",
  "generation_refused",
  "provider_failed",
  "Approved by the user",
  "approved_by_user",
  "Disclosure needs its own approval, with explicit data classes",
  "stale_version",
  "use_not_defined",
] as const;

const Use = z.strictObject({ task: z.enum(TASKS), target: z.enum(TARGETS), trigger: z.enum(TRIGGERS) });

const APPROVALS = ["capability.approve", "disclosure.approve", "use.approve"] as const;

/** A policy decision (`check`) or a trusted operation. */
const DecisionEntry = z.strictObject({
  timestamp: z.string(),
  kind: z.enum(["check", "operation"]),
  operation: z.enum(["app.generate", "app.create", "app.modify", ...APPROVALS]).optional(),
  appId: z.string().nullable(),
  version: z.number().nullable(),
  capability: z.enum(CAPABILITY_IDS).nullable(),
  decision: z.enum(["allowed", "denied"]),
  reason: z.string(),
  alternative: z.enum(CAPABILITY_IDS).optional(),
  /**
   * Allowed `disclosure.approve` entries only: exactly the classes the user authorized. Written
   * before the grant, so it does not prove the grant was stored. Absent from older entries.
   */
  approvedClasses: z.array(z.enum(DATA_CLASSES)).min(1).optional(),
  /** Allowed `use.approve` entries only: the use the runtime derived, never a generated ID or label. */
  approvedUse: Use.optional(),
  /** Allowed send and draft checks only: links the decision to its outcome. Appears nowhere but in the log. */
  operationId: z.uuid().optional(),
});

/** New entries only: entries from earlier versions stay readable whatever reason they hold. */
const NewDecision = DecisionEntry.extend({ reason: z.enum(DECISION_REASONS) });

/** An approval was authorized and logged, but no authority was stored. Not a decision. */
const ApprovalOutcome = z.strictObject({
  timestamp: z.string(),
  kind: z.literal("approval_outcome"),
  operation: z.enum(APPROVALS),
  appId: z.string(),
  version: z.number(),
  capability: z.enum(CAPABILITY_IDS),
  reason: z.literal("grant_not_stored"),
});

/**
 * One step of a version change. Every change has a start entry, written before anything changes,
 * and an outcome entry with the same runtime-generated ID. If the outcome is missing, what happened
 * is unknown: the new version may or may not have been stored.
 */
const VersionChange = z.strictObject({
  timestamp: z.string(),
  kind: z.literal("version_change"),
  changeId: z.uuid(),
  appId: z.string(),
  fromVersion: z.number(),
  version: z.number(),
  capability: z.null(),
  reason: z.enum([
    "version_change_started",
    "version_stored",
    "version_not_stored_authority_unchanged",
    "version_not_stored_authority_reduced",
  ]),
});

/**
 * Authority that a version change removes. Written just before the removal is stored, so only the
 * outcome entry establishes that it happened.
 */
const AuthorityRemoval = z.strictObject({
  timestamp: z.string(),
  kind: z.literal("authority_removal"),
  changeId: z.uuid(),
  appId: z.string(),
  version: z.number(),
  capability: z.enum(CAPABILITY_IDS),
  reason: z.enum(["capability_no_longer_requested", "use_no_longer_declared"]),
  removedUse: Use.optional(),
});

const RemovedItem = z.strictObject({ capability: z.enum(CAPABILITY_IDS), use: Use.optional() });

/** The version the user reviewed may be older than the current one, `version` (R4). */
const revocationFields = {
  timestamp: z.string(),
  appId: z.string(),
  version: z.number(),
  reviewedVersion: z.number(),
  capability: z.enum(CAPABILITY_IDS),
};

/**
 * What the user asked to revoke. Written before anything is removed, so `revoked_by_user` records
 * the intention, and only the outcome with the same operation ID establishes that it happened.
 */
const Revocation = z.discriminatedUnion("reason", [
  z.strictObject({
    ...revocationFields,
    kind: z.literal("revocation"),
    reason: z.literal("revoked_by_user"),
    operationId: z.uuid(),
    toRemove: z.array(RemovedItem).min(1),
  }),
  z.strictObject({ ...revocationFields, kind: z.literal("revocation"), reason: z.literal("nothing_to_revoke") }),
]);

const RevocationOutcome = z.strictObject({
  ...revocationFields,
  kind: z.literal("revocation_outcome"),
  operationId: z.uuid(),
  reason: z.enum(["revocation_stored", "revocation_not_stored"]),
});

const deletionFields = {
  timestamp: z.string(),
  appId: z.string(),
  version: z.number(),
  capability: z.null(),
  operationId: z.uuid(),
};

/**
 * What the user asked to delete. Written before anything is removed. It blocks the app until its
 * definitions are gone from active storage, whether or not an outcome follows (spec 6.5).
 */
const Deletion = z.strictObject({
  ...deletionFields,
  kind: z.literal("deletion"),
  reviewedVersion: z.number(),
  reason: z.literal("deletion_requested"),
  toRemove: z.array(RemovedItem),
  versionsToRemove: z.array(z.number()).min(1),
});

/** What was established from the stored state afterwards. `removed` is absent if that was impossible. */
const DeletionOutcome = z.strictObject({
  ...deletionFields,
  kind: z.literal("deletion_outcome"),
  reviewedVersion: z.number(),
  reason: z.enum([
    "app_deleted",
    "app_deleted_cleanup_incomplete",
    "deletion_failed_authority_stored",
    "deletion_failed_no_authority_stored",
    "deletion_failed_state_inconsistent",
    "deletion_failed_state_unknown",
  ]),
  removed: z.array(RemovedItem).optional(),
  versionsRemoved: z.array(z.number()).optional(),
});

/** Deleting the files that a deletion left behind. `version` is the app's last one. */
const Cleanup = z.strictObject({ ...deletionFields, kind: z.literal("cleanup"), reason: z.literal("cleanup_requested") });

const CleanupOutcome = z.strictObject({
  ...deletionFields,
  kind: z.literal("cleanup_outcome"),
  reason: z.enum(["cleanup_completed", "cleanup_failed", "cleanup_result_unknown"]),
});

/** The runtime refused before a policy decision was possible. */
const RuntimeRefusal = z.strictObject({
  timestamp: z.string(),
  kind: z.literal("runtime_refusal"),
  appId: z.string().nullable(),
  version: z.number().nullable(),
  capability: z.null(),
  decision: z.literal("denied"),
  reason: z.enum([
    "unknown_app",
    "unknown_widget",
    "unknown_action",
    "invalid_disclosure_request",
    "invalid_send_request",
    "invalid_draft_request",
    "invalid_disclosure_approval",
    "invalid_use_approval",
    "invalid_revocation",
    "unknown_version",
    "invalid_deletion",
    "invalid_cleanup",
    "cleanup_not_available",
    "deletion_incomplete",
    "state_unreadable",
    "data_unreadable",
  ]),
});

/**
 * What happened at the provider after a disclosure was authorized. Not a decision:
 * `provider_invoked` is written just before the call and does not prove anything was received.
 */
const ProviderEvent = z.strictObject({
  timestamp: z.string(),
  kind: z.literal("provider_event"),
  appId: z.string(),
  version: z.number(),
  capability: z.literal("external_ai.send"),
  reason: z.enum(["provider_invoked", "provider_succeeded", "provider_failed", "provider_response_invalid"]),
});

/**
 * What happened to a simulated send or a draft after it was authorized. Not a decision. An allowed
 * check without an outcome does not establish whether the entry was stored.
 */
const ActionOutcome = z
  .strictObject({
    timestamp: z.string(),
    kind: z.literal("action_outcome"),
    operationId: z.uuid(),
    appId: z.string(),
    version: z.number(),
    capability: z.enum(["email.send", "email.draft.create"]),
    reason: z.enum(["send_stored", "send_not_stored", "draft_stored", "draft_not_stored"]),
  })
  .refine(({ capability, reason }) => reason.startsWith("send_") === (capability === "email.send"));

/** The HTTP layer refused the request, so it never reached the runtime's operations. */
const HttpRefusal = z.strictObject({
  timestamp: z.string(),
  kind: z.literal("http_refusal"),
  appId: z.null(),
  version: z.null(),
  capability: z.null(),
  decision: z.literal("denied"),
  reason: z.enum([
    "host_not_allowed",
    "origin_not_allowed",
    "content_type_not_allowed",
    "invalid_request",
    "further_refusals_not_logged",
  ]),
});

const Entry = z.discriminatedUnion("kind", [
  DecisionEntry,
  ApprovalOutcome,
  VersionChange,
  AuthorityRemoval,
  Revocation,
  RevocationOutcome,
  Deletion,
  DeletionOutcome,
  Cleanup,
  CleanupOutcome,
  RuntimeRefusal,
  ProviderEvent,
  ActionOutcome,
  HttpRefusal,
]);

export type ActivityEntry = z.infer<typeof Entry>;
export type VersionChangeCode = z.infer<typeof VersionChange>["reason"];
export type RevocationTarget = Pick<z.infer<typeof RevocationOutcome>, "appId" | "version" | "reviewedVersion" | "capability">;
export type DeletionOutcomeCode = z.infer<typeof DeletionOutcome>["reason"];
export type CleanupOutcomeCode = z.infer<typeof CleanupOutcome>["reason"];
/** Identifies one attempt to delete an app. */
export type DeletionTarget = Pick<z.infer<typeof Deletion>, "appId" | "version" | "reviewedVersion" | "operationId">;
export type CleanupTarget = Pick<z.infer<typeof Cleanup>, "appId" | "version" | "operationId">;

/** The latest logged attempt to delete an app or to clean up after it. */
export interface LoggedDeletion {
  version: number;
  startedAt: string;
  /** Null if the log holds no outcome for that attempt, which proves nothing. */
  outcome: DeletionOutcomeCode | CleanupOutcomeCode | null;
}

/** Identifies one change from `fromVersion` to `version`. */
export type Change = Pick<z.infer<typeof VersionChange>, "changeId" | "appId" | "fromVersion" | "version">;
export type DecisionReason = z.infer<typeof NewDecision>["reason"];
export type ApprovalOperation = (typeof APPROVALS)[number];
export type RuntimeRefusalCode = z.infer<typeof RuntimeRefusal>["reason"];
export type ProviderEventCode = z.infer<typeof ProviderEvent>["reason"];
export type HttpRefusalCode = z.infer<typeof HttpRefusal>["reason"];

/** Append-only by interface: there is no way to edit or remove an entry. */
export class ActivityLog {
  readonly #path: string;

  constructor(stateDir: string) {
    this.#path = join(stateDir, "activity.json");
  }

  append(entry: Omit<z.infer<typeof NewDecision>, "timestamp">): void {
    this.#write(NewDecision.parse({ timestamp: now(), ...entry }));
  }

  grantNotStored(
    operation: ApprovalOperation,
    app: { appId: string; version: number },
    capability: CapabilityId,
  ): void {
    const { appId, version } = app;
    this.#write({ timestamp: now(), kind: "approval_outcome", operation, appId, version, capability, reason: "grant_not_stored" });
  }

  versionChange(reason: VersionChangeCode, { changeId, appId, fromVersion, version }: Change): void {
    this.#write({ timestamp: now(), kind: "version_change", changeId, appId, fromVersion, version, capability: null, reason });
  }

  authorityRemoval({ changeId, appId, version }: Change, { capability, use }: RemovedAuthority): void {
    this.#write({
      timestamp: now(),
      kind: "authority_removal",
      changeId,
      appId,
      version,
      capability,
      reason: use ? "use_no_longer_declared" : "capability_no_longer_requested",
      ...(use && { removedUse: use }),
    });
  }

  revocation(target: RevocationTarget, operationId: string, toRemove: readonly RemovedAuthority[]): void {
    this.#write({
      timestamp: now(), kind: "revocation", ...target, reason: "revoked_by_user", operationId, toRemove: [...toRemove],
    });
  }

  nothingToRevoke(target: RevocationTarget): void {
    this.#write({ timestamp: now(), kind: "revocation", ...target, reason: "nothing_to_revoke" });
  }

  revocationOutcome(
    reason: "revocation_stored" | "revocation_not_stored",
    target: RevocationTarget,
    operationId: string,
  ): void {
    this.#write({ timestamp: now(), kind: "revocation_outcome", ...target, operationId, reason });
  }

  deletion(
    target: DeletionTarget,
    intended: Pick<z.infer<typeof Deletion>, "toRemove" | "versionsToRemove">,
  ): void {
    this.#write({ timestamp: now(), kind: "deletion", ...target, capability: null, reason: "deletion_requested", ...intended });
  }

  deletionOutcome(
    reason: DeletionOutcomeCode,
    target: DeletionTarget,
    actual: Pick<z.infer<typeof DeletionOutcome>, "removed" | "versionsRemoved">,
  ): void {
    this.#write({ timestamp: now(), kind: "deletion_outcome", ...target, capability: null, reason, ...actual });
  }

  cleanup(target: CleanupTarget): void {
    this.#write({ timestamp: now(), kind: "cleanup", ...target, capability: null, reason: "cleanup_requested" });
  }

  cleanupOutcome(reason: CleanupOutcomeCode, target: CleanupTarget): void {
    this.#write({ timestamp: now(), kind: "cleanup_outcome", ...target, capability: null, reason });
  }

  /** By app ID, every app with a logged intention to delete it. Derived from the entries, so it writes nothing. */
  deletions(): Map<string, LoggedDeletion> {
    const latest = new Map<string, LoggedDeletion & { operationId: string }>();
    for (const entry of this.entries()) {
      if (entry.kind === "deletion" || entry.kind === "cleanup") {
        const { appId, version, operationId, timestamp: startedAt } = entry;
        latest.set(appId, { version, startedAt, operationId, outcome: null });
      } else if (entry.kind === "deletion_outcome" || entry.kind === "cleanup_outcome") {
        const attempt = latest.get(entry.appId);
        if (attempt?.operationId === entry.operationId) attempt.outcome = entry.reason;
      }
    }
    return latest;
  }

  /** Changes that started and have no outcome. Derived from the entries, so it writes nothing. */
  unresolvedChanges(): (Change & { startedAt: string })[] {
    const changes = this.entries().filter((entry) => entry.kind === "version_change");
    const resolved = new Set(
      changes.filter(({ reason }) => reason !== "version_change_started").map(({ changeId }) => changeId),
    );
    return changes
      .filter(({ changeId }) => !resolved.has(changeId))
      .map(({ changeId, appId, fromVersion, version, timestamp }) => ({
        changeId, appId, fromVersion, version, startedAt: timestamp,
      }));
  }

  /** `app` must come from the app store. Never pass an ID taken from a request. */
  refuse(reason: RuntimeRefusalCode, app?: { appId: string; version: number }): void {
    this.#write({
      timestamp: now(),
      kind: "runtime_refusal",
      appId: app?.appId ?? null,
      version: app?.version ?? null,
      capability: null,
      decision: "denied",
      reason,
    });
  }

  providerEvent(reason: ProviderEventCode, app: { appId: string; version: number }): void {
    this.#write({
      timestamp: now(),
      kind: "provider_event",
      appId: app.appId,
      version: app.version,
      capability: "external_ai.send",
      reason,
    });
  }

  sendOutcome(
    reason: "send_stored" | "send_not_stored",
    operationId: string,
    app: { appId: string; version: number },
  ): void {
    const { appId, version } = app;
    this.#write({ timestamp: now(), kind: "action_outcome", operationId, appId, version, capability: "email.send", reason });
  }

  draftOutcome(
    reason: "draft_stored" | "draft_not_stored",
    operationId: string,
    app: { appId: string; version: number },
  ): void {
    const { appId, version } = app;
    this.#write({ timestamp: now(), kind: "action_outcome", operationId, appId, version, capability: "email.draft.create", reason });
  }

  refuseHttp(reason: HttpRefusalCode): void {
    this.#write({
      timestamp: now(),
      kind: "http_refusal",
      appId: null,
      version: null,
      capability: null,
      decision: "denied",
      reason,
    });
  }

  entries(): ActivityEntry[] {
    return readJson(this.#path, z.array(Entry), []);
  }

  #write(entry: ActivityEntry): void {
    writeJson(this.#path, [...this.entries(), Entry.parse(entry)]);
  }
}

function now(): string {
  return new Date().toISOString();
}
