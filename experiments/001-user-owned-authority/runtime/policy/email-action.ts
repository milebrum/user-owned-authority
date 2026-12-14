import { recipientOf } from "../actions/follow-up.ts";
import type { AppDefinition } from "../apps/schema.ts";
import type { CapabilityId } from "../capabilities/registry.ts";
import { isUseApproved, type Grant } from "./engine.ts";
import type { Use } from "./uses.ts";

/**
 * The checks that sending and drafting have in common (spec 6.2 and 6.3). Pure functions only.
 * Each caller names its own capability, and nothing here lets one count for the other.
 */

export type EmailActionDenialCode =
  | "not_requested"
  | "knowledge_not_granted"
  | "record_not_found"
  | "record_outside_target"
  | "recipient_invalid"
  | "capability_not_granted"
  | "use_not_approved";

type Denied = { allowed: false; code: EmailActionDenialCode };

/**
 * Three separate facts, so that no check can stand in for another. In stored state `use` implies
 * `capability`, because a use is kept inside its grant.
 */
export interface EmailActionAuthority {
  knowledge: boolean;
  capability: boolean;
  use: boolean;
}

export function emailActionAuthority(
  capability: "email.send" | "email.draft.create",
  grants: readonly Grant[],
  use: Use,
): EmailActionAuthority {
  const granted = (id: CapabilityId) => grants.some((grant) => grant.capability === id);
  return {
    knowledge: granted("email.read"),
    capability: granted(capability),
    use: use.capability === capability && isUseApproved(use, grants),
  };
}

/** First check. No email may be loaded unless it passes (R8). */
export function checkEmailKnowledge(
  capability: "email.send" | "email.draft.create",
  requests: readonly CapabilityId[],
  authority: EmailActionAuthority,
): { allowed: true } | Denied {
  if (!requests.includes("email.read") || !requests.includes(capability)) {
    return { allowed: false, code: "not_requested" };
  }
  return authority.knowledge ? { allowed: true } : { allowed: false, code: "knowledge_not_granted" };
}

/**
 * Second check. Unlike disclosure, the email comes before the capability and the use, so that an
 * alternative can be limited to requests that are otherwise valid (R5). This tells the app nothing
 * new, because the read grant already covers every email.
 */
export function checkEmailRequest<T extends { id: string; from: string; needsReply: boolean }>(
  recordId: string,
  target: AppDefinition["actions"][number]["target"],
  authority: EmailActionAuthority,
  snapshot: readonly T[],
): { allowed: true; record: T; recipient: string } | Denied {
  const [record, ...others] = snapshot.filter((candidate) => candidate.id === recordId);
  // An ID shared by several records is ambiguous, so it identifies none of them.
  if (!record || others.length > 0) return { allowed: false, code: "record_not_found" };
  if (!(target === "needsReply" && record.needsReply)) return { allowed: false, code: "record_outside_target" };
  const recipient = recipientOf(record.from);
  if (!recipient) return { allowed: false, code: "recipient_invalid" };
  if (!authority.capability) return { allowed: false, code: "capability_not_granted" };
  if (!authority.use) return { allowed: false, code: "use_not_approved" };
  return { allowed: true, record, recipient };
}
