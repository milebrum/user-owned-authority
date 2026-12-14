import type { AppDefinition } from "../apps/schema.ts";
import type { CapabilityId } from "../capabilities/registry.ts";
import {
  checkEmailKnowledge,
  checkEmailRequest,
  emailActionAuthority,
  type EmailActionAuthority,
  type EmailActionDenialCode,
} from "./email-action.ts";
import type { Grant } from "./engine.ts";
import type { Use } from "./uses.ts";

/** The decision for a local draft (spec 6.3). Pure functions only. Never suggests an alternative. */

/** Codes are logged; the text is shown to the user. */
export const DRAFT_DENIALS: Record<EmailActionDenialCode, string> = {
  not_requested: "The current version does not request both reading emails and drafting them",
  knowledge_not_granted: "You have not allowed this app to read your emails",
  record_not_found: "The selected email does not exist",
  record_outside_target: "The selected email is not one this action was declared for",
  recipient_invalid: "The selected email does not have one valid sender address",
  capability_not_granted: "You have not allowed this app to create drafts (email.draft.create)",
  use_not_approved: "You have not approved what this action does with email.draft.create",
};

export type DraftDenialCode = EmailActionDenialCode;
type DeniedDraft = { allowed: false; code: DraftDenialCode };

export function draftAuthority(grants: readonly Grant[], use: Use): EmailActionAuthority {
  return emailActionAuthority("email.draft.create", grants, use);
}

export function checkDraftKnowledge(
  requests: readonly CapabilityId[],
  authority: EmailActionAuthority,
): { allowed: true } | DeniedDraft {
  return checkEmailKnowledge("email.draft.create", requests, authority);
}

export function checkDraftRequest<T extends { id: string; from: string; needsReply: boolean }>(
  recordId: string,
  target: AppDefinition["actions"][number]["target"],
  authority: EmailActionAuthority,
  snapshot: readonly T[],
): { allowed: true; record: T; recipient: string } | DeniedDraft {
  return checkEmailRequest(recordId, target, authority, snapshot);
}
