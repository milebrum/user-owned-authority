import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Activity } from "../renderer/Activity.tsx";
import { emptyView } from "../renderer/Shell.tsx";
import { DEMO_REQUEST } from "../runtime/intelligence/stub.ts";
import { settle, setup, show, SUBJECT } from "./interface-helpers.tsx";
import { createFullApp } from "./step-9-helpers.ts";

// INTERFACE STATE, without a browser (spec section 8, N16), and RENDERING (N14). What the shell
// selects is not what enforces authority. It decides which app starts reading.

const APP_REQUESTS = ["read", "disclose", "send", "draft"];

describe("what opens by itself (N16)", () => {
  it.each([1, 2])("opening and reloading the shell selects nothing and reads nothing (%i stored)", async (count) => {
    const t = await setup();
    if (count === 2) await createFullApp(t.runtime);
    const activity = t.runtime.activity();
    for (const session of [t.session, t.reload()]) {
      await session.start();
      await session.refresh();
      await settle();
      const state = session.snapshot();
      expect(state).toMatchObject({ current: true, error: "", view: undefined });
      expect(state.apps).toHaveLength(count);
      expect(state.selectedId).toBeUndefined();
      expect(emptyView(state, false)).toBe("No app is selected.");
    }
    expect(t.calls.filter((name) => APP_REQUESTS.includes(name))).toEqual([]);
    expect(t.runtime.activity()).toEqual(activity); // So no app did anything.
  });

  it.each(["nothing", "another app"])("a created app opens, and only it reads, when %s was selected", async (before) => {
    const t = await setup();
    await (before === "nothing" ? t.session.start() : t.open());
    await settle();
    const count = t.runtime.activity().length;
    await t.session.create(DEMO_REQUEST);
    await settle();
    const created = t.runtime.listApps().find(({ appId }) => appId !== t.appId)!;
    expect(t.session.snapshot().selectedId).toBe(created.appId);
    expect(t.view().app.appId).toBe(created.appId);
    expect(show(t.view())).toContain("No access to email.read");
    expect(show(t.view())).not.toContain(SUBJECT);
    const entries = t.runtime.activity().slice(count);
    expect(entries.filter(({ kind }) => kind === "check")).toHaveLength(2);
    expect(entries.every(({ appId }) => appId === null || appId === created.appId)).toBe(true);
  });

  it("an app that the user selects opens, and only it reads", async () => {
    const t = await setup();
    const other = await createFullApp(t.runtime);
    await t.session.start();
    const count = t.runtime.activity().length;
    t.session.select(other);
    await settle();
    expect(t.view().app.appId).toBe(other);
    expect(show(t.view())).toContain(SUBJECT);
    expect(t.runtime.activity().slice(count).map(({ appId }) => appId)).toEqual([other, other]);
  });

  it("after a deletion, only the created replacement opens", async () => {
    const t = await setup();
    const survivor = await createFullApp(t.runtime);
    await t.open();
    await settle();
    await t.session.deleteApp(t.selected());
    await settle();
    const count = t.runtime.activity().length;
    expect(t.session.snapshot().view).toBeUndefined();
    await t.session.create(DEMO_REQUEST);
    await settle();
    expect([t.appId, survivor]).not.toContain(t.view().app.appId);
    expect(t.runtime.activity().slice(count).some(({ appId }) => appId === survivor || appId === t.appId)).toBe(false);
  });
});

describe("rendering (N14)", () => {
  it("keeps the entries of the deleted app readable beside those of its replacement", async () => {
    const t = await setup();
    const earlier = t.runtime.activity();
    t.runtime.deleteApp(t.appId, { version: 3 });
    const { appId } = await t.runtime.createApp(DEMO_REQUEST);
    t.runtime.readWidget(appId, 0);
    const entries = t.runtime.activity();
    expect(entries.slice(0, earlier.length)).toEqual(earlier);
    const html = renderToStaticMarkup(<Activity entries={entries} />);
    expect(html.match(/<li/g)).toHaveLength(earlier.length + 5);
    for (const { reason } of entries) expect(html).toContain(renderToStaticMarkup(<>{reason}</>));
    expect(html).toContain(`<code>${t.appId}</code>`);
  });
});
