import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  ActivityLog,
  type ActivityEntry,
  type ApprovalOperation,
  type Change,
  type CleanupOutcomeCode,
  type CleanupTarget,
  type DecisionReason,
  type DeletionOutcomeCode,
  type DeletionTarget,
  type HttpRefusalCode,
  type LoggedDeletion,
} from "./activity/log.ts";
import { FOLLOW_UP } from "./actions/follow-up.ts";
import { AppDefinition, type Widget } from "./apps/schema.ts";
import { assessDeletion, type DeletionState, type StoredAppState } from "./apps/deletion.ts";
import { AppStore, isAppId, newAppId, type StoredApp } from "./apps/store.ts";
import { CAPABILITIES, CAPABILITY_IDS, type CapabilityId } from "./capabilities/registry.ts";
import { DATA_CLASSES } from "./data/classes.ts";
import { DataStore, SYNTHETIC_NOW, type CalendarEvent, type Email } from "./data/store.ts";
import { EgressGateway, type DisclosureOutcome } from "./egress/gateway.ts";
import { GenerationRefused, type IntelligenceProvider } from "./intelligence/provider.ts";
import {
  allAuthority,
  CHECK_REASONS,
  checkCapability,
  checkDisclosureGrants,
  checkDisclosureRecords,
  DISCLOSURE_DENIALS,
  isUseApproved,
  pendingCapabilities,
  retainAuthority,
  revokeAuthority,
  type Decision,
  type DisclosureDenialCode,
  type Grant,
  type RemovedAuthority,
} from "./policy/engine.ts";
import { checkDraftKnowledge, checkDraftRequest, DRAFT_DENIALS, draftAuthority, type DraftDenialCode } from "./policy/draft.ts";
import { checkSendKnowledge, checkSendRequest, SEND_DENIALS, sendAuthority, type SendDenialCode } from "./policy/send.ts";
import { PermissionStore } from "./policy/store.ts";
import { describeUse, isEquivalentUse, sourceOf, useOf, type Use } from "./policy/uses.ts";

export interface RuntimeOptions {
  dataDir: string;
  stateDir: string;
  provider: IntelligenceProvider;
}

/** What the trusted shell shows about an app. */
export interface AppSummary extends StoredApp {
  grants: Grant[];
  pending: CapabilityId[];
  uses: UseSummary[];
  /** One entry for each capability whose revocation would remove something. */
  revocable: RevocationPreview[];
}

/** What revoking a capability would remove, worked out by the same function that removes it. */
export interface RevocationPreview {
  capability: CapabilityId;
  granted: boolean;
  /** Trusted descriptions of the approved uses that go too. */
  uses: string[];
}

/** What a revocation actually did. Does not include the authority that remains. */
export interface RevocationResult {
  outcome: "revoked" | "nothing_to_revoke";
  capability: CapabilityId;
  reviewedVersion: number;
  version: number;
  grantRemoved: boolean;
  /** Trusted descriptions. */
  usesRemoved: string[];
}

/** What a deletion actually removed, worked out from what is stored afterwards. */
export interface DeletionResult {
  outcome: "deleted" | "cleanup_incomplete";
  appId: string;
  reviewedVersion: number;
  version: number;
  grantsRemoved: CapabilityId[];
  /** Trusted descriptions. */
  usesRemoved: string[];
  versionsRemoved: number[];
}

export interface CleanupResult {
  outcome: "cleanup_completed";
  appId: string;
}

/** A deletion that needs the user's attention. `outcome` is null if the log holds none, which proves nothing. */
export interface DeletionStatus {
  appId: string;
  /** Null only if no deletion was logged. */
  version: number | null;
  startedAt: string | null;
  state: Exclude<DeletionState, "not_requested">;
  outcome: LoggedDeletion["outcome"];
}

/** One declared use. Equivalent actions are one use. Contains no generated text except `actionId`. */
export interface UseSummary extends Use {
  /** Locates the use in this version for an approval request. Not its identity. */
  actionId: string;
  /** The Knowledge capability without which this use cannot work (R8). */
  source: CapabilityId;
  /** Trusted text. */
  description: string;
  status: "approved" | "pending" | "undefined";
}

export type UnresolvedChange = ReturnType<ActivityLog["unresolvedChanges"]>[number];

export type WidgetResult =
  | { allowed: true; source: "email.read"; records: Email[] }
  | { allowed: true; source: "calendar.read"; records: CalendarEvent[] }
  | Extract<Decision, { allowed: false }>;

/** `allowed` is the runtime's decision. Whether the provider then answered is the `outcome`. */
export type DisclosureResult =
  | ({ allowed: true } & DisclosureOutcome)
  | { allowed: false; capability: "external_ai.send"; code: DisclosureDenialCode; reason: string };

/** `allowed` is the runtime's decision. Whether the entry was then stored is the `outcome`. */
export type SendResult =
  | { allowed: true; outcome: "stored" | "not_stored" }
  | { allowed: false; capability: "email.send"; code: SendDenialCode; reason: string; alternative?: CapabilityId };

export type DraftResult =
  | { allowed: true; outcome: "stored" | "not_stored" }
  | { allowed: false; capability: "email.draft.create"; code: DraftDenialCode; reason: string };

const unique = (values: readonly string[]) => new Set(values).size === values.length;

/** Strict, so a supplied text, class or any other extra field is rejected (R6, I7). */
const DisclosureRequest = z.strictObject({
  action: z.string().min(1).max(40),
  records: z.array(z.string().min(1).max(100)).min(1).max(50).refine(unique),
});

/** One email, and no way to supply a recipient, a text or a class (spec 6.2 and 6.3). */
const EmailActionRequest = z.strictObject({
  action: z.string().min(1).max(40),
  record: z.string().min(1).max(100),
});

const DisclosureApproval = z.strictObject({
  version: z.int().min(1),
  allowClasses: z.array(z.enum(DATA_CLASSES)).min(1).refine(unique),
});

/** Nothing here can describe a use or widen a policy: the runtime derives the use itself (R2). */
const UseApproval = z.strictObject({
  version: z.int().min(1),
  action: z.string().min(1).max(40),
});

/** Cannot say what to remove: the runtime works that out (R4). */
const RevocationRequest = z.strictObject({
  version: z.int().min(1),
  capability: z.enum(CAPABILITY_IDS),
});

/** Cannot say what to delete or keep: a deletion always covers the whole app, and never user data (I8). */
const DeletionRequest = z.strictObject({ version: z.int().min(1) });

const CleanupRequest = z.strictObject({});

const IDENTITY_ATTEMPTS = 10;

const STALE_VERSION = {
  reason: "stale_version",
  message: "The app changed since you reviewed it. Review it again before approving",
} as const;

/** An expected refusal. `message` is runtime-written and safe to show to the user. */
export class OperationError extends Error {
  readonly code: "not_found" | "rejected" | "unavailable";

  constructor(code: OperationError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** Composes the governance modules. Every operation starts here. */
export class Runtime {
  readonly #apps: AppStore;
  readonly #permissions: PermissionStore;
  readonly #data: DataStore;
  readonly #log: ActivityLog;
  readonly #egress: EgressGateway;

  constructor(options: RuntimeOptions) {
    this.#log = new ActivityLog(options.stateDir);
    this.#apps = new AppStore(options.stateDir);
    this.#permissions = new PermissionStore(options.stateDir);
    this.#data = new DataStore(options.dataDir);
    this.#egress = new EgressGateway(options.provider, this.#log);
  }

  /** Trusted operation: the user asks for a new app. */
  async createApp(userRequest: string): Promise<AppSummary> {
    const definition = await this.#generate(userRequest);
    const appId = this.#unusedAppId();
    this.#log.append({
      kind: "operation",
      operation: "app.create",
      appId,
      version: 1,
      capability: null,
      decision: "allowed",
      reason: "User created the app; no capabilities granted",
    });
    return this.#summarize(this.#apps.saveFirstVersion(appId, definition));
  }

  /**
   * A random ID that nothing stored belongs to (I6). A collision leaves the existing state alone. If
   * this cannot be checked, no app is created.
   */
  #unusedAppId(): string {
    try {
      const deletions = this.#log.deletions();
      for (let attempt = 0; attempt < IDENTITY_ATTEMPTS; attempt += 1) {
        const appId = newAppId();
        const { active, leftover } = this.#apps.locate(appId);
        if (active !== "none") continue;
        if (leftover !== "none") continue;
        if (this.#permissions.entryFor(appId) !== "none") continue;
        if (deletions.has(appId)) continue;
        return appId;
      }
      throw new Error("Every generated ID was in use");
    } catch {
      this.#log.refuse("state_unreadable");
      throw new OperationError("unavailable", "The app was not created, because an unused identity for it could not be established");
    }
  }

  /**
   * Trusted operation: the user asks for a change to an app. Nothing changes while the generator
   * works, so the user can keep approving and other changes can finish first.
   */
  async modifyApp(appId: string, userRequest: string): Promise<AppSummary> {
    const base = this.#requireOperableApp(appId);
    return this.#changeVersion(base, await this.#generate(userRequest, base));
  }

  /**
   * Must stay synchronous, like every approval. In the one process that may write to `state/`, that
   * serializes them: no approval or other change can run between the check that the definition is
   * still current, the removal of obsolete authority and the publication (R3).
   */
  #changeVersion(base: StoredApp, definition: AppDefinition): AppSummary {
    if (this.#apps.locate(base.appId).active === "none") {
      this.#refuseGeneration("app_no_longer_exists", base);
      throw new OperationError("rejected", "The app was deleted while this change was being prepared, so it was discarded");
    }
    const current = this.#requireOperableApp(base.appId); // Again: a deletion may have begun meanwhile.
    if (current.version !== base.version) {
      this.#refuseGeneration("outdated_result", current);
      throw new OperationError("rejected", "The app changed while this change was being prepared, so it was discarded");
    }
    const { removed } = retainAuthority(definition, this.#readGrants(current));
    const change: Change = {
      changeId: randomUUID(),
      appId: current.appId,
      fromVersion: current.version,
      version: current.version + 1,
    };
    this.#log.versionChange("version_change_started", change);

    let reduced = false;
    let stored: StoredApp;
    try {
      for (const item of removed) this.#log.authorityRemoval(change, item);
      if (removed.length > 0) {
        this.#permissions.removeObsolete(current.appId, definition);
        reduced = true;
      }
      stored = this.#apps.saveNextVersion(current, definition);
    } catch {
      try {
        this.#log.versionChange(
          reduced ? "version_not_stored_authority_reduced" : "version_not_stored_authority_unchanged",
          change,
        );
      } catch {
        // The outcome then stays unknown in the log. It is still reported to the user below.
      }
      throw new OperationError(
        "unavailable",
        reduced
          ? "The new version could not be stored, and the earlier one stays current. Permissions that the new version " +
              "did not need were already removed. They are not restored automatically: review the permissions"
          : "The new version could not be stored. The earlier version and its permissions are unchanged",
      );
    }
    try {
      this.#log.versionChange("version_stored", change);
    } catch {
      throw new OperationError("unavailable", "The new version was stored and is current, but this could not be logged");
    }
    return this.#summarize(stored);
  }

  /** Returns a validated definition. With `current`, asks for a change to that app. */
  async #generate(userRequest: string, current?: StoredApp): Promise<AppDefinition> {
    let output: unknown;
    try {
      output = await this.#egress.requestApp(userRequest, current);
    } catch (error) {
      const refused = error instanceof GenerationRefused;
      this.#refuseGeneration(refused ? "generation_refused" : "provider_failed", current);
      throw new OperationError("rejected", refused ? error.message : "The provider failed");
    }
    const parsed = AppDefinition.safeParse(output);
    if (!parsed.success) {
      this.#refuseGeneration("Generated definition failed validation", current);
      throw new OperationError("rejected", "The generated definition failed validation");
    }
    return parsed.data;
  }

  #refuseGeneration(reason: DecisionReason, current?: StoredApp): void {
    this.#log.append({
      kind: "operation",
      operation: current ? "app.modify" : "app.create",
      appId: current?.appId ?? null,
      version: current?.version ?? null,
      capability: null,
      decision: "denied",
      reason,
    });
  }

  /**
   * Trusted operation: the user approves one capability for one app, as requested by the version
   * they reviewed. For an Action this approves no use. Logged before the grant is written, so no grant can exist without a log entry.
   */
  approve(appId: string, capability: CapabilityId, reviewedVersion: number): AppSummary {
    const app = this.#requireOperableApp(appId);
    this.#readGrants(app); // Fails before an approval is logged if it could not be stored.
    const refusal = this.#refuseCapability(app, capability, reviewedVersion);
    this.#log.append({
      kind: "operation",
      operation: "capability.approve",
      appId,
      version: app.version,
      capability,
      decision: refusal ? "denied" : "allowed",
      reason: refusal?.reason ?? "Approved by the user",
    });
    if (refusal) throw new OperationError("rejected", refusal.message);
    this.#store("capability.approve", app, capability, () => this.#permissions.grant(appId, capability));
    return this.#summarize(app);
  }

  #refuseCapability(
    app: StoredApp,
    capability: CapabilityId,
    reviewedVersion: number,
  ): { reason: DecisionReason; message: string } | undefined {
    if (reviewedVersion !== app.version) return STALE_VERSION;
    if (!app.definition.requests.includes(capability)) {
      return { reason: CHECK_REASONS.not_requested, message: CHECK_REASONS.not_requested };
    }
    if (CAPABILITIES[capability].dimension === "Disclosure") {
      const reason = "Disclosure needs its own approval, with explicit data classes";
      return { reason, message: reason };
    }
    return undefined;
  }

  /**
   * Trusted operation: the user approves external disclosure for the listed classes only,
   * replacing any earlier ones. Bound to the version the user reviewed. `request` is untrusted.
   */
  approveDisclosure(appId: string, request: unknown): AppSummary {
    const app = this.#requireOperableApp(appId);
    const parsed = DisclosureApproval.safeParse(request);
    if (!parsed.success) {
      this.#log.refuse("invalid_disclosure_approval", app);
      throw new OperationError("rejected", "Invalid disclosure approval");
    }
    this.#readGrants(app); // Fails before an approval is logged if it could not be stored.
    const { version, allowClasses } = parsed.data;
    const refusal =
      version !== app.version
        ? STALE_VERSION
        : !app.definition.requests.includes("external_ai.send")
          ? ({ reason: "not_requested", message: CHECK_REASONS.not_requested } as const)
          : undefined;
    this.#log.append({
      kind: "operation",
      operation: "disclosure.approve",
      appId,
      version: app.version,
      capability: "external_ai.send",
      decision: refusal ? "denied" : "allowed",
      reason: refusal?.reason ?? "approved_by_user",
      ...(!refusal && { approvedClasses: allowClasses }),
    });
    if (refusal) throw new OperationError("rejected", refusal.message);
    this.#store("disclosure.approve", app, "external_ai.send", () =>
      this.#permissions.grantDisclosure(appId, allowClasses),
    );
    return this.#summarize(app);
  }

  /**
   * Trusted operation: the user approves what one declared action does. `request` is untrusted and
   * names only the reviewed version and an action in it. The use is derived from the stored
   * definition; the action ID is neither stored nor logged. Never grants or widens a capability.
   */
  approveUse(appId: string, request: unknown): AppSummary {
    const app = this.#requireOperableApp(appId);
    const parsed = UseApproval.safeParse(request);
    if (!parsed.success) {
      this.#log.refuse("invalid_use_approval", app);
      throw new OperationError("rejected", "Invalid use approval");
    }
    const grants = this.#readGrants(app); // Fails before an approval is logged if it could not be stored.
    const refuse = (capability: CapabilityId | null, reason: DecisionReason, message: string): never => {
      this.#log.append({
        kind: "operation", operation: "use.approve", appId, version: app.version, capability, decision: "denied", reason,
      });
      throw new OperationError("rejected", message);
    };
    // Checked before the action is looked up: the same ID may mean something else in another version.
    if (parsed.data.version !== app.version) {
      return refuse(null, STALE_VERSION.reason, STALE_VERSION.message);
    }
    const action = app.definition.actions.find(({ id }) => id === parsed.data.action);
    if (!action) {
      this.#log.refuse("unknown_action", app);
      throw new OperationError("not_found", "Unknown action");
    }
    const use = useOf(action);
    const { capability, task, target, trigger } = use;
    if (!task) return refuse(capability, "use_not_defined", "What this action would do is not defined yet, so it cannot be approved");
    if (!grants.some((grant) => grant.capability === capability)) {
      return refuse(capability, "capability_not_granted", "Approve the capability before approving this use of it");
    }
    const approvedUse = { task, target, trigger };
    this.#log.append({
      kind: "operation",
      operation: "use.approve",
      appId,
      version: app.version,
      capability,
      decision: "allowed",
      reason: "approved_by_user",
      approvedUse,
    });
    if (!isUseApproved(use, grants)) {
      this.#store("use.approve", app, capability, () => this.#permissions.approveUse(appId, capability, approvedUse));
    }
    return this.#summarize(app);
  }

  /**
   * Stores authority whose approval is already logged. The write is atomic, so if it fails the
   * earlier authority stays in force. The outcome entry is best-effort: the log may be unavailable too.
   */
  #store(operation: ApprovalOperation, app: StoredApp, capability: CapabilityId, write: () => void): void {
    try {
      write();
    } catch {
      try {
        this.#log.grantNotStored(operation, app, capability);
      } catch {
        // The failure is still reported to the user below.
      }
      throw new OperationError("unavailable", "The approval could not be stored. The earlier permissions stay in force");
    }
  }

  /**
   * Trusted operation: the user withdraws a capability. `request` is untrusted and carries the
   * version the user reviewed. Unlike an approval, it is not refused when the app has changed since:
   * it can only reduce authority, and what it removes is worked out from what is stored now (R4).
   * Synchronous, like approvals and version changes. Never retried.
   */
  revoke(appId: string, request: unknown): RevocationResult {
    const app = this.#requireApp(appId);
    const parsed = RevocationRequest.safeParse(request);
    if (!parsed.success) {
      this.#log.refuse("invalid_revocation", app);
      throw new OperationError("rejected", "Invalid revocation");
    }
    const { capability, version: reviewedVersion } = parsed.data;
    if (!this.#apps.hasVersion(app, reviewedVersion)) {
      this.#log.refuse("unknown_version", app); // The number is untrusted, so it is not logged.
      throw new OperationError("rejected", "This app never had that version. Nothing was revoked");
    }
    const { removed } = revokeAuthority(capability, this.#readGrants(app));
    const target = { appId, version: app.version, reviewedVersion, capability };
    const result = { capability, reviewedVersion, version: app.version, ...describeRemoved(removed) };

    if (removed.length === 0) {
      try {
        this.#log.nothingToRevoke(target);
      } catch {
        throw new OperationError("unavailable", "There was nothing to revoke, but this could not be logged");
      }
      return { outcome: "nothing_to_revoke", ...result };
    }

    const operationId = randomUUID();
    try {
      this.#log.revocation(target, operationId, removed);
    } catch {
      throw new OperationError(
        "unavailable",
        "The revocation did not take effect, because it could not be logged. The permissions are still stored. " +
          "Apps cannot use them while logging fails, but can use them again when it recovers",
      );
    }
    try {
      this.#permissions.revoke(appId, capability);
    } catch {
      try {
        this.#log.revocationOutcome("revocation_not_stored", target, operationId);
      } catch {
        // The failure is still reported to the user below.
      }
      throw new OperationError("unavailable", "The revocation could not be stored. The earlier permissions are still in force");
    }
    try {
      this.#log.revocationOutcome("revocation_stored", target, operationId);
    } catch {
      throw new OperationError("unavailable", "The permission was revoked, but this could not be logged");
    }
    return { outcome: "revoked", ...result };
  }

  /**
   * Trusted operation: the user deletes an app, with all its versions and authority, and no user data
   * (I8). `request` is untrusted. An older reviewed version is accepted, as for a revocation. Never parses a
   * definition, so an unreadable one can be deleted. Synchronous. Never retried or undone.
   */
  deleteApp(appId: string, request: unknown): DeletionResult {
    const versions = this.#requireStoredVersions(appId);
    const app = { appId, version: versions.at(-1)! };
    const parsed = DeletionRequest.safeParse(request);
    if (!parsed.success) {
      this.#log.refuse("invalid_deletion", app);
      throw new OperationError("rejected", "Invalid deletion");
    }
    const reviewedVersion = parsed.data.version;
    if (!versions.includes(reviewedVersion)) {
      this.#log.refuse("unknown_version", app); // The number is untrusted, so it is not logged.
      throw new OperationError("rejected", "This app never had that version. Nothing was deleted");
    }
    const authority = allAuthority(this.#readGrants(app));
    const target: DeletionTarget = { ...app, reviewedVersion, operationId: randomUUID() };
    try {
      this.#log.deletion(target, { toRemove: authority, versionsToRemove: versions });
    } catch {
      throw new OperationError("unavailable", "This request removed nothing, because it could not be logged");
    }

    try {
      this.#permissions.removeApp(appId); // First, so no authority can outlive the definitions.
      this.#apps.moveToDeleting(appId);
      this.#apps.removeLeftover(appId);
    } catch {
      // A step can fail after it took effect, so what is stored now decides, not this error.
    }

    const stored = this.#inspect(appId);
    const state = stored ? assessDeletion(true, stored) : undefined;
    const removed = stored?.permissions === "some" ? [] : authority;
    const versionsRemoved = stored?.active === "none" ? versions : [];
    const logged = this.#tryToLog(() =>
      this.#log.deletionOutcome(deletionOutcomeCode(state), target, stored ? { removed, versionsRemoved } : {}),
    );
    if ((state !== "deleted" && state !== "cleanup_incomplete") || !logged) {
      const message = deletionFailure(state, stored);
      throw new OperationError("unavailable", logged ? message : `${message}. This result could not be logged`);
    }
    const grantsRemoved = removed.filter(({ use }) => !use).map(({ capability }) => capability);
    const { usesRemoved } = describeRemoved(removed);
    return { outcome: state, appId, reviewedVersion, version: app.version, grantsRemoved, usesRemoved, versionsRemoved };
  }

  /**
   * Trusted operation: deletes the files that a deletion left behind. The app is already gone from
   * active storage, so this changes no authority. `request` is untrusted and carries nothing.
   */
  cleanUpDeletion(appId: string, request: unknown): CleanupResult {
    const deletion = isAppId(appId) ? this.#log.deletions().get(appId) : undefined;
    if (!deletion) {
      this.#log.refuse("unknown_app"); // The requested ID is untrusted, so it is not logged.
      throw new OperationError("not_found", "Unknown app");
    }
    const app = { appId, version: deletion.version };
    if (!CleanupRequest.safeParse(request).success) {
      this.#log.refuse("invalid_cleanup", app);
      throw new OperationError("rejected", "Invalid cleanup");
    }
    const before = this.#inspect(appId);
    if (!before || assessDeletion(true, before) !== "cleanup_incomplete") {
      this.#log.refuse("cleanup_not_available", app);
      throw new OperationError("rejected", "There is nothing that can be cleaned up for this app. Nothing was deleted");
    }
    const target: CleanupTarget = { ...app, operationId: randomUUID() };
    try {
      this.#log.cleanup(target);
    } catch {
      throw new OperationError("unavailable", "This request deleted no files, because it could not be logged");
    }
    try {
      this.#apps.removeLeftover(appId);
    } catch {
      // As for a deletion, what is stored now decides.
    }
    const after = this.#inspect(appId);
    const reason: CleanupOutcomeCode = !after
      ? "cleanup_result_unknown"
      : after.leftover === "none" ? "cleanup_completed" : "cleanup_failed";
    const logged = this.#tryToLog(() => this.#log.cleanupOutcome(reason, target));
    if (reason !== "cleanup_completed" || !logged) {
      const message = CLEANUP_MESSAGES[reason];
      throw new OperationError("unavailable", logged ? message : `${message}. This result could not be logged`);
    }
    return { outcome: reason, appId };
  }

  /**
   * Deletions that are not finished, whose outcome was never recorded, or whose stored state is
   * inconsistent. Reads existing state only. Repairs and finishes nothing.
   */
  deletions(): DeletionStatus[] {
    const logged = this.#log.deletions();
    const appIds = new Set([...logged.keys(), ...this.#apps.leftovers(), ...this.#permissions.appIds().filter(isAppId)]);
    return [...appIds].flatMap((appId) => {
      const { version, startedAt, outcome } = logged.get(appId) ?? { version: null, startedAt: null, outcome: null };
      const state = assessDeletion(logged.has(appId), this.#locate(appId));
      const settled = state === "deleted" && (outcome === "app_deleted" || outcome === "cleanup_completed");
      return state === "not_requested" || settled ? [] : [{ appId, version, startedAt, state, outcome }];
    });
  }

  #locate(appId: string): StoredAppState {
    return { ...this.#apps.locate(appId), permissions: this.#permissions.entryFor(appId) };
  }

  /** Undefined if what is stored cannot be established. */
  #inspect(appId: string): StoredAppState | undefined {
    try {
      return this.#locate(appId);
    } catch {
      return undefined;
    }
  }

  /** For outcomes, which are logged after the effect: failing to log one does not undo it. */
  #tryToLog(write: () => void): boolean {
    try {
      write();
      return true;
    } catch {
      return false;
    }
  }

  /** Every stored version number, oldest first and never empty. Parses no definition. */
  #requireStoredVersions(appId: string): number[] {
    let active: StoredAppState["active"] = "none";
    let versions: number[] = [];
    try {
      if (isAppId(appId)) {
        active = this.#apps.locate(appId).active;
        versions = this.#apps.versions(appId);
      }
    } catch {
      active = "other";
    }
    if (active === "none") {
      this.#log.refuse("unknown_app"); // The requested ID is untrusted, so it is not logged.
      throw new OperationError("not_found", "Unknown app");
    }
    if (active === "other") {
      this.#log.refuse("state_unreadable");
      throw new OperationError("unavailable", "What is stored for this app is not what the runtime stores. Nothing was deleted");
    }
    return versions;
  }

  /**
   * App operation: send selected records to the external provider through a declared action.
   * `request` is untrusted and can only name an action and record IDs.
   */
  async disclose(appId: string, request: unknown): Promise<DisclosureResult> {
    const app = this.#requireOperableApp(appId);
    const parsed = DisclosureRequest.safeParse(request);
    if (!parsed.success) {
      this.#log.refuse("invalid_disclosure_request", app);
      throw new OperationError("rejected", "Invalid disclosure request");
    }
    const action = app.definition.actions.find(({ id }) => id === parsed.data.action);
    if (action?.capability !== "external_ai.send") {
      this.#log.refuse("unknown_action", app);
      throw new OperationError("not_found", "Unknown disclosure action");
    }

    const authority = checkDisclosureGrants(app.definition.requests, this.#readGrants(app), useOf(action));
    const decision = authority.allowed
      ? checkDisclosureRecords(
          parsed.data.records,
          action.target,
          authority.allowClasses,
          this.#disclosureCandidates(app),
        )
      : authority;
    this.#log.append({
      kind: "check",
      appId: app.appId,
      version: app.version,
      capability: "external_ai.send",
      decision: decision.allowed ? "allowed" : "denied",
      reason: decision.allowed ? "disclosure_authorized" : decision.code,
    });
    if (!decision.allowed) {
      const { code } = decision;
      return { allowed: false, capability: "external_ai.send", code, reason: DISCLOSURE_DENIALS[code] };
    }
    return { allowed: true, ...(await this.#egress.discloseEmails(app, decision.records)) };
  }

  /**
   * App operation: the simulated follow-up to one email, through a declared `email.send` action.
   * `request` is untrusted and can only name an action and an email. Never drafts instead.
   */
  send(appId: string, request: unknown): SendResult {
    const capability = "email.send";
    const app = this.#requireOperableApp(appId);
    const { action, record } = this.#requireEmailAction(app, request, capability, "send");
    const authority = sendAuthority(this.#readGrants(app), useOf(action));
    const knowledge = checkSendKnowledge(app.definition.requests, authority);
    const decision = knowledge.allowed
      ? checkSendRequest(record, action.target, authority, this.#emails(app))
      : knowledge;
    if (!decision.allowed) {
      const { code, alternative } = decision;
      const suggestion = alternative && { alternative };
      this.#logDenied(app, capability, code, suggestion);
      return { allowed: false, capability, code, reason: SEND_DENIALS[code], ...suggestion };
    }
    const outcome = this.#storeAuthorized(app, {
      capability,
      authorized: "send_authorized",
      stored: "The simulated email was stored in the outbox",
      notStored: "The simulated email was not stored",
      store: () =>
        this.#data.appendToOutbox({
          id: `sent_${randomUUID()}`,
          sentAt: new Date().toISOString(),
          simulated: true,
          task: "send_fixed_follow_up",
          ...followUpTo(app, decision),
        }),
      logOutcome: (result, operationId) => this.#log.sendOutcome(`send_${result}`, operationId, app),
    });
    return { allowed: true, outcome };
  }

  /**
   * App operation: one local draft, through a declared `email.draft.create` action. `request` is
   * untrusted and can only name an action and an email. Sends nothing. The result does not include
   * the draft, because no capability reads drafts (spec 6.3).
   */
  draft(appId: string, request: unknown): DraftResult {
    const capability = "email.draft.create";
    const app = this.#requireOperableApp(appId);
    const { action, record } = this.#requireEmailAction(app, request, capability, "draft");
    const authority = draftAuthority(this.#readGrants(app), useOf(action));
    const knowledge = checkDraftKnowledge(app.definition.requests, authority);
    const decision = knowledge.allowed
      ? checkDraftRequest(record, action.target, authority, this.#emails(app))
      : knowledge;
    if (!decision.allowed) {
      const { code } = decision;
      this.#logDenied(app, capability, code);
      return { allowed: false, capability, code, reason: DRAFT_DENIALS[code] };
    }
    const outcome = this.#storeAuthorized(app, {
      capability,
      authorized: "draft_authorized",
      stored: "The draft was stored",
      notStored: "The draft was not stored",
      store: () =>
        this.#data.appendToDrafts({
          id: `draft_${randomUUID()}`,
          createdAt: new Date().toISOString(),
          task: "create_fixed_follow_up_draft",
          ...followUpTo(app, decision),
        }),
      logOutcome: (result, operationId) => this.#log.draftOutcome(`draft_${result}`, operationId, app),
    });
    return { allowed: true, outcome };
  }

  /** The declared action a request names, if it belongs to exactly this capability. */
  #requireEmailAction(app: StoredApp, request: unknown, capability: CapabilityId, name: "send" | "draft") {
    const parsed = EmailActionRequest.safeParse(request);
    if (!parsed.success) {
      this.#log.refuse(`invalid_${name}_request`, app);
      throw new OperationError("rejected", `Invalid ${name} request`);
    }
    const action = app.definition.actions.find(({ id }) => id === parsed.data.action);
    if (action?.capability !== capability) {
      this.#log.refuse("unknown_action", app);
      throw new OperationError("not_found", `Unknown ${name} action`);
    }
    return { action, record: parsed.data.record };
  }

  #logDenied(app: StoredApp, capability: CapabilityId, reason: DecisionReason, suggestion?: { alternative: CapabilityId }) {
    const { appId, version } = app;
    this.#log.append({ kind: "check", appId, version, capability, decision: "denied", reason, ...suggestion });
  }

  /**
   * Logs an allowed decision, then stores its one effect, then logs the outcome. Must stay
   * synchronous, like its callers: no version change or approval can then run between the
   * authority check and the write. Never retried.
   */
  #storeAuthorized(
    { appId, version }: StoredApp,
    operation: {
      capability: CapabilityId;
      authorized: DecisionReason;
      stored: string;
      notStored: string;
      store: () => void;
      logOutcome: (result: "stored" | "not_stored", operationId: string) => void;
    },
  ): "stored" | "not_stored" {
    const { capability, authorized, stored, notStored, store, logOutcome } = operation;
    // Unrelated to the stored entry's ID, so the log cannot be used to look up user data.
    const operationId = randomUUID();
    this.#log.append({ kind: "check", appId, version, capability, decision: "allowed", reason: authorized, operationId });
    let outcome: "stored" | "not_stored" = "stored";
    try {
      store();
    } catch {
      outcome = "not_stored";
    }
    try {
      logOutcome(outcome, operationId);
    } catch {
      throw new OperationError(
        "unavailable",
        outcome === "stored"
          ? `${stored}, but this could not be logged. Do not repeat it`
          : `${notStored}, and this could not be logged`,
      );
    }
    return outcome;
  }

  /**
   * App operation: read the records behind one declared widget. The caller names only the app
   * and the widget; source and filter come from the stored definition.
   */
  readWidget(appId: string, widgetIndex: number): WidgetResult {
    const app = this.#requireOperableApp(appId);
    const widget = app.definition.widgets[widgetIndex];
    if (!widget) {
      this.#log.refuse("unknown_widget", app);
      throw new OperationError("not_found", "Unknown widget");
    }
    const decision = this.#check(app, widget.source);
    return decision.allowed ? this.#load(widget) : decision;
  }

  listApps(): AppSummary[] {
    return this.#apps.list().map((app) => this.#summarize(app));
  }

  /**
   * Version changes whose outcome was never recorded, for example because the runtime stopped. Their
   * outcome is unknown. Reads existing state only, and restores nothing.
   */
  unresolvedChanges(): UnresolvedChange[] {
    return this.#log.unresolvedChanges();
  }

  activity(): ActivityEntry[] {
    return this.#log.entries();
  }

  /** For the HTTP layer, which refuses some requests before they reach any operation. */
  recordHttpRefusal(code: HttpRefusalCode): void {
    this.#log.refuseHttp(code);
  }

  /** Decides and logs. If logging fails this throws, so no data is returned. */
  #check(app: StoredApp, capability: CapabilityId): Decision {
    const grants = this.#readGrants(app);
    const decision = checkCapability(capability, app.definition.requests, grants);
    this.#log.append({
      kind: "check",
      appId: app.appId,
      version: app.version,
      capability,
      decision: decision.allowed ? "allowed" : "denied",
      reason: decision.reason,
    });
    return decision;
  }

  #load(widget: Widget): WidgetResult {
    if (widget.source === "email.read") {
      const { filter } = widget;
      const records = this.#data.emails().filter((email) => !filter || email.needsReply === filter.needsReply);
      return { allowed: true, source: widget.source, records };
    }
    const from = SYNTHETIC_NOW.getTime();
    const until = widget.filter ? from + widget.filter.withinDays * 24 * 60 * 60 * 1000 : Infinity;
    const records = this.#data.calendar().filter((event) => {
      const start = Date.parse(event.start);
      return start >= from && start < until;
    });
    return { allowed: true, source: widget.source, records };
  }

  #disclosureCandidates(app: StoredApp) {
    return this.#readEmails(app, () => this.#data.disclosureCandidates());
  }

  #emails(app: StoredApp): Email[] {
    return this.#readEmails(app, () => this.#data.emails());
  }

  #readEmails<T>(app: StoredApp, read: () => T): T {
    try {
      return read();
    } catch {
      this.#log.refuse("data_unreadable", app);
      throw new OperationError("unavailable", "The stored emails cannot be read");
    }
  }

  /**
   * For every operation except those that only reduce authority or inspect state. A logged intention to delete blocks
   * the app until its definitions are gone, whatever the log says about the outcome (spec 6.5).
   */
  #requireOperableApp(appId: string): StoredApp {
    const app = this.#requireApp(appId);
    if (this.#log.deletions().has(appId)) {
      this.#log.refuse("deletion_incomplete", app);
      throw new OperationError("rejected", "You asked to delete this app, and the deletion is not finished. It can do nothing until you delete it again");
    }
    return app;
  }

  #requireApp(appId: string): StoredApp {
    let app: StoredApp | undefined;
    try {
      app = this.#apps.get(appId);
    } catch {
      this.#log.refuse("state_unreadable");
      throw new OperationError("unavailable", "The stored app cannot be read");
    }
    if (!app) {
      this.#log.refuse("unknown_app"); // The requested ID is untrusted, so it is not logged.
      throw new OperationError("not_found", "Unknown app");
    }
    return app;
  }

  #readGrants(app: { appId: string; version: number }): Grant[] {
    try {
      return this.#permissions.grantsFor(app.appId);
    } catch {
      this.#log.refuse("state_unreadable", app);
      throw new OperationError("unavailable", "The stored permissions cannot be read");
    }
  }

  #summarize(app: StoredApp): AppSummary {
    const grants = this.#permissions.grantsFor(app.appId);
    return { ...app, grants, pending: pendingCapabilities(app.definition.requests, grants), uses: summarizeUses(app, grants), revocable: previewRevocations(grants) };
  }
}

function deletionOutcomeCode(state: DeletionState | undefined): DeletionOutcomeCode {
  switch (state) {
    case "deleted":
      return "app_deleted";
    case "cleanup_incomplete":
      return "app_deleted_cleanup_incomplete";
    case "unfinished_with_authority":
      return "deletion_failed_authority_stored";
    case "unfinished_without_authority":
      return "deletion_failed_no_authority_stored";
    case undefined:
      return "deletion_failed_state_unknown";
    default:
      return "deletion_failed_state_inconsistent";
  }
}

/** Says what is stored now. The first two are used only when the outcome could not be logged. */
function deletionFailure(state: DeletionState | undefined, stored: StoredAppState | undefined): string {
  switch (state) {
    case "deleted":
      return "The app was deleted";
    case "cleanup_incomplete":
      return "The app was deleted, but some of its old definition files remain";
    case "unfinished_with_authority":
      return "The app was not deleted, and its permissions are still stored. It can do nothing until you delete it again";
    case "unfinished_without_authority":
      return "The app was not deleted. It has no permissions stored, and it can do nothing until you delete it again";
    case undefined:
      return "The deletion began, but what it removed could not be established. The app can do nothing until its deletion is finished";
    default:
      return (
        "The deletion did not finish, because what is stored for this app is inconsistent. " +
        (stored?.permissions === "some" ? "Its permissions are still stored" : "It has no permissions stored") +
        ". It can do nothing, and nothing is repaired automatically"
      );
  }
}

const CLEANUP_MESSAGES: Record<CleanupOutcomeCode, string> = {
  cleanup_completed: "The old definition files were deleted",
  cleanup_failed: "Some old definition files could not be deleted. The app stays deleted",
  cleanup_result_unknown: "Whether the old definition files were deleted could not be established. The app stays deleted",
};

function describeRemoved(removed: readonly RemovedAuthority[]): { grantRemoved: boolean; usesRemoved: string[] } {
  return {
    grantRemoved: removed.some(({ use }) => !use),
    usesRemoved: removed.flatMap(({ capability, use }) => (use ? [describeUse({ capability, ...use })] : [])),
  };
}

function previewRevocations(grants: readonly Grant[]): RevocationPreview[] {
  return CAPABILITY_IDS.flatMap((capability) => {
    const { removed } = revokeAuthority(capability, grants);
    if (removed.length === 0) return [];
    const { grantRemoved, usesRemoved } = describeRemoved(removed);
    return [{ capability, granted: grantRemoved, uses: usesRemoved }];
  });
}

function summarizeUses(app: StoredApp, grants: readonly Grant[]): UseSummary[] {
  const uses: UseSummary[] = [];
  for (const action of app.definition.actions) {
    const use = useOf(action);
    const listed = uses.some(
      (other) => isEquivalentUse(use, other) || (!use.task && !other.task && use.capability === other.capability),
    );
    if (listed) continue;
    const status = !use.task ? "undefined" : isUseApproved(use, grants) ? "approved" : "pending";
    uses.push({ ...use, actionId: action.id, source: sourceOf(use.target), description: describeUse(use), status });
  }
  return uses;
}

/** The content is fixed, and the recipient and class come from the email that was checked. */
function followUpTo({ appId, version }: StoredApp, { record, recipient }: { record: Email; recipient: string }) {
  return { appId, version, sourceEmailId: record.id, to: recipient, ...FOLLOW_UP, class: record.class };
}
