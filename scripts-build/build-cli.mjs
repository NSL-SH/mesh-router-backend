// Bundles the nsl owner CLI (src/nsl/) into one file for Dockerfile.cli.
// Through esbuild's JS API: pnpm's bin shim runs esbuild's native binary as a Node script.
import { build } from "esbuild";

await build({
  entryPoints: ["src/nsl/index.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  outfile: "dist-cli/nsl.cjs",
  logLevel: "warning",
});
