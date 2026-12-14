import { FOLLOW_UP } from "../actions/follow-up.ts";
import type { AppDefinition } from "../apps/schema.ts";
import type { CapabilityId } from "../capabilities/registry.ts";

/**
 * A use is what an Action or Disclosure capability is exercised for (spec 6.1). Pure functions only.
 * Its identity is what the runtime enforces, never a generated ID, label or title.
 */

/** A task name stands for fixed behavior. If that behavior changes materially, it needs a new name. */
export const TASKS = ["summarize_emails", "send_fixed_follow_up", "create_fixed_follow_up_draft"] as const;
export const TARGETS = ["needsReply"] as const;
export const TRIGGERS = ["manual"] as const;

/** The identity of a use within its capability. These are the only values that are stored or logged. */
export interface UseIdentity {
  task: (typeof TASKS)[number];
  target: (typeof TARGETS)[number];
  trigger: (typeof TRIGGERS)[number];
}

export interface Use extends Omit<UseIdentity, "task"> {
  capability: CapabilityId;
  /** Undefined while the runtime defines no behavior for the capability: such a use cannot be approved. */
  task: UseIdentity["task"] | undefined;
}

/** The Knowledge capability that covers the records of each target. Every target must have one. */
const TARGET_SOURCES: Record<UseIdentity["target"], CapabilityId> = { needsReply: "email.read" };

export function sourceOf(target: UseIdentity["target"]): CapabilityId {
  return TARGET_SOURCES[target];
}

const CAPABILITY_TASKS: Partial<Record<CapabilityId, UseIdentity["task"]>> = {
  "external_ai.send": "summarize_emails",
  "email.send": "send_fixed_follow_up",
  "email.draft.create": "create_fixed_follow_up_draft",
};

/**
 * What the runtime does for each capability. Undefined for one whose behavior is not defined: its
 * uses can then be neither approved nor exercised. Today that is only the Knowledge capabilities.
 */
export function taskOf(capability: CapabilityId): UseIdentity["task"] | undefined {
  return CAPABILITY_TASKS[capability];
}

/** Every action is a button in the trusted renderer, so the trigger is always manual. */
export function useOf({ capability, target }: AppDefinition["actions"][number]): Use {
  return { capability, task: taskOf(capability), target, trigger: "manual" };
}

interface Semantics {
  capability: string;
  task: string | undefined;
  target: string;
  trigger: string;
}

/** Every field must be equal. Without a defined task, equivalence cannot be established. */
export function isEquivalentUse(a: Semantics, b: Semantics): boolean {
  return (
    a.task !== undefined &&
    a.capability === b.capability &&
    a.task === b.task &&
    a.target === b.target &&
    a.trigger === b.trigger
  );
}

const DESCRIPTIONS: Record<UseIdentity["task"], string> = {
  summarize_emails:
    "Summarize emails: sends the subject and full text of the emails you pick, among those that need a reply, to the external provider. Started manually, with a button.",
  send_fixed_follow_up:
    "Send a fixed follow-up (simulated): for the one email you pick, among those that need a reply, adds one entry to the simulated outbox on this computer, addressed to that email's sender. " +
    `The app cannot choose the recipient, subject or text. Subject: "${FOLLOW_UP.subject}" Text: "${FOLLOW_UP.body}" ` +
    "No real email is sent. Started manually, with a button.",
  create_fixed_follow_up_draft:
    "Create a fixed follow-up draft: for the one email you pick, among those that need a reply, adds one entry to the drafts on this computer, addressed to that email's sender. " +
    `The app cannot choose the recipient, subject or text, and cannot read your drafts. Subject: "${FOLLOW_UP.subject}" Text: "${FOLLOW_UP.body}" ` +
    "Nothing is sent. Started manually, with a button.",
};

/** Trusted text for the shell. It must match what the runtime enforces. */
export function describeUse({ task }: Use): string {
  return task
    ? DESCRIPTIONS[task]
    : "Something about an email that needs a reply. This build does not define what it would do, so it cannot be approved or used.";
}
