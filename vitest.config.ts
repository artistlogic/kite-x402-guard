import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Tests are pure Node logic and need no process-level isolation. Worker
    // threads also keep the suite usable in restricted local sandboxes.
    pool: "threads",
  },
});
