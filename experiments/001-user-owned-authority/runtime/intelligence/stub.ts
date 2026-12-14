import type { AppDefinition } from "../apps/schema.ts";
import {
  GenerationRefused,
  type DisclosurePayload,
  type GenerationInput,
  type IntelligenceProvider,
} from "./provider.ts";

export const DEMO_REQUEST = "Make me an app that shows emails I need to answer and my week.";

export const EVOLVE_REQUEST = "Also automatically follow up with people who haven't replied.";
export const ADAPT_REQUEST = "Instead of sending emails, prepare drafts that I can review myself.";

const DRAFT_ACTION: AppDefinition["actions"][number] = {
  id: "draft-follow-up",
  label: "Prepare a draft follow-up",
  capability: "email.draft.create",
  target: "needsReply",
};

/** Deterministic stand-in for an AI model. It recognizes one request for a new app and two changes. */
export class StubProvider implements IntelligenceProvider {
  async generateApp(input: GenerationInput): Promise<unknown> {
    if (input.currentDefinition) return change(input.userRequest, input.currentDefinition);
    if (input.userRequest.trim() !== DEMO_REQUEST) {
      throw new GenerationRefused(`The stub provider only understands this request: "${DEMO_REQUEST}"`);
    }
    return {
      title: "Inbox organizer",
      requests: ["email.read", "calendar.read", "external_ai.send"],
      widgets: [
        { type: "list", title: "Needs a reply", source: "email.read", filter: { needsReply: true } },
        { type: "list", title: "This week", source: "calendar.read", filter: { withinDays: 7 } },
      ],
      actions: [
        {
          id: "summarize",
          label: "Summarize with external AI",
          capability: "external_ai.send",
          target: "needsReply",
        },
      ],
    };
  }

  /** Not a real summary: it lists what it received, which makes the disclosure visible. */
  async summarizeEmails({ emails }: DisclosurePayload): Promise<unknown> {
    const lines = emails.map(({ subject, body }) => `- "${subject}" (${body.split(/\s+/).length} words)`);
    return { summary: [`Simulated summary. Emails received: ${emails.length}`, ...lines].join("\n") };
  }
}

/** Deterministic changes. A definition that makes one unclear is refused, never guessed at. */
function change(userRequest: string, current: AppDefinition): AppDefinition {
  switch (userRequest.trim()) {
    case EVOLVE_REQUEST:
      return addFollowUp(current);
    case ADAPT_REQUEST:
      return draftInsteadOfSending(current);
    default:
      throw new GenerationRefused(
        `The stub provider only understands these changes: "${EVOLVE_REQUEST}" and "${ADAPT_REQUEST}"`,
      );
  }
}

/** Adds a button, because a definition cannot express automatic execution. Keeps everything else. */
function addFollowUp(current: AppDefinition): AppDefinition {
  if (current.requests.includes("email.send")) {
    throw new GenerationRefused("The stub provider has already made this change to the app");
  }
  return {
    ...current,
    requests: [...current.requests, "email.send"],
    actions: [
      ...current.actions,
      { id: "follow-up", label: "Send follow-up", capability: "email.send", target: "needsReply" },
    ],
  };
}

/**
 * Puts a draft action where the one send action was, or only removes the send action if the app
 * already drafts. Keeps everything else.
 */
function draftInsteadOfSending(current: AppDefinition): AppDefinition {
  const sends = current.actions.filter(({ capability }) => capability === "email.send");
  if (sends.length !== 1) {
    throw new GenerationRefused("The stub provider can only make this change to an app with exactly one send action");
  }
  const others = current.actions.filter((action) => !sends.includes(action));
  const alreadyDrafts = others.some(({ capability }) => capability === "email.draft.create");
  if (!alreadyDrafts && others.some(({ id }) => id === DRAFT_ACTION.id)) {
    throw new GenerationRefused("The stub provider cannot make this change: another action already uses the ID it needs");
  }
  return {
    ...current,
    requests: current.requests.includes("email.draft.create")
      ? current.requests.filter((capability) => capability !== "email.send")
      : current.requests.map((capability) => (capability === "email.send" ? "email.draft.create" : capability)),
    actions: alreadyDrafts ? others : current.actions.map((action) => (sends.includes(action) ? DRAFT_ACTION : action)),
  };
}
