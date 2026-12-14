import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["experiments/*/tests/**/*.test.{ts,tsx}"] },
});
