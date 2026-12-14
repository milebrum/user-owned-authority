import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { z } from "zod";

/** Reads and validates a JSON file. A corrupt file throws, so callers fail closed. */
export function readJson<T>(path: string, schema: z.ZodType<T>, whenMissing: T): T {
  if (!existsSync(path)) return whenMissing;
  return schema.parse(JSON.parse(readFileSync(path, "utf8")));
}

/** Writes through a temporary file, so a crash cannot leave a half-written file. */
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}
