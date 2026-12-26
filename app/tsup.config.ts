import { defineConfig } from "tsup";

export default defineConfig({
  entry: { main: "src/server/main.ts", seed: "src/server/seed/cli.ts", "models-worker": "src/server/models/worker.ts" },
  outDir: "dist/server",
  format: "esm",
  target: "node22",
  platform: "node",
  sourcemap: true,
  clean: true,
});
