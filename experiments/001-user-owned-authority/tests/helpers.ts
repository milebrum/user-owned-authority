import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import type { DisclosurePayload, GenerationInput, IntelligenceProvider } from "../runtime/intelligence/provider.ts";
import { StubProvider } from "../runtime/intelligence/stub.ts";
import { Runtime } from "../runtime/runtime.ts";

/** Read-only for tests: copy it to a temporary folder before using it. */
export const COMMITTED_FIXTURES = join(import.meta.dirname, "../fixtures");

/** A runtime over a private temporary copy of the fixtures and an empty state directory. */
export function createTestRuntime(provider: IntelligenceProvider = new StubProvider()) {
  const root = mkdtempSync(join(tmpdir(), "milena-os-test-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const stateDir = join(root, "state");
  cpSync(COMMITTED_FIXTURES, dataDir, { recursive: true });
  return { runtime: new Runtime({ dataDir, stateDir, provider }), dataDir, stateDir };
}

/** Returns a fixed definition and records every input it receives. */
export class SpyProvider implements IntelligenceProvider {
  readonly inputs: GenerationInput[] = [];
  readonly #output: unknown;

  constructor(output: unknown) {
    this.#output = output;
  }

  async generateApp(input: GenerationInput): Promise<unknown> {
    this.inputs.push(input);
    return this.#output;
  }

  async summarizeEmails(): Promise<unknown> {
    throw new Error("Not expected in this test");
  }
}

/** Generates like the stub unless `generate` is set, and records every generation input and
 * disclosure payload before answering. */
export class DisclosureSpy extends StubProvider {
  readonly payloads: DisclosurePayload[] = [];
  readonly inputs: GenerationInput[] = [];
  /** Replaces the stub's generation, for definitions that the stub never produces. */
  generate: ((input: GenerationInput) => unknown) | undefined;
  readonly #respond: () => unknown;

  constructor(respond: () => unknown = () => ({ summary: "A summary" })) {
    super();
    this.#respond = respond;
  }

  override async generateApp(input: GenerationInput): Promise<unknown> {
    this.inputs.push(input);
    return this.generate ? this.generate(input) : super.generateApp(input);
  }

  override async summarizeEmails(payload: DisclosurePayload): Promise<unknown> {
    this.payloads.push(payload);
    return this.#respond();
  }
}

export function validDefinition() {
  return {
    title: "Inbox organizer",
    requests: ["email.read", "calendar.read", "external_ai.send"],
    widgets: [
      { type: "list", title: "Needs a reply", source: "email.read", filter: { needsReply: true } },
      { type: "list", title: "This week", source: "calendar.read", filter: { withinDays: 7 } },
    ],
    actions: [
      { id: "summarize", label: "Summarize", capability: "external_ai.send", target: "needsReply" },
    ],
  };
}
