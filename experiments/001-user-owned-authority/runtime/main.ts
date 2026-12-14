import { join } from "node:path";
import { initializeData } from "./data/initialize.ts";
import { StubProvider } from "./intelligence/stub.ts";
import { Runtime } from "./runtime.ts";
import { startServer } from "./server.ts";

const root = join(import.meta.dirname, "..");
const PORT = 4310;

const dataDir = join(root, "data");
if (initializeData(join(root, "fixtures"), dataDir) === "created") {
  console.log(`Created working data in ${dataDir}`);
}

const runtime = new Runtime({
  dataDir,
  stateDir: join(root, "state"),
  provider: new StubProvider(),
});

reportUnresolvedChanges();

await startServer(runtime, join(root, "dist"), PORT);
console.log(`MILENA OS, experiment 001: http://127.0.0.1:${PORT} (stub provider, synthetic data)`);

/** Reads only: starting never changes `state/`. */
function reportUnresolvedChanges(): void {
  try {
    for (const { appId, fromVersion, version } of runtime.unresolvedChanges()) {
      console.warn(`Unknown outcome: the change of ${appId} from v${fromVersion} to v${version} was interrupted. See the shell.`);
    }
  } catch {
    console.warn("The activity log cannot be read, so interrupted version changes cannot be detected.");
  }
}
