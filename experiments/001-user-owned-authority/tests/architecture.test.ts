import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";

// Static checks for I5 (mediated egress), I2 (no generated code execution) and I1 (one path to
// user records, one path to the provider). They catch accidental bypasses in our own source.
// They do not isolate arbitrary code: names built at run time would evade them, and
// dependencies are not analysed.

const ROOT = join(import.meta.dirname, "..");

const NETWORK_NAMES = new Set([
  "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "sendBeacon",
]);

const PROVIDER_METHODS = new Set(["generateApp", "summarizeEmails"]);

const FORBIDDEN_NAMES = new Set([
  // Loading or executing code dynamically
  "eval", "Function", "require", "createRequire", "getBuiltinModule",
  // Rendering untrusted text as HTML
  "dangerouslySetInnerHTML", "innerHTML", "outerHTML", "insertAdjacentHTML",
]);

/** Modules that lead to user records or to the provider, and the only files that may import them. */
const RESTRICTED_MODULES: Record<string, string[]> = {
  "runtime/data/store.ts": ["runtime/runtime.ts"],
  "runtime/data/initialize.ts": ["runtime/main.ts"],
  "runtime/json-file.ts": ["runtime/activity/log.ts", "runtime/data/store.ts", "runtime/policy/store.ts"],
  "runtime/egress/gateway.ts": ["runtime/runtime.ts"],
  "runtime/intelligence/stub.ts": ["runtime/main.ts"],
  // Only runtime.ts, whose operations are logged, may change authority or the current version.
  "runtime/policy/store.ts": ["runtime/runtime.ts"],
};

const FILE_SYSTEM = /^(node:)?fs(\/|$)/;
const FILE_SYSTEM_USERS = ["runtime/json-file.ts", "runtime/apps/store.ts", "runtime/data/initialize.ts"];

const DATA_DIR_USERS = [
  "runtime/main.ts",
  "runtime/runtime.ts",
  "runtime/data/store.ts",
  "runtime/data/initialize.ts",
];
/** The committed fixtures are only read, once, to create the working data. */
const FIXTURES_USERS = ["runtime/main.ts", "runtime/data/initialize.ts"];
const USER_DATA_FILE_USERS = ["runtime/data/store.ts", "runtime/data/initialize.ts"];
const USER_DATA_FILE = /\b(emails|calendar|drafts|outbox)\.json\b/;

/** Every non-relative import must be listed here, so a new network module fails by default. */
function allowedPackages(file: string): string[] {
  if (file.startsWith("renderer/")) return ["react", "react-dom/client"];
  const base = ["node:fs", "node:path", "node:crypto", "zod"];
  // Loopback exception 1: the server accepts inbound HTTP.
  return file === "runtime/server.ts" ? [...base, "express"] : base;
}

type Node = { type: string; [key: string]: unknown };
const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as Node).type === "string";

/** Loopback exception 2: renderer/api.ts may call fetch(`/api/...`), and nothing else. */
function isLoopbackFetch(file: string, node: Node): boolean {
  if (file !== "renderer/api.ts" || node.type !== "CallExpression") return false;
  const callee = node.callee as Node;
  const url = (node.arguments as Node[])[0];
  if (callee.type !== "Identifier" || callee.name !== "fetch" || !url) return false;
  if (url.type === "Literal") return String(url.value).startsWith("/api/");
  if (url.type !== "TemplateLiteral") return false;
  const first = (url.quasis as { value: { raw: string } }[])[0];
  return first?.value.raw.startsWith("/api/") ?? false;
}

function findViolations(file: string, source: string): string[] {
  const violations: string[] = [];
  const report = (problem: string) => violations.push(`${file}: ${problem}`);
  const inEgress = file.startsWith("runtime/egress/");
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) return [`${file}: cannot be parsed`];

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!isNode(value)) return;

    if (value.type === "ImportExpression") report("dynamic import");
    if (/^(Import|Export(Named|All))Declaration$/.test(value.type) && isNode(value.source)) {
      const specifier = String(value.source.value);
      if (specifier.startsWith(".")) {
        const target = posix.join(posix.dirname(file), specifier);
        const importers = RESTRICTED_MODULES[target];
        if (importers && !importers.includes(file)) report(`imports ${target}`);
      } else {
        if (FILE_SYSTEM.test(specifier) && !FILE_SYSTEM_USERS.includes(file)) report("uses the file system");
        if (!inEgress && !allowedPackages(file).includes(specifier)) report(`imports ${specifier}`);
      }
    }

    const name = value.type === "Literal" ? value.value : value.name;
    if (typeof name === "string") {
      if (FORBIDDEN_NAMES.has(name)) report(`references ${name}`);
      if (NETWORK_NAMES.has(name) && !inEgress) report(`references ${name}`);
      if (name === "dataDir" && !DATA_DIR_USERS.includes(file)) report("references dataDir");
      if (/^fixtures(Dir)?$/.test(name) && !FIXTURES_USERS.includes(file)) report("uses the fixtures");
      if (PROVIDER_METHODS.has(name) && !inEgress && !file.startsWith("runtime/intelligence/")) {
        report("calls the provider directly");
      }
    }
    const text = value.type === "TemplateElement" ? (value.value as { raw: string }).raw : name;
    if (typeof text === "string" && USER_DATA_FILE.test(text) && !USER_DATA_FILE_USERS.includes(file)) {
      report("names a user data file");
    }

    for (const [key, child] of Object.entries(value)) {
      if (key === "callee" && isLoopbackFetch(file, value)) continue;
      visit(child);
    }
  };
  visit(program);
  return violations;
}

function sourceFiles(folder: string): string[] {
  const path = join(ROOT, folder);
  if (!existsSync(path)) return [];
  return readdirSync(path, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(ts|tsx|js|mjs|cjs)$/.test(name))
    .map((name) => relative(ROOT, join(path, name)).split(sep).join("/"));
}

describe("architecture (I1, I2, I5)", () => {
  it("has one path to the network, to user records and to the provider", () => {
    const files = [...sourceFiles("runtime"), ...sourceFiles("renderer")];
    // Guards against the rules silently matching nothing after a file is moved.
    expect(files).toEqual(
      expect.arrayContaining([
        ...Object.entries(RESTRICTED_MODULES).flatMap(([target, importers]) => [target, ...importers]),
        ...FILE_SYSTEM_USERS,
        ...DATA_DIR_USERS,
      ]),
    );
    const violations = files.flatMap((file) => findViolations(file, readFileSync(join(ROOT, file), "utf8")));
    expect(violations).toEqual([]);
  });

  it.each([
    ["runtime/a.ts", 'import http from "node:http"'],
    ["runtime/a.ts", 'import { request } from "undici"'],
    ["runtime/a.ts", 'import express from "express"'],
    ["runtime/a.ts", 'export * from "node:net"'],
    ["runtime/a.ts", 'await import("node:https")'],
    ["runtime/a.ts", 'fetch("https://example.com")'],
    ["runtime/a.ts", 'globalThis["fetch"]("https://example.com")'],
    ["runtime/a.ts", 'new WebSocket("wss://example.com")'],
    ["runtime/a.ts", 'new Function("return 1")()'],
    ["renderer/App.tsx", "fetch(`/api/apps`)"],
    ["renderer/api.ts", 'fetch("https://example.com")'],
    ["renderer/api.ts", "fetch(url)"],
    ["renderer/App.tsx", "<p dangerouslySetInnerHTML={{ __html: title }} />"],
    ["runtime/egress/gateway.ts", 'eval("1")'],
    // Direct access to user records
    ["runtime/server.ts", 'import { DataStore } from "./data/store.ts"'],
    ["runtime/egress/gateway.ts", 'import { DataStore } from "../data/store.ts"'],
    ["runtime/server.ts", 'export { DataStore } from "./data/../data/store.ts"'],
    ["runtime/runtime.ts", 'import { readJson } from "./json-file.ts"'],
    ["runtime/runtime.ts", 'import { readFileSync } from "node:fs"'],
    ["runtime/egress/gateway.ts", 'import { readFile } from "node:fs/promises"'],
    ["runtime/apps/store.ts", 'readFileSync("../data/emails.json")'],
    ["runtime/apps/store.ts", "readFileSync(`${root}/calendar.json`)"],
    ["runtime/apps/store.ts", "readdirSync(options.dataDir)"],
    ["runtime/server.ts", 'import { PermissionStore } from "./policy/store.ts"'],
    // Use of the fixtures after initialization
    ["runtime/runtime.ts", 'join(root, "fixtures")'],
    ["runtime/data/store.ts", "readdirSync(fixturesDir)"],
    ["runtime/runtime.ts", 'import { initializeData } from "./data/initialize.ts"'],
    // Direct calls to the provider
    ["runtime/runtime.ts", "options.provider.generateApp(input)"],
    ["runtime/runtime.ts", "options.provider.summarizeEmails(payload)"],
    ["runtime/server.ts", 'provider["generateApp"](input)'],
    ["runtime/runtime.ts", "const { generateApp } = options.provider"],
    ["runtime/server.ts", 'import { StubProvider } from "./intelligence/stub.ts"'],
    ["runtime/server.ts", 'import { EgressGateway } from "./egress/gateway.ts"'],
  ])("the checker rejects %s: %s", (file, source) => {
    expect(findViolations(file, source)).not.toEqual([]);
  });

  it("the checker accepts the authorized paths", () => {
    expect(findViolations("runtime/runtime.ts", 'import { DataStore } from "./data/store.ts"')).toEqual([]);
    expect(findViolations("runtime/egress/gateway.ts", "provider.generateApp(input)")).toEqual([]);
  });

  it("the checker accepts the two loopback exceptions", () => {
    expect(findViolations("runtime/server.ts", 'import express from "express"')).toEqual([]);
    expect(findViolations("renderer/api.ts", "fetch(`/api/${path}`)")).toEqual([]);
  });
});
