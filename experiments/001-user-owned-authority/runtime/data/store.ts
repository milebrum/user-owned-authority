import { join } from "node:path";
import { z } from "zod";
import { readJson, writeJson } from "../json-file.ts";
import { DATA_CLASSES } from "./classes.ts";

/** Calendar filters use this fixed time so that synthetic results stay reproducible. */
export const SYNTHETIC_NOW = new Date("2026-12-14T09:00:00Z");

/** Classes come only from here (I7). A missing or unknown class is treated as confidential. */
const dataClass = z.enum(DATA_CLASSES).catch("confidential");

const Email = z.object({
  id: z.string(),
  from: z.string(),
  subject: z.string(),
  body: z.string(),
  receivedAt: z.iso.datetime(),
  needsReply: z.boolean(),
  class: dataClass,
});

const CalendarEvent = z.object({
  id: z.string(),
  title: z.string(),
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  location: z.string(),
  class: dataClass,
});

/**
 * What a disclosure decision needs. Unlike above, a missing or unknown class stays undefined:
 * such a record is shown locally as confidential but can never be disclosed (R6).
 */
const DisclosureCandidate = z.object({
  id: z.string(),
  subject: z.string(),
  body: z.string(),
  needsReply: z.boolean(),
  class: z.enum(DATA_CLASSES).optional().catch(undefined),
});

/**
 * User data, so it may name the recipient and the source email. The class is the source email's,
 * as this store read it. Each file accepts only entries of its own task.
 */
const FollowUpEntry = z.strictObject({
  id: z.string(),
  appId: z.string(),
  version: z.number(),
  sourceEmailId: z.string(),
  to: z.string(),
  subject: z.string(),
  body: z.string(),
  class: z.enum(DATA_CLASSES),
});

/** One simulated send. */
const OutboxEntry = FollowUpEntry.extend({
  sentAt: z.iso.datetime(),
  simulated: z.literal(true),
  task: z.literal("send_fixed_follow_up"),
});

/** One local draft. */
const DraftEntry = FollowUpEntry.extend({
  createdAt: z.iso.datetime(),
  task: z.literal("create_fixed_follow_up_draft"),
});

export type DraftEntry = z.infer<typeof DraftEntry>;
export type OutboxEntry = z.infer<typeof OutboxEntry>;
export type Email = z.infer<typeof Email>;
export type CalendarEvent = z.infer<typeof CalendarEvent>;

/** Performs no policy checks itself: only runtime.ts may use it, after a policy check. */
export class DataStore {
  readonly #dir: string;

  constructor(dataDir: string) {
    this.#dir = dataDir;
  }

  emails(): Email[] {
    return readJson(join(this.#dir, "emails.json"), z.array(Email), []);
  }

  disclosureCandidates(): z.infer<typeof DisclosureCandidate>[] {
    return readJson(join(this.#dir, "emails.json"), z.array(DisclosureCandidate), []);
  }

  appendToOutbox(entry: OutboxEntry): void {
    this.#append("outbox.json", OutboxEntry, entry);
  }

  appendToDrafts(entry: DraftEntry): void {
    this.#append("drafts.json", DraftEntry, entry);
  }

  /**
   * Adds one entry. The write is atomic: if this throws, nothing was added. A missing or
   * unreadable file is an error, never a reason to start a new one.
   */
  #append<T>(name: string, schema: z.ZodType<T>, entry: T): void {
    const path = join(this.#dir, name);
    const stored = readJson(path, z.array(schema).nullable(), null);
    if (!stored) throw new Error("The file is missing");
    writeJson(path, [...stored, schema.parse(entry)]);
  }

  calendar(): CalendarEvent[] {
    return readJson(join(this.#dir, "calendar.json"), z.array(CalendarEvent), []);
  }
}
