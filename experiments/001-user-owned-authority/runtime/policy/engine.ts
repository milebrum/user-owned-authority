import type { AppDefinition } from "../apps/schema.ts";
import { CAPABILITIES, type CapabilityId } from "../capabilities/registry.ts";
import type { DataClass } from "../data/classes.ts";
import { isEquivalentUse, sourceOf, useOf, type Use, type UseIdentity } from "./uses.ts";

/** Pure functions only: no I/O, no clock, no model calls. */

export interface ApprovedUse extends UseIdentity {
  approvedAt: string;
}

export interface Grant {
  capability: CapabilityId;
  grantedAt: string;
  /** Disclosure grants only: the classes that may leave. Absent means none. */
  allowClasses?: DataClass[] | undefined;
  /** Action and Disclosure grants only: the uses the user approved. Absent means none. */
  approvedUses?: ApprovedUse[] | undefined;
}

/** Every reason a capability check can give. Fixed, because reasons are logged. */
export const CHECK_REASONS = {
  granted: "Granted by the user",
  not_requested: "The current version does not request this capability",
  not_granted: "The user has not granted this capability",
  use_needed: "Actions and disclosures also need an approved use, which this check does not cover",
} as const;

type CheckReason = (typeof CHECK_REASONS)[keyof typeof CHECK_REASONS];

export type Decision =
  | { allowed: true; capability: CapabilityId; reason: CheckReason }
  | { allowed: false; capability: CapabilityId; reason: CheckReason };

/**
 * Default deny: allowed only if the current version requests it and the user granted it.
 * Allows Knowledge only. Actions and disclosures also need an approved use (R1), and disclosure
 * depends on the records: see the two disclosure checks below, and send.ts for sending. Suggests no
 * alternative: only a send request that is otherwise valid gets one (R5).
 */
export function checkCapability(
  capability: CapabilityId,
  requests: readonly CapabilityId[],
  grants: readonly Grant[],
): Decision {
  if (!requests.includes(capability)) {
    return deny(capability, CHECK_REASONS.not_requested);
  }
  if (!grants.some((grant) => grant.capability === capability)) {
    return deny(capability, CHECK_REASONS.not_granted);
  }
  if (CAPABILITIES[capability].dimension !== "Knowledge") {
    return deny(capability, CHECK_REASONS.use_needed);
  }
  return { allowed: true, capability, reason: CHECK_REASONS.granted };
}

function deny(capability: CapabilityId, reason: CheckReason): Decision {
  return { allowed: false, capability, reason };
}

/** Why a disclosure was denied. Codes are logged; the text is shown to the user. */
export const DISCLOSURE_DENIALS = {
  not_requested: "The current version does not request both reading emails and external disclosure",
  knowledge_not_granted: "You have not allowed this app to read your emails",
  disclosure_not_granted: "You have not allowed this app to send anything to an external provider",
  use_not_approved: "You have not approved what this action does with external disclosure",
  record_not_found: "A selected email does not exist",
  record_outside_target: "A selected email is not one this action was declared for",
  record_unclassified: "A selected email has no valid data class, so it can never be sent",
  class_not_allowed: "A selected email has a data class you have not approved for external disclosure",
} as const;

export type DisclosureDenialCode = keyof typeof DISCLOSURE_DENIALS;
type DeniedDisclosure = { allowed: false; code: DisclosureDenialCode };

/**
 * First disclosure check, before any record is loaded. Knowledge, disclosure and the use are
 * independent: each must be authorized, and none implies another (R1, R8). The knowledge check
 * does not rely on the definition rule that also requires `email.read` (spec 5).
 */
export function checkDisclosureGrants(
  requests: readonly CapabilityId[],
  grants: readonly Grant[],
  use: Use,
): { allowed: true; allowClasses: readonly DataClass[] } | DeniedDisclosure {
  if (!requests.includes("external_ai.send") || !requests.includes("email.read")) {
    return { allowed: false, code: "not_requested" };
  }
  if (!grants.some((grant) => grant.capability === "email.read")) {
    return { allowed: false, code: "knowledge_not_granted" };
  }
  const allowClasses = grants.find((grant) => grant.capability === "external_ai.send")?.allowClasses;
  if (!allowClasses?.length) return { allowed: false, code: "disclosure_not_granted" };
  if (!isUseApproved(use, grants)) return { allowed: false, code: "use_not_approved" };
  return { allowed: true, allowClasses };
}

/** Approvals count only within the grant that holds them. */
export function isUseApproved(use: Use, grants: readonly Grant[]): boolean {
  return grants.some(
    ({ capability, approvedUses }) =>
      approvedUses?.some((approved) => isEquivalentUse(use, { ...approved, capability })) ?? false,
  );
}

interface DisclosureCandidate {
  id: string;
  needsReply: boolean;
  class?: DataClass | undefined;
}

/**
 * Second disclosure check: all or nothing (R6). Returns the very records it checked, so the
 * payload is built from the same snapshot.
 */
export function checkDisclosureRecords<T extends DisclosureCandidate>(
  recordIds: readonly string[],
  target: AppDefinition["actions"][number]["target"],
  allowClasses: readonly DataClass[],
  snapshot: readonly T[],
): { allowed: true; records: T[] } | DeniedDisclosure {
  const records: T[] = [];
  for (const id of recordIds) {
    const [record, ...others] = snapshot.filter((candidate) => candidate.id === id);
    // An ID shared by several records is ambiguous, so it identifies none of them.
    if (!record || others.length > 0) return { allowed: false, code: "record_not_found" };
    if (!(target === "needsReply" && record.needsReply)) return { allowed: false, code: "record_outside_target" };
    if (!record.class) return { allowed: false, code: "record_unclassified" };
    if (!allowClasses.includes(record.class)) return { allowed: false, code: "class_not_allowed" };
    records.push(record);
  }
  return { allowed: true, records };
}

/** Requested by the current version but not granted. */
export function pendingCapabilities(
  requests: readonly CapabilityId[],
  grants: readonly Grant[],
): CapabilityId[] {
  return requests.filter((capability) => !grants.some((grant) => grant.capability === capability));
}

/** Authority that a new version or a revocation removes: a whole grant, or one approved use. */
export interface RemovedAuthority {
  capability: CapabilityId;
  use?: UseIdentity;
}

/**
 * R3: the authority that survives a new version. A grant stays only while its capability is
 * requested, and an approved use only while an equivalent one is declared. Reintroducing either
 * requires fresh approval. This can only remove authority, and leaves the rest as it was.
 */
export function retainAuthority(
  { requests, actions }: Pick<AppDefinition, "requests" | "actions">,
  grants: readonly Grant[],
): { retained: Grant[]; removed: RemovedAuthority[] } {
  const declared = actions.map(useOf);
  const retained: Grant[] = [];
  const removed: RemovedAuthority[] = [];
  for (const grant of grants) {
    const { capability, approvedUses = [], ...policy } = grant;
    const requested = requests.includes(capability);
    const kept = approvedUses.filter(
      (approved) => requested && declared.some((use) => isEquivalentUse(use, { ...approved, capability })),
    );
    for (const approved of approvedUses) {
      const { task, target, trigger } = approved;
      if (!kept.includes(approved)) removed.push({ capability, use: { task, target, trigger } });
    }
    if (requested) retained.push({ capability, ...policy, ...(kept.length > 0 && { approvedUses: kept }) });
    else removed.push({ capability });
  }
  return { retained, removed };
}

/** Everything an app holds: each grant, followed by its approved uses. */
export function allAuthority(grants: readonly Grant[]): RemovedAuthority[] {
  return grants.flatMap(({ capability, approvedUses = [] }) => [
    { capability },
    ...approvedUses.map(({ task, target, trigger }) => ({ capability, use: { task, target, trigger } })),
  ]);
}

/**
 * R4: the authority that survives revoking a capability. Its grant goes, with its policy and uses,
 * and so does every approved use of records that the capability reads, in any grant and whether or
 * not the capability itself is granted. Decided from stored authority alone, never from a
 * definition. This can only remove authority, and leaves the rest as it was.
 */
export function revokeAuthority(
  revoked: CapabilityId,
  grants: readonly Grant[],
): { retained: Grant[]; removed: RemovedAuthority[] } {
  const retained: Grant[] = [];
  const removed: RemovedAuthority[] = [];
  for (const grant of grants) {
    const { capability, approvedUses = [], ...policy } = grant;
    const kept = approvedUses.filter(({ target }) => capability !== revoked && sourceOf(target) !== revoked);
    for (const approved of approvedUses) {
      const { task, target, trigger } = approved;
      if (!kept.includes(approved)) removed.push({ capability, use: { task, target, trigger } });
    }
    if (capability === revoked) removed.push({ capability });
    else retained.push({ capability, ...policy, ...(kept.length > 0 && { approvedUses: kept }) });
  }
  return { retained, removed };
}
