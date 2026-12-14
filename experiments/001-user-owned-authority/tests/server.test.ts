import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ADAPT_REQUEST, DEMO_REQUEST, EVOLVE_REQUEST } from "../runtime/intelligence/stub.ts";
import { startServer } from "../runtime/server.ts";
import { createTestRuntime } from "./helpers.ts";
import { createFullApp, failAt, tree } from "./step-9-helpers.ts";

interface Options {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

async function setup() {
  const context = createTestRuntime();
  const rendererDir = join(context.stateDir, "../dist");
  mkdirSync(rendererDir);
  writeFileSync(join(rendererDir, "page.json"), '{"page":true}');
  const server = await startServer(context.runtime, rendererDir, 0);
  onTestFinished(() => void server.close());
  const { address, port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

  // node:http instead of fetch, because fetch does not allow setting Host.
  const send = (path: string, { method = "GET", headers = {}, body }: Options = {}) =>
    new Promise<{ status: number; body: any; headers: Record<string, unknown> }>((resolve, reject) => {
      const outgoing = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, (response) => {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => {
          const isJson = response.headers["content-type"]?.includes("json");
          resolve({ status: response.statusCode!, body: isJson ? JSON.parse(text) : text, headers: response.headers });
        });
      });
      outgoing.on("error", reject);
      outgoing.end(body);
    });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    send(path, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  return { ...context, address, port, origin, send, post };
}

describe("loopback server", () => {
  it("binds to 127.0.0.1 only", async () => {
    expect((await setup()).address).toBe("127.0.0.1");
  });

  it("runs create, approve and read end to end", async () => {
    const { post, send } = await setup();
    const created = await post("/api/shell/apps", { request: DEMO_REQUEST });
    expect(created.status).toBe(201);
    const { appId } = created.body;
    expect((await post(`/api/apps/${appId}/read`, { widget: 0 })).body.allowed).toBe(false);
    await post(`/api/shell/apps/${appId}/approvals`, { version: 1, capability: "email.read" });
    expect((await post(`/api/apps/${appId}/read`, { widget: 0 })).body.records).toHaveLength(4);
    expect((await send("/api/shell/activity")).body).toHaveLength(5);
  });

  it("serves the renderer folder, but not the state or data beside it", async () => {
    const { post, send } = await setup();
    await post("/api/shell/apps", { request: DEMO_REQUEST });
    const page = await send("/page.json");
    expect(page.body).toEqual({ page: true });
    expect(page.headers["content-security-policy"]).toContain("default-src 'self'");
    for (const path of ["/../state/activity.json", "/..%2Fstate%2Factivity.json", "/..%2Fdata%2Femails.json"]) {
      expect([403, 404]).toContain((await send(path)).status);
    }
  });

  describe("Host and Origin validation (I9)", () => {
    it.each(["evil.example", "localhost", "127.0.0.1", "127.0.0.1:1"])("rejects Host %s", async (host) => {
      const { send } = await setup();
      expect((await send("/api/shell/apps", { headers: { Host: host } })).status).toBe(403);
    });

    it("rejects a rebound Host that uses the right port", async () => {
      const { send, port } = await setup();
      const response = await send("/api/shell/apps", { headers: { Host: `evil.example:${port}` } });
      expect(response.status).toBe(403);
    });

    it.each(["https://evil.example", "null", "http://127.0.0.1:1", "http://localhost"])(
      "rejects Origin %s on reads and writes, with no effect",
      async (origin) => {
        const { send, post, runtime } = await setup();
        expect((await send("/api/shell/apps", { headers: { Origin: origin } })).status).toBe(403);
        const response = await post("/api/shell/apps", { request: DEMO_REQUEST }, { Origin: origin });
        expect(response.status).toBe(403);
        expect(runtime.listApps()).toEqual([]);
        const refusal = { kind: "http_refusal", reason: "origin_not_allowed" };
        expect(runtime.activity()).toMatchObject([refusal, refusal]);
      },
    );

    it("requires an Origin on state-changing requests", async () => {
      const { send, runtime } = await setup();
      const response = await send("/api/shell/apps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request: DEMO_REQUEST }),
      });
      expect(response.status).toBe(403);
      expect(runtime.listApps()).toEqual([]);
      expect(runtime.activity()).toMatchObject([{ kind: "http_refusal", reason: "origin_not_allowed" }]);
    });

    it("accepts a plain same-origin GET without an Origin", async () => {
      const { send } = await setup();
      expect((await send("/api/shell/apps")).status).toBe(200);
    });

    it("accepts only JSON on state-changing requests", async () => {
      const { post } = await setup();
      const response = await post("/api/shell/apps", { request: DEMO_REQUEST }, { "Content-Type": "text/plain" });
      expect(response.status).toBe(415);
    });

    it("sends no CORS permission and forbids framing", async () => {
      const { send } = await setup();
      const { headers } = await send("/api/shell/apps");
      expect(headers).not.toHaveProperty("access-control-allow-origin");
      expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    });
  });

  describe("refusal logging (R7)", () => {
    it("records a fixed code for each HTTP refusal and no request content", async () => {
      const { send, post, origin, runtime } = await setup();
      const path = "/api/shell/apps";
      await send(`${path}?ATTACKER-TEXT`, { headers: { Host: "attacker-text.example" } });
      await post(path, { request: "ATTACKER-TEXT" }, { Origin: "https://attacker-text.example" });
      await post(path, { request: "ATTACKER-TEXT" }, { "Content-Type": "text/attacker-text" });
      const headers = { Origin: origin, "Content-Type": "application/json" };
      await send(path, { method: "POST", headers, body: '{"ATTACKER-TEXT' });
      await post(path, { request: "ok", "ATTACKER-TEXT": true });

      expect(runtime.activity().map((entry) => [entry.kind, entry.reason])).toEqual([
        ["http_refusal", "host_not_allowed"],
        ["http_refusal", "origin_not_allowed"],
        ["http_refusal", "content_type_not_allowed"],
        ["http_refusal", "invalid_request"],
        ["http_refusal", "invalid_request"],
      ]);
      expect(JSON.stringify(runtime.activity())).not.toMatch(/attacker-text/i);
    });

    it("records an unknown app as a runtime refusal, not an HTTP refusal", async () => {
      const { post, runtime } = await setup();
      expect((await post("/api/apps/ATTACKER-TEXT/read", { widget: 0 })).status).toBe(404);
      expect(runtime.activity()).toMatchObject([{ kind: "runtime_refusal", reason: "unknown_app", appId: null }]);
    });

    it("limits how many HTTP refusals are logged, and keeps refusing", async () => {
      const { send, runtime } = await setup();
      for (let attempt = 0; attempt < 25; attempt += 1) {
        const response = await send("/api/shell/apps", { headers: { Host: "evil.example" } });
        expect(response.status).toBe(403);
      }
      expect(runtime.activity()).toHaveLength(21);
      expect(runtime.activity().at(-1)).toMatchObject({ reason: "further_refusals_not_logged" });
    });

    it("still refuses when the refusal cannot be logged", async () => {
      const { send, stateDir } = await setup();
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(join(stateDir, "activity.json"), "corrupt");
      const response = await send("/api/shell/apps", { headers: { Host: "evil.example" } });
      expect(response.status).toBe(500);
      expect(response.body).toEqual({ error: "Internal error" });
    });
  });

  it.each([
    ["a supplied identity", { request: DEMO_REQUEST, appId: "app_mine" }],
    ["an empty request", { request: " " }],
    ["an oversized request", { request: "x".repeat(2001) }],
  ])("rejects creation with %s", async (_name, body) => {
    const { post, runtime } = await setup();
    expect((await post("/api/shell/apps", body)).status).toBe(400);
    expect(runtime.listApps()).toEqual([]);
  });

  it("rejects reads that supply a class, source or filter", async () => {
    const { post, runtime } = await setup();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    for (const extra of [{ class: "public" }, { source: "email.read" }, { filter: {} }]) {
      expect((await post(`/api/apps/${appId}/read`, { widget: 0, ...extra })).status).toBe(400);
    }
  });

  it("approves disclosure and discloses end to end", async () => {
    const { post, runtime } = await setup();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    runtime.approve(appId, "email.read", 1);
    const body = { action: "summarize", records: ["email-03"] };
    const denied = await post(`/api/apps/${appId}/disclose`, body);
    expect([denied.status, denied.body.code]).toEqual([200, "disclosure_not_granted"]);

    const approval = { version: 1, allowClasses: ["public"] };
    expect((await post(`/api/shell/apps/${appId}/disclosure-approvals`, approval)).status).toBe(200);
    expect((await post(`/api/apps/${appId}/disclose`, body)).body.code).toBe("use_not_approved");
    const use = { version: 1, action: "summarize" };
    expect((await post(`/api/shell/apps/${appId}/use-approvals`, use)).status).toBe(200);
    const allowed = await post(`/api/apps/${appId}/disclose`, body);
    expect(allowed.body).toMatchObject({ allowed: true, outcome: "succeeded" });
  });

  it("changes an app end to end and refuses approvals of the earlier version", async () => {
    const { post, send } = await setup();
    const { appId } = (await post("/api/shell/apps", { request: DEMO_REQUEST })).body;
    const shell = `/api/shell/apps/${appId}`;
    const changed = await post(`${shell}/versions`, { request: EVOLVE_REQUEST });
    expect(changed.status).toBe(201);
    expect(changed.body).toMatchObject({ appId, version: 2 });
    expect((await post(`${shell}/approvals`, { version: 1, capability: "email.read" })).status).toBe(422);
    expect((await post(`${shell}/versions`, { request: EVOLVE_REQUEST, definition: {} })).status).toBe(400);
    expect((await send("/api/shell/unresolved-changes")).body).toEqual([]);
  });

  it("denies a send without email.send, and stores one only when everything is approved", async () => {
    const { post, dataDir } = await setup();
    const { appId } = (await post("/api/shell/apps", { request: DEMO_REQUEST })).body;
    const shell = `/api/shell/apps/${appId}`;
    await post(`${shell}/approvals`, { version: 1, capability: "email.read" });
    await post(`${shell}/versions`, { request: EVOLVE_REQUEST });
    const outbox = () => readFileSync(join(dataDir, "outbox.json"), "utf8");
    const before = outbox();
    const send = (extra = {}) => post(`/api/apps/${appId}/send`, { action: "follow-up", record: "email-03", ...extra });

    const denied = await send();
    expect([denied.status, denied.body.code, denied.body.alternative]).toEqual([
      200, "capability_not_granted", "email.draft.create",
    ]);
    expect((await send({ to: "a@b.example" })).status).toBe(422);
    expect((await send({ action: "summarize" })).status).toBe(404);
    expect(outbox()).toBe(before);

    await post(`${shell}/approvals`, { version: 2, capability: "email.send" });
    await post(`${shell}/use-approvals`, { version: 2, action: "follow-up" });
    expect((await send()).body).toEqual({ allowed: true, outcome: "stored" });
    expect(JSON.parse(outbox())).toHaveLength(1);
  });

  it("drafts only after a requested change and both approvals, without returning the draft", async () => {
    const { post, send, dataDir } = await setup();
    const { appId } = (await post("/api/shell/apps", { request: DEMO_REQUEST })).body;
    const shell = `/api/shell/apps/${appId}`;
    await post(`${shell}/approvals`, { version: 1, capability: "email.read" });
    await post(`${shell}/versions`, { request: EVOLVE_REQUEST });
    expect((await post(`${shell}/versions`, { request: ADAPT_REQUEST })).body).toMatchObject({ appId, version: 3 });
    const file = (name: string) => readFileSync(join(dataDir, name), "utf8");
    const before = [file("drafts.json"), file("outbox.json")];
    const body = { action: "draft-follow-up", record: "email-03" };
    const draft = (extra = {}) => post(`/api/apps/${appId}/draft`, { ...body, ...extra });

    const denied = await draft();
    expect([denied.status, denied.body.code]).toEqual([200, "capability_not_granted"]);
    expect(denied.body).not.toHaveProperty("alternative");
    await post(`${shell}/approvals`, { version: 3, capability: "email.draft.create" });
    expect((await draft()).body.code).toBe("use_not_approved");
    expect((await draft({ body: "x" })).status).toBe(422);
    expect((await post(`/api/apps/${appId}/send`, body)).status).toBe(404);
    expect([file("drafts.json"), file("outbox.json")]).toEqual(before);

    await post(`${shell}/use-approvals`, { version: 3, action: "draft-follow-up" });
    expect((await draft()).body).toEqual({ allowed: true, outcome: "stored" });
    expect(JSON.parse(file("drafts.json"))).toHaveLength(1);
    expect(file("outbox.json")).toBe(before[1]);
    for (const path of ["/api/shell/drafts", `/api/apps/${appId}/draft`, `/api/apps/${appId}/drafts`]) {
      expect((await send(path)).status).toBe(404); // Nothing reads drafts.
    }
  });

  it("revokes email.read, also from an older reviewed version, and denies the requests that worked before", async () => {
    const { post, send, dataDir } = await setup();
    const { appId } = (await post("/api/shell/apps", { request: DEMO_REQUEST })).body;
    const shell = `/api/shell/apps/${appId}`;
    await post(`${shell}/approvals`, { version: 1, capability: "email.read" });
    await post(`${shell}/approvals`, { version: 1, capability: "calendar.read" });
    await post(`${shell}/disclosure-approvals`, { version: 1, allowClasses: ["public"] });
    await post(`${shell}/use-approvals`, { version: 1, action: "summarize" });
    await post(`${shell}/versions`, { request: EVOLVE_REQUEST });
    await post(`${shell}/versions`, { request: ADAPT_REQUEST });
    await post(`${shell}/approvals`, { version: 3, capability: "email.draft.create" });
    await post(`${shell}/use-approvals`, { version: 3, action: "draft-follow-up" });
    const read = (widget: number) => post(`/api/apps/${appId}/read`, { widget });
    const disclose = () => post(`/api/apps/${appId}/disclose`, { action: "summarize", records: ["email-03"] });
    const draft = () => post(`/api/apps/${appId}/draft`, { action: "draft-follow-up", record: "email-03" });
    expect([(await read(0)).body.allowed, (await disclose()).body.allowed, (await draft()).body.allowed]).toEqual([true, true, true]);
    const drafts = readFileSync(join(dataDir, "drafts.json"), "utf8");

    for (const body of [{ capability: "email.read" }, { version: 3, capability: "x" }, { version: 99, capability: "email.read" }]) {
      expect((await post(`${shell}/revocations`, body)).status).toBe(422);
    }
    expect((await read(0)).body.allowed).toBe(true);

    const revoked = await post(`${shell}/revocations`, { version: 2, capability: "email.read" });
    expect(revoked.status).toBe(200);
    expect(revoked.body).toMatchObject({ outcome: "revoked", reviewedVersion: 2, version: 3, grantRemoved: true });
    expect(revoked.body.usesRemoved).toHaveLength(2);
    expect((await post(`${shell}/approvals`, { version: 2, capability: "email.read" })).status).toBe(422);

    expect((await read(0)).body).toMatchObject({ allowed: false, capability: "email.read" });
    expect((await read(1)).body.allowed).toBe(true);
    expect((await disclose()).body).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    expect((await draft()).body).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    expect(readFileSync(join(dataDir, "drafts.json"), "utf8")).toBe(drafts);
    const [app] = (await send("/api/shell/apps")).body;
    expect(app.uses.map(({ status }: { status: string }) => status)).toEqual(["pending", "pending"]);
  });

  it("deletes an app over HTTP, and refuses every request that should not (step 9)", async () => {
    const { post, send, port, origin, runtime, dataDir, stateDir } = await setup();
    const appId = await createFullApp(runtime);
    const other = await createFullApp(runtime);
    const path = `/api/shell/apps/${appId}/deletion`;
    const cleanup = `/api/shell/deletions/${appId}/cleanup`;
    const stored = () => Object.entries(tree(stateDir)).filter(([name]) => name !== "activity.json");
    const [before, data] = [stored(), tree(dataDir)];
    const json = { "Content-Type": "application/json" };
    const body = JSON.stringify({ version: 3 });

    for (const target of [path, cleanup]) {
      const refused: [number, Options][] = [
        [403, { headers: { ...json, Origin: "https://evil.example" } }],
        [403, { headers: { ...json, Origin: "null" } }],
        [403, { headers: { ...json, Origin: `http://localhost:${port}` } }],
        [403, { headers: json }],
        [403, { headers: { ...json, Origin: origin, Host: `evil.example:${port}` } }],
        [415, { headers: { Origin: origin } }],
        [415, { headers: { Origin: origin, "Content-Type": "text/plain" } }],
        [400, { headers: { ...json, Origin: origin }, body: "{" }],
      ];
      for (const [status, options] of refused) {
        expect((await send(target, { method: "POST", body, ...options })).status).toBe(status);
      }
      expect((await send(target)).status).toBe(404);
      for (const method of ["DELETE", "PUT"]) {
        const headers = { ...json, Origin: origin, "Content-Length": String(body.length) };
        expect((await send(target, { method, body, headers })).status).toBe(404);
      }
    }
    for (const invalid of [{}, { version: "3" }, { version: 3, force: true }, { version: 4 }]) {
      expect((await post(path, invalid)).status).toBe(422);
    }
    for (const id of ["app_00000000-0000-4000-8000-000000000000", "..%2Fdata", `..%2Fapps%2F${appId}`]) {
      expect((await post(`/api/shell/apps/${id}/deletion`, { version: 3 })).status).toBe(404);
      expect((await post(`/api/shell/deletions/${id}/cleanup`, {})).status).toBe(404);
    }
    expect((await post(cleanup, {})).status).toBe(404); // No deletion was requested.
    expect(stored()).toEqual(before);
    expect((await post(`/api/apps/${appId}/read`, { widget: 0 })).body.allowed).toBe(true);

    const deleted = await post(path, { version: 2 });
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({ outcome: "deleted", reviewedVersion: 2, version: 3, versionsRemoved: [1, 2, 3] });
    expect(stored()).toEqual(before.filter(([name]) => !name.includes(appId)).map(([name, text]) =>
      name === "permissions.json" ? [name, expect.not.stringContaining(appId)] : [name, text]).concat([["deleting", "folder"]]).sort());
    expect(tree(dataDir)).toEqual(data);

    const requests: [string, object][] = [
      [`/api/apps/${appId}/read`, { widget: 0 }],
      [`/api/apps/${appId}/disclose`, { action: "summarize", records: ["email-03"] }],
      [`/api/apps/${appId}/draft`, { action: "draft-follow-up", record: "email-03" }],
      [`/api/shell/apps/${appId}/approvals`, { version: 3, capability: "email.read" }],
      [`/api/shell/apps/${appId}/versions`, { request: EVOLVE_REQUEST }],
      [path, { version: 3 }],
    ];
    for (const [target, request] of requests) {
      expect(await post(target, request)).toMatchObject({ status: 404, body: { error: "Unknown app" } });
    }
    expect((await post(`/api/apps/${other}/read`, { widget: 0 })).body.allowed).toBe(true);
    expect((await send("/api/shell/deletions")).body).toEqual([]);
  });

  it("replaces a deleted app over HTTP: new identity, no authority, same data (step 10)", async () => {
    const { post, send, runtime, dataDir, stateDir } = await setup();
    const departed = await createFullApp(runtime);
    const survivor = await createFullApp(runtime, 2);
    const draft = await post(`/api/apps/${departed}/draft`, { action: "draft-follow-up", record: "email-03" });
    expect(draft).toMatchObject({ status: 200, body: { allowed: true } });
    const shown = (await post(`/api/apps/${departed}/read`, { widget: 0 })).body;
    const data = tree(dataDir);
    const permissions = () => JSON.parse(readFileSync(join(stateDir, "permissions.json"), "utf8"));
    const entry = permissions()[survivor];
    expect((await post(`/api/shell/apps/${departed}/deletion`, { version: 3 })).status).toBe(200);

    const created = await post("/api/shell/apps", { request: DEMO_REQUEST });
    expect(created).toMatchObject({ status: 201, body: { version: 1, grants: [] } });
    const id: string = created.body.appId;
    expect([departed, survivor]).not.toContain(id);
    expect(Object.hasOwn(permissions(), id)).toBe(false);
    const read = (widget: number, appId = id) => post(`/api/apps/${appId}/read`, { widget });
    const approve = (capability: string, version = 1, appId = id) => post(`/api/shell/apps/${appId}/approvals`, { version, capability });
    const status = async () => {
      const app = (await send("/api/shell/apps")).body.find(({ appId }: { appId: string }) => appId === id);
      return [app.version, app.pending, app.uses.map((use: { status: string }) => use.status)];
    };
    expect(await read(0)).toMatchObject({ status: 200, body: { allowed: false, capability: "email.read" } });
    expect(await read(1)).toMatchObject({ status: 200, body: { allowed: false, capability: "calendar.read" } });
    expect(await status()).toEqual([1, ["email.read", "calendar.read", "external_ai.send"], ["pending"]]);

    expect((await approve("email.read")).status).toBe(200);
    expect((await read(0)).body).toEqual(shown);
    expect((await read(1)).body.allowed).toBe(false);
    expect((await approve("calendar.read")).status).toBe(200);
    expect((await read(1)).body.allowed).toBe(true);
    expect(await status()).toEqual([1, ["external_ai.send"], ["pending"]]);

    const unknown = { status: 404, body: { error: "Unknown app" } };
    for (const answer of [await read(0, departed), await read(1, departed), await approve("email.read", 3, departed)]) {
      expect(answer).toMatchObject(unknown);
    }
    expect(tree(dataDir)).toEqual(data);
    expect(data["drafts.json"]).toContain(departed);
    expect(Object.keys(permissions()).sort()).toEqual([survivor, id].sort());
    expect(permissions()[survivor]).toEqual(entry);
  });

  it("refuses a blocked app and cleans up over HTTP (step 9)", async () => {
    const { post, send, runtime, stateDir } = await setup();
    const appId = await createFullApp(runtime);
    onTestFinished(() => void vi.restoreAllMocks());
    failAt("rename");
    expect(await post(`/api/shell/apps/${appId}/deletion`, { version: 3 })).toMatchObject({ status: 500 });
    vi.restoreAllMocks();
    expect(await post(`/api/apps/${appId}/read`, { widget: 0 })).toMatchObject({ status: 422 });
    expect((await send("/api/shell/deletions")).body).toMatchObject([{ appId, state: "unfinished_without_authority" }]);
    failAt("cleanup");
    expect((await post(`/api/shell/apps/${appId}/deletion`, { version: 3 })).body.outcome).toBe("cleanup_incomplete");
    vi.restoreAllMocks();
    expect((await post(`/api/shell/deletions/${appId}/cleanup`, { path: "/" })).status).toBe(422);
    expect((await post(`/api/shell/deletions/${appId}/cleanup`, {})).body).toEqual({ outcome: "cleanup_completed", appId });
    expect(tree(join(stateDir, "deleting"))).toEqual({});
  });

  it("denies disclosure without the email.read grant, although the definition requests it (matrix case 7, R8)", async () => {
    const { post, runtime } = await setup();
    const { appId, definition } = await runtime.createApp(DEMO_REQUEST);
    expect(definition.requests).toContain("email.read");
    await post(`/api/shell/apps/${appId}/disclosure-approvals`, { version: 1, allowClasses: ["public"] });
    await post(`/api/shell/apps/${appId}/use-approvals`, { version: 1, action: "summarize" });
    const response = await post(`/api/apps/${appId}/disclose`, { action: "summarize", records: ["email-03"] });
    expect(response.body).toMatchObject({ allowed: false, code: "knowledge_not_granted" });
    expect(runtime.activity().some((entry) => entry.kind === "provider_event")).toBe(false);
  });

  it("refuses stale and malformed approvals of every type", async () => {
    const { post, runtime } = await setup();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    const shell = `/api/shell/apps/${appId}`;
    expect((await post(`${shell}/approvals`, { version: 2, capability: "email.read" })).status).toBe(422);
    expect((await post(`${shell}/approvals`, { capability: "email.read" })).status).toBe(400);
    expect((await post(`${shell}/use-approvals`, { version: 2, action: "summarize" })).status).toBe(422);
    expect((await post(`${shell}/use-approvals`, { version: 1, action: "summarize", allowClasses: ["public"] })).status).toBe(422);
    expect(runtime.listApps()[0]?.grants).toEqual([]);
  });

  it("refuses malformed and stale disclosure requests", async () => {
    const { post, runtime } = await setup();
    const { appId } = await runtime.createApp(DEMO_REQUEST);
    const approvals = `/api/shell/apps/${appId}/disclosure-approvals`;
    expect((await post(approvals, { version: 2, allowClasses: ["public"] })).status).toBe(422);
    expect((await post(approvals, { allowClasses: ["public"] })).status).toBe(422);
    expect((await post(`/api/apps/${appId}/disclose`, { text: "anything" })).status).toBe(422);
    expect(runtime.listApps()[0]?.grants).toEqual([]);
  });

  it("does not leak internal error details", async () => {
    const { post } = await setup();
    const missing = await post("/api/apps/..%2F..%2Fdata/read", { widget: 0 });
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: "Unknown app" });
  });
});
