// Builds the Claude desktop extension: one file a user installs by opening it.
//
//   npm run extension
//
// 1. Bundles the server and its JavaScript dependencies into a single file.
//    The compiled better-sqlite3 add-on is left out: it cannot be shipped for
//    every system, and the server falls back to Node's built-in SQLite.
// 2. Writes the manifest with the version from package.json.
// 3. Packs both into build/logos-bible-<version>.mcpb with the mcpb tool,
//    which validates the manifest first.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const stage = join(root, "build", "extension");
const output = join(root, "build", `logos-bible-${pkg.version}.mcpb`);

rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, "server"), { recursive: true });

await build({
  entryPoints: [join(root, "src", "index.ts")],
  outfile: join(stage, "server", "index.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  legalComments: "none",
  // Dependencies written as CommonJS call require() for Node's own modules;
  // an ES module has none unless it is created.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
  },
});

const manifest = JSON.parse(readFileSync(join(root, "extension", "manifest.json"), "utf8"));
manifest.version = pkg.version;
writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

const mcpb = join(root, "node_modules", "@anthropic-ai", "mcpb", "dist", "cli", "cli.js");
rmSync(output, { force: true });
execFileSync(process.execPath, [mcpb, "pack", stage, output], { stdio: "inherit" });

const kb = (path) => `${Math.round(statSync(path).size / 1024)} KB`;
console.log(`\nserver bundle: ${kb(join(stage, "server", "index.js"))}`);
console.log(`extension:     ${output} (${kb(output)})`);
