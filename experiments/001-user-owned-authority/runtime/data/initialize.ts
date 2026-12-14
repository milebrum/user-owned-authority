import { copyFileSync, existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

const DATA_FILES = ["emails.json", "calendar.json", "drafts.json", "outbox.json"];

/**
 * Creates the working data from the committed fixtures, once. Existing data is never changed,
 * completed or replaced. Files are copied to a temporary folder that is renamed into place only
 * when complete, so a failed or interrupted start cannot leave partial working data.
 */
export function initializeData(fixturesDir: string, dataDir: string): "created" | "existing" {
  if (existsSync(dataDir)) {
    const missing = DATA_FILES.filter((name) => !existsSync(join(dataDir, name)));
    if (missing.length > 0) {
      throw new Error(
        `${dataDir} exists but lacks ${missing.join(", ")}. Nothing was changed. ` +
          "Restore the missing files, or see the reset instructions in README.md.",
      );
    }
    return "existing";
  }

  const incomplete = mkdtempSync(`${dataDir}.incomplete-`);
  try {
    for (const name of DATA_FILES) copyFileSync(join(fixturesDir, name), join(incomplete, name));
    renameSync(incomplete, dataDir); // Fails if a folder with content has appeared meanwhile.
  } catch (error) {
    rmSync(incomplete, { recursive: true, force: true });
    throw error;
  }
  return "created";
}
