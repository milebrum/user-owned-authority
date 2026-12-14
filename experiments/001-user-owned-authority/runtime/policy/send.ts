import type { AppDefinition } from "../apps/schema.ts";
import { CAPABILITIES, type CapabilityId } from "../capabilities/registry.ts";
import {
  checkEmailKnowledge,
  checkEmailRequest,
  emailActionAuthority,
  type EmailActionAuthority,
  type EmailActionDenialCode,
} from "./email-action.ts";
import type { Grant } from "./engine.ts";
import type { Use } from "./uses.ts";

/** The decision for a simulated send (spec 6.2). Pure functions only. */

/** Codes are logged; the text is shown to the user. */
export const SEND_DENIALS: Record<EmailActionDenialCode, string> = {
  not_requested: "The current version does not request both reading emails and sending them",
  knowledge_not_granted: "You have not allowed this app to read your emails",
  record_not_found: "The selected email does not exist",
  record_outside_target: "The selected email is not one this action was declared for",
  recipient_invalid: "The selected email does not have one valid sender address",
  capability_not_granted: "You have not allowed this app to send emails (email.send)",
  use_not_approved: "You have not approved what this action does with email.send",
};

export type SendDenialCode = EmailActionDenialCode;
export type SendAuthority = EmailActionAuthority;
export type DeniedSend = { allowed: false; code: SendDenialCode; alternative?: CapabilityId };

export function sendAuthority(grants: readonly Grant[], use: Use): SendAuthority {
  return emailActionAuthority("email.send", grants, use);
}

export function checkSendKnowledge(
  requests: readonly CapabilityId[],
  authority: SendAuthority,
): { allowed: true } | DeniedSend {
  return checkEmailKnowledge("email.send", requests, authority);
}

/** Only here is an alternative suggested, and only when sending itself is what is not authorized (R5). */
export function checkSendRequest<T extends { id: string; from: string; needsReply: boolean }>(
  recordId: string,
  target: AppDefinition["actions"][number]["target"],
  authority: SendAuthority,
  snapshot: readonly T[],
): { allowed: true; record: T; recipient: string } | DeniedSend {
  const decision = checkEmailRequest(recordId, target, authority, snapshot);
  if (decision.allowed) return decision;
  const unauthorized = decision.code === "capability_not_granted" || decision.code === "use_not_approved";
  const { alternative } = CAPABILITIES["email.send"];
  // A suggestion only: it grants nothing, and the app may not even request it.
  return { ...decision, ...(unauthorized && alternative && { alternative }) };
}
