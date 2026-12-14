/** The only operations that exist. Descriptions are trusted text, shown by the shell. */

export const CAPABILITY_IDS = [
  "email.read",
  "calendar.read",
  "email.draft.create",
  "email.send",
  "external_ai.send",
] as const;

export type CapabilityId = (typeof CAPABILITY_IDS)[number];
export type Dimension = "Knowledge" | "Action" | "Disclosure";

export interface Capability {
  dimension: Dimension;
  description: string;
  alternative?: CapabilityId;
}

export const CAPABILITIES: Record<CapabilityId, Capability> = {
  "email.read": { dimension: "Knowledge", description: "Read your emails" },
  "calendar.read": { dimension: "Knowledge", description: "Read your calendar events" },
  "email.draft.create": {
    dimension: "Action",
    description: "Write a draft email that stays on this computer",
  },
  "email.send": {
    dimension: "Action",
    description: "Send an email (simulated)",
    alternative: "email.draft.create",
  },
  "external_ai.send": {
    dimension: "Disclosure",
    description: "Send selected records to the external intelligence provider",
  },
};
