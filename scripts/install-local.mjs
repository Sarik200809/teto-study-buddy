#!/usr/bin/env node
/**
 * Install the built plugin into a LearnHarness plugins directory.
 *
 * Usage: node scripts/install-local.mjs [plugins-directory]
 * Default: $HOME/.config/LearnHarness/data/plugins
 */
import { cp, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(await readFile(join(root, "dist/manifest.json"), "utf8"));
const pluginsDir = resolve(process.argv[2] || join(process.env.HOME || "", ".config/LearnHarness/data/plugins"));

async function exists(path) {
  try { await stat(path); return true; } catch { return false; }
}

if (!manifest.id || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(manifest.id)) throw new Error("Invalid plugin id.");
await mkdir(pluginsDir, { recursive: true });
const target = join(pluginsDir, manifest.id);
if (await exists(target)) {
  const info = await stat(target);
  if (info.isSymbolicLink()) throw new Error(`Refusing to install into a symlink: ${target}`);
}
const distTarget = join(target, "dist");
if (await exists(distTarget)) {
  const info = await stat(distTarget);
  if (info.isSymbolicLink()) throw new Error(`Refusing to replace a symlinked dist: ${distTarget}`);
  if (await exists(join(distTarget, "data"))) throw new Error("Refusing to replace a dist containing data/.");
}

const stamp = `${process.pid}-${randomBytes(3).toString("hex")}`;
const staging = join(target, `.dist.staging-${stamp}`);
const backup = join(target, `.dist.backup-${stamp}`);
await mkdir(staging, { recursive: true });
await cp(join(root, "dist"), staging, { recursive: true });
await mkdir(join(target, "data"), { recursive: true });

let moved = false;
try {
  if (await exists(distTarget)) {
    await rename(distTarget, backup);
    moved = true;
  }
  await rename(staging, distTarget);
  if (moved) await rm(backup, { recursive: true, force: true });
} catch (error) {
  await rm(staging, { recursive: true, force: true });
  if (moved && !(await exists(distTarget))) {
    await rename(backup, distTarget).catch(() => {});
  }
  throw error;
}

console.log(`installed ${manifest.id}@${manifest.version} -> ${distTarget}`);
console.log("Refresh Settings → Community plugins, enable “Teto Study Buddy”, then restart LearnHarness.");
