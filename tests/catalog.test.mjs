import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

test("catalog contains exactly the Teto character", async () => {
  const data = JSON.parse(await readFile(join(root, "src/assets/teto/characters.json"), "utf8"));
  assert.ok(Array.isArray(data.characters));
  assert.equal(data.characters.length, 1);
  assert.equal(data.characters[0].id, "kasane-teto");
  assert.equal(data.characters[0].assets.vrm, "teto/kasane-teto/teto.vrm");
});
