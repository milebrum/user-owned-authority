import type { AppDefinition } from "../apps/schema.ts";
import type { Capability, CapabilityId } from "../capabilities/registry.ts";

/** Everything a generator may receive (I3). There is no field for stored records. */
export interface GenerationInput {
  userRequest: string;
  definitionSchema: unknown;
  capabilityCatalog: Record<CapabilityId, Capability>;
  /** Modifications only: the app's current validated definition, without its ID, version or grants. */
  currentDefinition?: AppDefinition;
}

/** Everything a disclosure may contain (R6). There is no field for a sender, date, ID, class or label. */
export interface DisclosurePayload {
  task: "summarize_emails";
  emails: { subject: string; body: string }[];
}

export interface IntelligenceProvider {
  /** The result is untrusted and must be validated by the caller. */
  generateApp(input: GenerationInput): Promise<unknown>;
  /** The result is untrusted and must be validated by the caller. */
  summarizeEmails(payload: DisclosurePayload): Promise<unknown>;
}

/**
 * The provider worked and intentionally declined the request. Any other error is a failure.
 * The message is written by our adapter, so it is safe to show to the user. It is not logged.
 */
export class GenerationRefused extends Error {}
