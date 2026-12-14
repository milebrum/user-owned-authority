import { defineConfig } from "vite";

// The runtime serves the built renderer itself, so there is a single loopback origin.
export default defineConfig({
  root: "experiments/001-user-owned-authority/renderer",
  build: { outDir: "../dist", emptyOutDir: true },
});
