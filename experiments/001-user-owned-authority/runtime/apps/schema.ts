import { z } from "zod";
import { CAPABILITY_IDS } from "../capabilities/registry.ts";

/**
 * Generated application definition. Strict at every level: unknown fields are rejected,
 * which covers identity (`appId`, `version`) and classification (`class`) fields.
 * Titles and labels are untrusted plain text.
 */

const text = z.string().trim().min(1).max(120);

const EmailList = z.strictObject({
  type: z.literal("list"),
  title: text,
  source: z.literal("email.read"),
  filter: z.strictObject({ needsReply: z.boolean() }).optional(),
});

const CalendarList = z.strictObject({
  type: z.literal("list"),
  title: text,
  source: z.literal("calendar.read"),
  filter: z.strictObject({ withinDays: z.int().min(1).max(31) }).optional(),
});

const Action = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  label: text,
  capability: z.enum(["email.draft.create", "email.send", "external_ai.send"]),
  target: z.enum(["needsReply"]),
});

const Structure = z.strictObject({
  title: text,
  requests: z
    .array(z.enum(CAPABILITY_IDS))
    .max(CAPABILITY_IDS.length),
  widgets: z.array(z.discriminatedUnion("source", [EmailList, CalendarList])).min(1).max(10),
  actions: z.array(Action).max(10),
});

export const AppDefinition = Structure.superRefine((definition, context) => {
  const requested = new Set<string>(definition.requests);
  if (requested.size !== definition.requests.length) {
    context.addIssue({ code: "custom", path: ["requests"], message: "Duplicate request" });
  }
  definition.widgets.forEach((widget, index) => {
    if (!requested.has(widget.source)) {
      context.addIssue({ code: "custom", path: ["widgets", index, "source"], message: "Source is not in requests" });
    }
  });
  const ids = new Set<string>();
  definition.actions.forEach((action, index) => {
    if (!requested.has(action.capability)) {
      context.addIssue({ code: "custom", path: ["actions", index, "capability"], message: "Capability is not in requests" });
    }
    // Supplements R8, which the policy engine enforces on its own. `needsReply` is about emails.
    if (action.target === "needsReply" && !requested.has("email.read")) {
      context.addIssue({ code: "custom", path: ["actions", index, "target"], message: "Targets emails without requesting email.read" });
    }
    if (ids.has(action.id)) {
      context.addIssue({ code: "custom", path: ["actions", index, "id"], message: "Duplicate action id" });
    }
    ids.add(action.id);
  });
});

export type AppDefinition = z.infer<typeof AppDefinition>;
export type Widget = AppDefinition["widgets"][number];

/** Structure only; the cross-field rules above cannot be expressed in JSON Schema. */
export const APP_DEFINITION_JSON_SCHEMA = z.toJSONSchema(Structure);
