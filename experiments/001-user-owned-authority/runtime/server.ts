import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { z } from "zod";
import type { HttpRefusalCode } from "./activity/log.ts";
import { CAPABILITIES, CAPABILITY_IDS } from "./capabilities/registry.ts";
import { OperationError, type Runtime } from "./runtime.ts";

const HOST = "127.0.0.1";

/** A refusal by the HTTP layer. `code` is logged; `message` is sent to the client only. */
class HttpRefusal extends Error {
  readonly status: number;
  readonly code: HttpRefusalCode;

  constructor(status: number, code: HttpRefusalCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * I9: stops other websites open in the user's browser from driving the runtime.
 * Host defeats DNS rebinding; Origin defeats cross-site requests. This is not authentication:
 * any local program can send whatever headers it likes.
 */
const validateRequest: RequestHandler = (req, _res, next) => {
  const ownHost = `${HOST}:${req.socket.localPort}`;
  const { host, origin } = req.headers;
  const changesState = req.method !== "GET" && req.method !== "HEAD";

  if (host !== ownHost) throw new HttpRefusal(403, "host_not_allowed", `Open http://${ownHost} instead`);
  if (origin === undefined ? changesState : origin !== `http://${ownHost}`) {
    throw new HttpRefusal(403, "origin_not_allowed", "Origin not allowed");
  }
  if (changesState && !req.is("application/json")) {
    throw new HttpRefusal(415, "content_type_not_allowed", "Send JSON");
  }
  next();
};

const MAX_LOGGED_PER_MINUTE = 20;

/**
 * Any website can cause HTTP refusals, so logging them without a limit would let it fill the
 * disk. After the limit, one entry marks the gap. Requests over the limit are still refused.
 */
function createRefusalRecorder(runtime: Runtime): (code: HttpRefusalCode) => void {
  let windowStart = 0;
  let count = 0;
  return (code) => {
    const now = Date.now();
    if (now - windowStart >= 60_000) {
      windowStart = now;
      count = 0;
    }
    count += 1;
    if (count <= MAX_LOGGED_PER_MINUTE) runtime.recordHttpRefusal(code);
    if (count === MAX_LOGGED_PER_MINUTE + 1) runtime.recordHttpRefusal("further_refusals_not_logged");
  };
}

const securityHeaders: RequestHandler = (_req, res, next) => {
  res.set({
    "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  next();
};

const OPERATION_STATUS = { not_found: 404, rejected: 422, unavailable: 500 } as const;

function createErrorHandler(recordRefusal: (code: HttpRefusalCode) => void): ErrorRequestHandler {
  return (error, _req, res, _next) => {
    // Already logged by the runtime.
    if (error instanceof OperationError) {
      return void res.status(OPERATION_STATUS[error.code]).json({ error: error.message });
    }
    const refusal = toHttpRefusal(error);
    if (!refusal) return void res.status(500).json({ error: "Internal error" });
    try {
      recordRefusal(refusal.code);
    } catch {
      // Still refused when the log cannot be written.
      return void res.status(500).json({ error: "Internal error" });
    }
    res.status(refusal.status).json({ error: refusal.message });
  };
}

function toHttpRefusal(error: unknown): HttpRefusal | undefined {
  if (error instanceof HttpRefusal) return error;
  // Express reports malformed JSON, oversized bodies and undecodable paths with a 4xx status.
  if (error instanceof Error && "status" in error && typeof error.status === "number" && error.status < 500) {
    return new HttpRefusal(error.status, "invalid_request", "Invalid request");
  }
  return undefined;
}

const GenerationBody = z.strictObject({ request: z.string().trim().min(1).max(2000) });
const ApproveBody = z.strictObject({ version: z.int().min(1), capability: z.enum(CAPABILITY_IDS) });
const ReadBody = z.strictObject({ widget: z.int().min(0) });

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new HttpRefusal(400, "invalid_request", "Invalid request");
  return parsed.data;
}

export function createServer(runtime: Runtime, rendererDir: string) {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders, validateRequest, express.json({ limit: "16kb" }));

  // Trusted shell. These paths are separate for clarity, not isolation: the shell and the
  // generated app view share one origin, and the server cannot tell them apart.
  app.get("/api/shell/capabilities", (_req, res) => void res.json(CAPABILITIES));
  app.get("/api/shell/apps", (_req, res) => void res.json(runtime.listApps()));
  app.get("/api/shell/activity", (_req, res) => void res.json(runtime.activity()));
  app.post("/api/shell/apps", async (req, res) => {
    const body = parseBody(GenerationBody, req.body);
    res.status(201).json(await runtime.createApp(body.request));
  });
  app.get("/api/shell/unresolved-changes", (_req, res) => void res.json(runtime.unresolvedChanges()));
  app.post("/api/shell/apps/:appId/versions", async (req, res) => {
    const body = parseBody(GenerationBody, req.body);
    res.status(201).json(await runtime.modifyApp(req.params.appId, body.request));
  });
  app.post("/api/shell/apps/:appId/approvals", (req, res) => {
    const body = parseBody(ApproveBody, req.body);
    res.json(runtime.approve(req.params.appId, body.capability, body.version));
  });

  // The runtime validates these bodies, and disclosure, send and draft requests, itself, so no caller can skip those checks.
  app.post("/api/shell/apps/:appId/disclosure-approvals", (req, res) => {
    res.json(runtime.approveDisclosure(req.params.appId, req.body));
  });

  app.post("/api/shell/apps/:appId/use-approvals", (req, res) => {
    res.json(runtime.approveUse(req.params.appId, req.body));
  });

  app.post("/api/shell/apps/:appId/revocations", (req, res) => {
    res.json(runtime.revoke(req.params.appId, req.body));
  });

  app.post("/api/shell/apps/:appId/deletion", (req, res) => {
    res.json(runtime.deleteApp(req.params.appId, req.body));
  });

  app.get("/api/shell/deletions", (_req, res) => void res.json(runtime.deletions()));
  app.post("/api/shell/deletions/:appId/cleanup", (req, res) => {
    res.json(runtime.cleanUpDeletion(req.params.appId, req.body));
  });

  // Generated app view. POST because every read appends to the activity log.
  app.post("/api/apps/:appId/read", (req, res) => {
    const body = parseBody(ReadBody, req.body);
    res.json(runtime.readWidget(req.params.appId, body.widget));
  });

  app.post("/api/apps/:appId/disclose", async (req, res) => {
    res.json(await runtime.disclose(req.params.appId, req.body));
  });

  app.post("/api/apps/:appId/send", (req, res) => {
    res.json(runtime.send(req.params.appId, req.body));
  });

  app.post("/api/apps/:appId/draft", (req, res) => {
    res.json(runtime.draft(req.params.appId, req.body));
  });

  app.use("/api", (_req, res) => void res.status(404).json({ error: "Unknown endpoint" }));
  app.use(express.static(rendererDir));
  app.use(createErrorHandler(createRefusalRecorder(runtime)));
  return app;
}

type LoopbackServer = ReturnType<ReturnType<typeof createServer>["listen"]>;

/** Always binds to loopback; the address is deliberately not configurable. */
export function startServer(runtime: Runtime, rendererDir: string, port: number): Promise<LoopbackServer> {
  return new Promise((resolve, reject) => {
    const server = createServer(runtime, rendererDir).listen(port, HOST);
    server.once("listening", () => resolve(server));
    server.once("error", reject);
  });
}
