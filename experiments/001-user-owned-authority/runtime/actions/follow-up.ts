import { z } from "zod";

/**
 * The content of the simulated send and of the local draft (spec 6.2 and 6.3). The text is fixed and shown to the user before they
 * approve the use. Changing it, or who receives it, needs new task names.
 */
export const FOLLOW_UP = {
  subject: "Following up on your message",
  body: "Thank you for your message. I have not forgotten it and will reply as soon as I can.",
} as const;

const Address = z.email().max(254);

/** The one address in a stored `from` field ("Name <address>" or an address), or undefined. */
export function recipientOf(from: string): string | undefined {
  const address = /^[^<>@,;\p{Cc}]*<([^<>]*)>$/u.exec(from)?.[1] ?? from;
  return Address.safeParse(address).data;
}
