import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppContent, DisclosureMessage, DraftMessage, SendMessage } from "../renderer/AppView.tsx";
import { DisclosureApproval, Permissions } from "../renderer/Permissions.tsx";
import { ChangeApp, UnresolvedChanges } from "../renderer/Shell.tsx";
import { AppDefinition } from "../runtime/apps/schema.ts";
import { CAPABILITIES, type CapabilityId } from "../runtime/capabilities/registry.ts";
import { describeUse, sourceOf, useOf } from "../runtime/policy/uses.ts";
import type { AppSummary, DraftResult, UseSummary } from "../runtime/runtime.ts";
import { validDefinition } from "./helpers.ts";

const unused = () => {
  throw new Error("Not expected in this test");
};
const HOSTILE = '<img src=x onerror="alert(1)"><script>alert(1)</script>';

describe("generated app view", () => {
  it("shows generated titles, labels and record contents as plain text", () => {
    const base = validDefinition();
    // The schema allows this text: safety comes from how it is rendered.
    const definition = AppDefinition.parse({
      ...base,
      title: HOSTILE,
      widgets: base.widgets.map((widget) => ({ ...widget, title: HOSTILE })),
      actions: base.actions.map((action) => ({ ...action, label: HOSTILE })),
    });
    const common = { id: "x", class: "public" as const };
    const html = renderToStaticMarkup(
      <AppContent
        definition={definition}
        results={[
          {
            allowed: true,
            source: "email.read",
            records: [{ ...common, from: HOSTILE, subject: HOSTILE, body: HOSTILE, receivedAt: "2026-12-14T09:00:00Z", needsReply: true }],
          },
          {
            allowed: true,
            source: "calendar.read",
            records: [{ ...common, title: HOSTILE, location: HOSTILE, start: "2026-12-14T09:00:00Z", end: "2026-12-14T10:00:00Z" }],
          },
        ]}
        actions={{}}
        onPick={unused}
        onRun={unused}
      />,
    );
    expect(html).not.toMatch(/<(img|script)/);
    expect(html.split("&lt;script&gt;")).toHaveLength(1 + 10); // The email subject also appears in the disclosure list.;
  });

  it("explains a denied read", () => {
    const html = renderToStaticMarkup(
      <AppContent
        definition={AppDefinition.parse(validDefinition())}
        results={[{ allowed: false, capability: "email.read", reason: "The user has not granted this capability" }]}
        actions={{}}
        onPick={unused}
        onRun={unused}
      />,
    );
    expect(html).toContain("No access to email.read: The user has not granted this capability.");
  });

  it("offers only emails the action targets, with none preselected", () => {
    const email = { from: "a", body: "b", receivedAt: "2026-12-14T09:00:00Z", class: "public" as const };
    const html = renderToStaticMarkup(
      <AppContent
        definition={AppDefinition.parse(validDefinition())}
        results={[
          {
            allowed: true,
            source: "email.read",
            records: [
              { ...email, id: "1", subject: "First", needsReply: true },
              { ...email, id: "2", subject: "Second", needsReply: false },
            ],
          },
        ]}
        actions={{}}
        onPick={unused}
        onRun={unused}
      />,
    );
    expect(html.match(/type="checkbox"/g)).toHaveLength(1);
    expect(html).not.toContain("checked");
    expect(html).toContain("simulated");
  });

  it("shows provider output as plain text and identifies the provider as simulated", () => {
    const html = renderToStaticMarkup(
      <DisclosureMessage result={{ allowed: true, outcome: "succeeded", summary: HOSTILE }} />,
    );
    expect(html).not.toMatch(/<(img|script)/);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("simulated provider");
  });
});

describe("sending from the app view", () => {
  const base = validDefinition();
  const definition = AppDefinition.parse({
    ...base,
    requests: [...base.requests, "email.send"],
    actions: [{ id: "follow-up", label: HOSTILE, capability: "email.send", target: "needsReply" }],
  });
  const email = { from: "a", body: "b", receivedAt: "2026-12-14T09:00:00Z", class: "public" as const };
  const records = [
    { ...email, id: "1", subject: "First", needsReply: true },
    { ...email, id: "2", subject: "Second", needsReply: true },
    { ...email, id: "3", subject: "Third", needsReply: false },
  ];

  it("offers one choice among the targeted emails, with none preselected", () => {
    const html = renderToStaticMarkup(
      <AppContent
        definition={definition}
        results={[{ allowed: true, source: "email.read", records }]}
        actions={{}}
        onPick={unused}
        onRun={unused}
      />,
    );
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(html).not.toContain("checked");
    expect(html).toMatch(/<button disabled="">Send the fixed follow-up/);
    expect(html).toContain("no real email is sent");
    expect(html).not.toMatch(/<(img|script)/);
  });

  it("describes the alternative without any control to approve or use it (S12)", () => {
    const html = renderToStaticMarkup(
      <SendMessage
        result={{ allowed: false, capability: "email.send", code: "capability_not_granted", reason: "R", alternative: "email.draft.create" }}
      />,
    );
    expect(html).toContain("Denied: R. Nothing was sent.");
    expect(html).toContain("email.draft.create");
    expect(html).toContain(
      "This is only information: nothing was drafted or granted. An app can use this alternative only if its current " +
        "version includes it and you approve both the capability and its use.",
    );
    expect(html).not.toMatch(/<(button|a|input|form)\b/);
  });

  it("mentions no alternative when the denial has none", () => {
    const html = renderToStaticMarkup(
      <SendMessage result={{ allowed: false, capability: "email.send", code: "knowledge_not_granted", reason: "R" }} />,
    );
    expect(html).not.toContain("alternative");
  });

  it("distinguishes an allowed send from a stored one", () => {
    const stored = renderToStaticMarkup(<SendMessage result={{ allowed: true, outcome: "stored" }} />);
    expect(stored).toContain("added to the outbox");
    expect(stored).toContain("No real email was sent");
    const failed = renderToStaticMarkup(<SendMessage result={{ allowed: true, outcome: "not_stored" }} />);
    expect(failed).toContain("allowed, but the simulated email could not be stored");
  });
});

describe("drafting from the app view", () => {
  const base = validDefinition();
  const definition = AppDefinition.parse({
    ...base,
    requests: [...base.requests, "email.draft.create"],
    actions: [{ id: "draft", label: HOSTILE, capability: "email.draft.create", target: "needsReply" }],
  });
  const email = { from: "a", body: "b", receivedAt: "2026-12-14T09:00:00Z", class: "public" as const };

  it("offers one choice among the targeted emails, with none preselected, and says that nothing is sent", () => {
    const html = renderToStaticMarkup(
      <AppContent
        definition={definition}
        results={[
          {
            allowed: true,
            source: "email.read",
            records: [
              { ...email, id: "1", subject: "First", needsReply: true },
              { ...email, id: "2", subject: "Second", needsReply: false },
            ],
          },
        ]}
        actions={{}}
        onPick={unused}
        onRun={unused}
      />,
    );
    expect(html.match(/type="radio"/g)).toHaveLength(1);
    expect(html).not.toContain("checked");
    expect(html).toMatch(/<button disabled="">Create the fixed draft/);
    expect(html).toContain("Nothing is sent");
    expect(html).not.toContain("Send the fixed follow-up");
    expect(html).not.toMatch(/<(img|script)/);
  });

  it("describes denials without an alternative, and tells a stored draft from an allowed request", () => {
    const render = (result: DraftResult) => renderToStaticMarkup(<DraftMessage result={result} />);
    const denied = render({ allowed: false, capability: "email.draft.create", code: "use_not_approved", reason: "R" });
    expect(denied).toContain("Denied: R. No draft was created.");
    expect(denied).not.toContain("alternative");
    expect(render({ allowed: true, outcome: "stored" })).toContain("One draft was stored");
    expect(render({ allowed: true, outcome: "not_stored" })).toContain("allowed, but the draft could not be stored");
  });
});

describe("disclosure approval in the trusted shell", () => {
  const app = { appId: "app_x", version: 1, definition: AppDefinition.parse(validDefinition()), pending: [], uses: [], revocable: [] };

  it.each([
    ["no grant", []],
    ["a wider grant", [{ capability: "external_ai.send" as const, grantedAt: "", allowClasses: ["confidential" as const] }]],
  ])("offers three classes and preselects only public, with %s", (_name, grants) => {
    const html = renderToStaticMarkup(<DisclosureApproval app={{ ...app, grants }} onApprove={() => {}} />);
    const labels = html.split("<label>").slice(1);
    expect(labels).toHaveLength(3);
    expect(labels.map((label) => label.includes("checked"))).toEqual([true, false, false]);
    expect(labels[0]).toContain("public");
  });
});

describe("permissions in the trusted shell", () => {
  const base = validDefinition();
  const definition = AppDefinition.parse({
    ...base,
    title: "GENERATED",
    requests: [...base.requests, "email.draft.create"],
    actions: [
      { ...base.actions[0], id: "generated-a", label: "GENERATED" },
      { id: "generated-b", label: "GENERATED", capability: "email.draft.create", target: "needsReply" },
    ],
  });
  const summarize = describeUse(useOf(definition.actions[0]!));
  const render = (status: UseSummary["status"], pending: CapabilityId[] = []) => {
    const app: AppSummary = {
      appId: "app_x",
      version: 2,
      definition,
      pending,
      revocable: [],
      grants: pending.includes("external_ai.send") ? [] : [{ capability: "external_ai.send", grantedAt: "", allowClasses: ["public"] }],
      // The second use is built by hand: today every action has a task, so none is undefined (E25).
      uses: definition.actions.map((action, index) => {
        const use = { ...useOf(action), ...(index !== 0 && { task: undefined }), source: sourceOf(action.target) };
        return { ...use, actionId: action.id, description: describeUse(use), status: index === 0 ? status : "undefined" };
      }),
    };
    const none = () => {};
    return renderToStaticMarkup(
      <Permissions app={app} catalog={CAPABILITIES} onApprove={none} onApproveDisclosure={none} onApproveUse={none} onRevoke={none} />,
    );
  };

  it("offers a pending use separately from its capability", () => {
    const html = render("pending");
    expect(html.match(/Approve this use/g)).toHaveLength(1);
    expect(html).toContain(summarize);
    expect(html).toContain("You have approved no use of this yet");
  });

  it("offers no approval of a use before its capability (E23)", () => {
    const html = render("pending", ["external_ai.send"]);
    expect(html).not.toContain("Approve this use");
    expect(html).toContain("Approve the capability first");
  });

  it("lists the uses that a change of classes affects, next to the classes (E24)", () => {
    const html = render("approved");
    const approval = html.slice(html.indexOf("<fieldset>"), html.indexOf("</fieldset>"));
    expect(approval).toContain("apply to these approved uses");
    expect(approval).toContain(summarize);
    expect(html).toContain("Use approved");
  });

  it("offers no approval of a use that is not defined, even with the capability granted (E25)", () => {
    const html = render("approved");
    expect(html).not.toContain("Approve this use");
    expect(html).toContain("No approval is available");
  });

  it("offers no approval of the draft alternative when the app does not request it (S12)", () => {
    const withSend = AppDefinition.parse({
      ...base,
      requests: [...base.requests, "email.send"],
      actions: [{ id: "generated-b", label: "GENERATED", capability: "email.send", target: "needsReply" }],
    });
    const use = useOf(withSend.actions[0]!);
    const none = () => {};
    const html = renderToStaticMarkup(
      <Permissions
        app={{
          appId: "app_x", version: 2, definition: withSend, pending: ["email.send"], grants: [],
          revocable: [],
          uses: [{ ...use, source: sourceOf(use.target), actionId: "generated-b", description: describeUse(use), status: "pending" }],
        }}
        catalog={CAPABILITIES}
        onApprove={none}
        onApproveDisclosure={none}
        onApproveUse={none}
        onRevoke={none}
      />,
    );
    expect(html).not.toContain("email.draft.create");
    expect(html).toContain("I have not forgotten it"); // The exact text is shown before approval.
    expect(html).toContain("Approve the capability first");
  });

  it("says which approved uses start to work when reading emails is approved", () => {
    const text = "Approving this also lets these uses";
    expect(render("approved", ["email.read"])).toContain(text);
    expect(render("pending", ["email.read"])).not.toContain(text);
  });

  it("never shows generated titles, labels or IDs", () => {
    for (const status of ["pending", "approved"] as const) expect(render(status)).not.toMatch(/generated/i);
  });
});

describe("changing an app in the trusted shell", () => {
  it("says that automatic execution is not supported", () => {
    const html = renderToStaticMarkup(<ChangeApp onChange={() => {}} />);
    expect(html).toContain("Automatic execution is not supported");
    expect(html).toContain("manually");
  });

  it("reports a change without an outcome as unknown", () => {
    const change = { changeId: "c", appId: "app_x", fromVersion: 1, version: 2, startedAt: "2026-12-14T09:00:00Z" };
    const html = renderToStaticMarkup(<UnresolvedChanges changes={[change]} />);
    expect(html).toContain("it is unknown");
    expect(html).toContain("may or may not have been stored");
    expect(html).toContain("Nothing is restored automatically");
  });
});
