import { describe, expect, it } from "vitest";
import { AppDefinition } from "../runtime/apps/schema.ts";
import { checkDisclosureGrants, isUseApproved, type Grant } from "../runtime/policy/engine.ts";
import { isEquivalentUse, useOf } from "../runtime/policy/uses.ts";
import { validDefinition } from "./helpers.ts";

// Pure tests. Some use invented values that no definition can express, so they show what the
// comparison does, not that the runtime can exercise such a use.

const summarize = { capability: "external_ai.send", task: "summarize_emails", target: "needsReply", trigger: "manual" };
const action = AppDefinition.parse(validDefinition()).actions[0]!;
const use = useOf(action);
const at = "2026-12-14T09:00:00Z";
const read: Grant = { capability: "email.read", grantedAt: at };
const disclosure: Grant = { capability: "external_ai.send", grantedAt: at, allowClasses: ["public"] };
const withUse: Grant = {
  ...disclosure,
  approvedUses: [{ task: "summarize_emails", target: "needsReply", trigger: "manual", approvedAt: at }],
};

describe("use equivalence, pure (E4)", () => {
  it("derives the use from enforced semantics, whatever the generated ID and label", () => {
    expect(use).toEqual(summarize);
    expect(useOf({ ...action, id: "other", label: "Delete everything" })).toEqual(use);
  });

  it("treats equal semantics as one use", () => {
    expect(isEquivalentUse(summarize, { ...summarize })).toBe(true);
  });

  it.each([
    ["capability", "email.send"],
    ["task", "write_reply"],
    ["target", "all"],
    ["trigger", "automatic"],
  ])("treats a different %s as a different use", (field, value) => {
    expect(isEquivalentUse(summarize, { ...summarize, [field]: value })).toBe(false);
    expect(isEquivalentUse({ ...summarize, [field]: value }, summarize)).toBe(false);
  });

  it("never treats a use without a defined task as equivalent, even to itself", () => {
    // Built by hand: every capability that a definition can use as an action has a task (E25).
    const undefinedUse = { capability: "email.draft.create", task: undefined, target: "needsReply", trigger: "manual" };
    expect(isEquivalentUse(undefinedUse, undefinedUse)).toBe(false);
    expect(isEquivalentUse(undefinedUse, useOf({ ...action, capability: "email.draft.create" }))).toBe(false);
  });

  it("never treats sending and drafting as the same use", () => {
    const send = useOf({ ...action, capability: "email.send" });
    const draft = useOf({ ...action, capability: "email.draft.create" });
    expect(isEquivalentUse(send, draft)).toBe(false);
    // Not by the capability alone either: the tasks differ too.
    expect(isEquivalentUse(send, { ...draft, capability: "email.send" })).toBe(false);
  });
});

describe("disclosure authority, pure (R1, R8)", () => {
  const requests = ["email.read", "external_ai.send"] as const;

  it("needs the read grant, the disclosure grant and the approved use", () => {
    expect(checkDisclosureGrants(requests, [read, withUse], use)).toEqual({ allowed: true, allowClasses: ["public"] });
    expect(checkDisclosureGrants(requests, [withUse], use)).toEqual({ allowed: false, code: "knowledge_not_granted" });
    expect(checkDisclosureGrants(requests, [read], use)).toEqual({ allowed: false, code: "disclosure_not_granted" });
    expect(checkDisclosureGrants(requests, [read, disclosure], use)).toEqual({ allowed: false, code: "use_not_approved" });
  });

  it("denies a version that does not request email.read, even if every grant exists (E19)", () => {
    expect(checkDisclosureGrants(["external_ai.send"], [read, withUse], use)).toEqual({ allowed: false, code: "not_requested" });
  });

  it("does not count a use stored under another capability", () => {
    expect(isUseApproved(use, [{ ...withUse, capability: "email.send" }])).toBe(false);
  });
});
