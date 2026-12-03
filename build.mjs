import { build } from "esbuild";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, "dist");
const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));

function inside(parent, child) {
  const p = resolve(parent) + sep;
  const c = resolve(child);
  return c === resolve(parent) || c.startsWith(p);
}

async function exists(path) {
  try { await stat(path); return true; } catch { return false; }
}

// Never delete a symlinked dist or anything outside this project.
if (await exists(dist)) {
  const info = await stat(dist);
  if (info.isSymbolicLink() || !inside(root, dist)) throw new Error(`Refusing to clean unsafe dist: ${dist}`);
  await rm(dist, { recursive: true, force: true });
}
await mkdir(dist, { recursive: true });

const common = {
  bundle: true,
  sourcemap: false,
  logLevel: "warning",
  legalComments: "eof",
};

await build({
  ...common,
  entryPoints: [join(root, "src/main.js")],
  outfile: join(dist, "main.js"),
  format: "esm",
  platform: "browser",
  target: ["chrome122"],
});

await build({
  ...common,
  entryPoints: [join(root, "src/backend.cjs")],
  outfile: join(dist, "backend.cjs"),
  format: "cjs",
  platform: "node",
  target: ["node22"],
  external: ["node:*"],
});

if (await exists(join(root, "src/stage3d.js"))) {
  await build({
    ...common,
    entryPoints: [join(root, "src/stage3d.js")],
    outfile: join(dist, "assets/stage3d.js"),
    format: "esm",
    platform: "browser",
    target: ["chrome122"],
  });
}

await cp(join(root, "src/assets"), join(dist, "assets"), { recursive: true });
if (await exists(join(root, "styles.css"))) {
  await cp(join(root, "styles.css"), join(dist, "styles.css"));
}

// The built manifest is the single source of runtime truth.
manifest.version = manifest.version;
await writeFile(join(dist, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

for (const field of ["main", "backend", "styles"]) {
  const entry = manifest[field];
  if (!entry) continue;
  if (!(await exists(join(dist, entry)))) throw new Error(`Manifest ${field} entry is missing: ${entry}`);
}
if ((await exists(join(dist, "data"))) || (await exists(join(dist, "node_modules")))) {
  throw new Error("dist must not contain data/ or node_modules/");
}

console.log(`built ${manifest.id}@${manifest.version} -> ${dist}`);
