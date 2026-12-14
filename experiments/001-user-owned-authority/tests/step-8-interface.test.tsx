import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Permissions, RevocationConsequences } from "../renderer/Permissions.tsx";
import { NotCurrent, RevocationMessage } from "../renderer/Shell.tsx";
import { CAPABILITIES } from "../runtime/capabilities/registry.ts";
import { EMPTY, settle, setup, show, SUBJECT, SUMMARY } from "./interface-helpers.tsx";

// INTERFACE STATE, without a browser (spec section 8, V17 and V18). The state classes of the shell
// run against the actual runtime, and a test can hold back any answer to deliver it later. Nobody
// clicks, and no component is mounted. What the screen shows is not what enforces authority.

describe("answers that arrive after a revocation (V18)", () => {
  it("does not bring back records with an answer to an earlier read", async () => {
    const t = await setup();
    const deliver = t.hold("read");
    await t.open();
    const old = t.view();
    expect(old.snapshot()).toEqual(EMPTY); // The runtime allowed the read, and the records are on their way.
    const revoking = t.session.revoke(t.selected(), "email.read");
    await deliver();
    await revoking;
    await settle();
    expect(t.calls.filter((name) => name === "read").length).toBeGreaterThan(2);
    expect(old.snapshot()).toEqual(EMPTY);
    expect(show(old)).not.toContain(SUBJECT); // Also if something still displayed the old view.
    expect(t.view()).not.toBe(old);
    expect(show(t.view())).not.toContain(SUBJECT);
    expect(show(t.view())).toContain("No access to email.read");
    expect(show(t.view())).toContain("This week");
  });

  it("does not show a summary whose disclosure was authorized before", async () => {
    const t = await setup();
    await t.open();
    await settle();
    const old = t.view();
    const deliver = t.hold("disclose");
    const running = old.run(t.action("summarize"), ["email-03"]);
    await settle();
    await t.session.revoke(t.selected(), "email.read");
    await deliver();
    await running;
    await settle();
    expect(t.provider.payloads).toHaveLength(1); // The data had left. Only the screen forgets it.
    expect(old.snapshot()).toEqual(EMPTY);
    expect(t.view().snapshot().actions).toEqual({});
    expect(show(old) + show(t.view())).not.toContain(SUMMARY);
  });

  it("clears records, selections and summaries when the revocation begins, before its answer", async () => {
    const t = await setup();
    await t.open();
    await settle();
    const old = t.view();
    await old.run(t.action("summarize"), ["email-03"]);
    old.pick(t.action("draft-follow-up"), ["email-03"]);
    expect(show(old)).toContain(SUBJECT);
    expect(show(old)).toContain(SUMMARY);
    expect(show(old)).toContain("checked");

    const deliver = t.hold("revoke");
    const revoking = t.session.revoke(t.selected(), "email.read");
    expect(old.snapshot()).toEqual(EMPTY);
    expect(t.session.snapshot()).toMatchObject({ revoking: true, current: false, view: undefined });
    await old.run(t.action("summarize"), ["email-03"]); // A closed view asks for nothing.
    old.pick(t.action("summarize"), ["email-03"]);
    expect(t.calls.filter((name) => name === "disclose")).toHaveLength(1);
    expect(old.snapshot()).toEqual(EMPTY);
    await settle();
    await deliver();
    await revoking;
    await settle();
    expect(t.session.snapshot()).toMatchObject({ revoking: false, current: true });
    expect(t.view().snapshot().actions).toEqual({});
  });

  it("ignores permissions that were loaded before the revocation and arrive last", async () => {
    const t = await setup();
    await t.open();
    await settle();
    const deliver = t.holdNext("apps");
    const refreshing = t.session.refresh(); // Its answer still contains the grant.
    await settle();
    await t.session.revoke(t.selected(), "email.read");
    await settle();
    const view = t.view();
    expect(t.selected().pending).toEqual(["email.read"]);
    await deliver();
    await refreshing;
    expect(t.selected().pending).toEqual(["email.read"]);
    expect(t.view()).toBe(view);
  });

  it("ignores an older activity list that arrives last", async () => {
    const t = await setup();
    await t.open();
    await settle();
    const deliver = t.holdNext("activity");
    const refreshing = t.session.refresh();
    await settle();
    await t.session.revoke(t.selected(), "email.read");
    await settle();
    await deliver();
    await refreshing;
    expect(t.session.snapshot().activity).toEqual(t.runtime.activity());
  });
});

describe("what the shell shows around a revocation", () => {
  it("shows neither the app nor permissions until the current ones are loaded, also after a failure", async () => {
    const t = await setup();
    await t.open();
    t.failing.set("apps", new TypeError("Failed to fetch"));
    await t.session.revoke(t.selected(), "email.read");
    expect(t.session.snapshot()).toMatchObject({ current: false, view: undefined, error: "Failed to fetch" });
    expect(t.session.snapshot().revocation).toMatchObject({ result: { outcome: "revoked" } });
    t.session.select(t.appId);
    expect(t.session.snapshot().view).toBeUndefined();
    t.failing.clear();
    await t.session.refresh();
    expect(t.session.snapshot().current).toBe(true);
    expect(t.selected().pending).toEqual(["email.read"]);
  });

  it("says when a revocation did not take effect, and shows the authority that is still in force", async () => {
    const t = await setup();
    await t.open();
    const blocker = join(t.stateDir, "permissions.json.tmp");
    mkdirSync(blocker);
    await t.session.revoke(t.selected(), "email.read");
    rmdirSync(blocker);
    await settle();
    const { revocation } = t.session.snapshot();
    expect(renderToStaticMarkup(<RevocationMessage report={revocation!} />)).toContain("still in force");
    expect(t.selected().pending).toEqual([]);
    expect(show(t.view())).toContain(SUBJECT);
  });

  it("says that the result is unknown when the runtime does not answer", async () => {
    const t = await setup();
    await t.open();
    t.failing.set("revoke", new TypeError("Failed to fetch"));
    await t.session.revoke(t.selected(), "email.read");
    expect(t.session.snapshot().revocation).toMatchObject({ failure: expect.stringContaining("unknown whether") });
    expect(t.calls.filter((name) => name === "revoke")).toHaveLength(1); // Not retried.
  });

  it("can revoke while a change is being prepared, and the change restores nothing", async () => {
    const t = await setup();
    await t.open();
    const { definition } = t.selected();
    let finish = () => {};
    t.provider.generate = () => new Promise((resolve) => (finish = () => resolve(definition)));
    const changing = t.session.modify(t.selected(), "x");
    await settle();
    expect(t.session.snapshot().working).toBe(true);
    await t.session.approveUse(t.selected(), "summarize"); // Ignored: one such operation at a time.
    expect(t.calls).not.toContain("approveUse");
    await t.session.revoke(t.selected(), "email.read");
    finish();
    await changing;
    await settle();
    expect(t.selected()).toMatchObject({ version: 4, pending: ["email.read"] });
    expect(t.session.snapshot()).toMatchObject({ working: false, revoking: false, current: true });
    expect(show(t.view())).toContain("No access to email.read");
  });

  it("revokes from an outdated screen and reports what was removed, while an approval from it is refused", async () => {
    const t = await setup();
    await t.open();
    const reviewed = t.selected();
    t.provider.generate = () => reviewed.definition;
    await t.runtime.modifyApp(t.appId, "x"); // For example, from another tab.
    await t.session.approveUse(reviewed, "summarize");
    expect(t.session.snapshot().error).toContain("changed since you reviewed it");
    await t.session.revoke(reviewed, "email.read");
    const html = renderToStaticMarkup(<RevocationMessage report={t.session.snapshot().revocation!} />);
    expect(html).toContain("from v3 to v4");
    expect(html).toContain("Summarize emails");
    expect(html).toContain("Create a fixed follow-up draft");
    expect(t.session.snapshot().error).toContain("changed since you reviewed it"); // Neither hides the other.
  });

  it("keeps a selection when a use is approved, and clears it when the granted capabilities change", async () => {
    const t = await setup();
    t.runtime.revoke(t.appId, { version: 3, capability: "external_ai.send" });
    await t.open();
    await settle();
    const first = t.view();
    first.pick(t.action("draft-follow-up"), ["email-03"]);
    await t.session.approveUse(t.selected(), "draft-follow-up");
    expect(t.view()).toBe(first);
    expect(first.snapshot().actions["draft-follow-up"]?.picked).toEqual(["email-03"]);
    await t.session.approveDisclosure(t.selected(), ["public"]);
    expect(t.view()).not.toBe(first);
    expect(first.snapshot()).toEqual(EMPTY);
  });

  it("keeps the app closed when the stored permissions cannot be read", async () => {
    const t = await setup();
    await t.open();
    writeFileSync(join(t.stateDir, "permissions.json"), "corrupt");
    await t.session.refresh();
    expect(t.session.snapshot()).toMatchObject({ current: false, view: undefined });
    expect(readFileSync(join(t.stateDir, "permissions.json"), "utf8")).toBe("corrupt");
  });
});

describe("the confirmation, rendered (V9, V17)", () => {
  const none = () => {};
  const permissions = (app: ReturnType<Awaited<ReturnType<typeof setup>>["selected"]>) =>
    renderToStaticMarkup(
      <Permissions app={app} catalog={CAPABILITIES} onApprove={none} onApproveDisclosure={none} onApproveUse={none} onRevoke={none} />,
    );

  it("offers revocation for what is granted, and says what goes, what stays and what is not undone", async () => {
    const t = await setup();
    const [app] = t.runtime.listApps();
    expect(permissions(app!).match(/Revoke…/g)).toHaveLength(4);
    expect(permissions(app!)).not.toContain("Revoke now"); // Only after a first click.
    const confirm = (capability: "email.read" | "external_ai.send" | "calendar.read") =>
      renderToStaticMarkup(
        <RevocationConsequences
          app={app!}
          preview={app!.revocable.find((preview) => preview.capability === capability)!}
          capability={CAPABILITIES[capability]}
        />,
      );
    const email = confirm("email.read");
    for (const part of [t.appId, "reviewed at v3", "can no longer read", "Summarize emails", "Create a fixed follow-up draft",
      "external disclosure: public", "does not undo"]) expect(email).toContain(part);
    expect(confirm("external_ai.send")).toContain("The data classes you chose are removed too");
    expect(confirm("external_ai.send")).not.toContain("including the classes");
    expect(confirm("calendar.read")).not.toContain("These approved uses");
    for (const { label } of app!.definition.actions) expect(email).not.toContain(label);
  });

  it("offers to remove dependent approvals when email.read is not granted, and says that they cannot work yet", async () => {
    const t = await setup();
    t.runtime.revoke(t.appId, { version: 3, capability: "email.read" });
    let html = permissions(t.runtime.listApps()[0]!);
    expect(html.match(/Revoke…/g)).toHaveLength(3);
    expect(html).not.toContain("Remove dependent approvals");
    expect(html.match(/Approve this use/g)).toHaveLength(2);
    expect(html.match(/cannot work until you also approve <code>email.read<\/code>/g)).toHaveLength(2);

    t.runtime.approveUse(t.appId, { version: 3, action: "summarize" });
    const [app] = t.runtime.listApps();
    html = permissions(app!);
    expect(html).toContain("Remove dependent approvals…");
    expect(html).toContain("Approving this also lets these uses");
    const preview = app!.revocable.find(({ capability }) => capability === "email.read")!;
    const text = renderToStaticMarkup(<RevocationConsequences app={app!} preview={preview} capability={CAPABILITIES["email.read"]} />);
    expect(text).toContain("This is not granted now");
    expect(text).toContain("Summarize emails");
    expect(text).not.toContain("Create a fixed follow-up draft");
  });

  it("offers to load the permissions again, except while revoking", () => {
    expect(renderToStaticMarkup(<NotCurrent revoking={false} onReload={none} />)).toContain("<button>Load them</button>");
    expect(renderToStaticMarkup(<NotCurrent revoking onReload={none} />)).not.toContain("button");
  });
});
