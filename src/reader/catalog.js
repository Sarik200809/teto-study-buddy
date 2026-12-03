/** Teto catalog and plugin asset URLs. */

const FALLBACK = {
  id: "kasane-teto",
  name: "Kasane Teto",
  jp: "重音テト",
  color: "#e05a6b",
};

let cache = null;

export function pluginAssetUrl(ctx, path) {
  const clean = String(path).split("/").filter(Boolean).map(encodeURIComponent).join("/");
  // The host reserves the first `assets` path segment for its allowlist, so
  // public files under dist/assets are addressed as /assets/assets/<file>.
  return `/api/plugins/${encodeURIComponent(ctx.manifest.id)}/assets/assets/${clean}?v=${encodeURIComponent(ctx.manifest.version)}`;
}

export async function loadCatalog(ctx) {
  if (cache) return cache;
  try {
    const response = await fetch(pluginAssetUrl(ctx, "teto/characters.json"), { cache: "force-cache" });
    if (!response.ok) throw new Error(`Catalog request failed (${response.status}).`);
    const data = await response.json();
    if (!Array.isArray(data.characters)) throw new Error("Catalog has no characters.");
    cache = data.characters;
  } catch (error) {
    console.warn("Teto Study Buddy: using the fallback catalog.", error);
    cache = [FALLBACK];
  }
  return cache;
}

export function findCharacter(catalog, id) {
  return catalog.find((character) => character.id === id) ?? catalog[0] ?? FALLBACK;
}

export function searchCharacters(catalog, query) {
  const needle = String(query ?? "").trim().toLowerCase();
  if (!needle) return catalog;
  return catalog.filter((character) =>
    character.name.toLowerCase().includes(needle)
    || character.jp.includes(query)
    || character.id.includes(needle));
}

export function initials(name) {
  return String(name ?? "?").split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
}

export function colorFor(character) {
  return character && /^#[0-9a-f]{6}$/i.test(character.color) ? character.color : "#e05a6b";
}
