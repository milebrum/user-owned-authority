import { z } from "zod";
import type { ActivityLog, ProviderEventCode } from "../activity/log.ts";
import { APP_DEFINITION_JSON_SCHEMA } from "../apps/schema.ts";
import type { StoredApp } from "../apps/store.ts";
import { CAPABILITIES } from "../capabilities/registry.ts";
import type { IntelligenceProvider } from "../intelligence/provider.ts";

/** Plain text only: no control characters except line breaks and tabs, and no text-direction overrides. */
const UNSAFE_TEXT = /(?![\n\r\t])[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;

const SummaryResponse = z.strictObject({
  summary: z.string().trim().min(1).max(4000).refine((text) => !UNSAFE_TEXT.test(text)),
});

export type DisclosureOutcome =
  | { outcome: "succeeded"; summary: string }
  | { outcome: Extract<ProviderEventCode, "provider_failed" | "provider_response_invalid"> };

/** The only module that may call a provider or contact an external service. */
export class EgressGateway {
  readonly #provider: IntelligenceProvider;
  readonly #log: ActivityLog;

  constructor(provider: IntelligenceProvider, log: ActivityLog) {
    this.#provider = provider;
    this.#log = log;
  }

  /**
   * User-initiated generation or modification (I3). Accepting only the request text and the app
   * being modified, and building the payload here, means no caller can attach stored records.
   * Logged before anything leaves.
   */
  async requestApp(userRequest: string, current?: StoredApp): Promise<unknown> {
    this.#log.append({
      kind: "operation",
      operation: "app.generate",
      appId: current?.appId ?? null,
      version: current?.version ?? null,
      capability: null,
      decision: "allowed",
      reason: current
        ? "User-initiated modification; current definition attached, no stored records"
        : "User-initiated generation; no stored records attached",
    });
    return this.#provider.generateApp({
      userRequest,
      definitionSchema: structuredClone(APP_DEFINITION_JSON_SCHEMA),
      capabilityCatalog: structuredClone(CAPABILITIES),
      ...(current && { currentDefinition: structuredClone(current.definition) }),
    });
  }

  /**
   * Sends records that the runtime has already authorized, with the decision logged. The payload
   * is built here, field by field, so nothing else about a record or the app can leave (R6).
   * If a log entry cannot be written this throws: before the call nothing is sent, and after it
   * the response is withheld.
   */
  async discloseEmails(
    app: { appId: string; version: number },
    records: readonly { subject: string; body: string }[],
  ): Promise<DisclosureOutcome> {
    const emails = records.map(({ subject, body }) => ({ subject, body }));
    this.#log.providerEvent("provider_invoked", app);
    let response: unknown;
    try {
      response = await this.#provider.summarizeEmails({ task: "summarize_emails", emails });
    } catch {
      // The provider's error is untrusted text, so it is neither logged nor returned.
      this.#log.providerEvent("provider_failed", app);
      return { outcome: "provider_failed" };
    }
    const parsed = SummaryResponse.safeParse(response);
    if (!parsed.success) {
      this.#log.providerEvent("provider_response_invalid", app);
      return { outcome: "provider_response_invalid" };
    }
    this.#log.providerEvent("provider_succeeded", app);
    return { outcome: "succeeded", summary: parsed.data.summary };
  }
}
