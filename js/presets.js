/**
 * Preset capture / share links.
 *
 * Shareable URLs encode the full control snapshot in the hash:
 *   https://jamesmittlerii.github.io/chaos-sequencer/#p=<payload>
 *
 * Named catalog presets live in /presets and load as:
 *   .../chaos-sequencer/#preset=trio
 *
 * Browser-local names are stored in localStorage and are not shareable.
 */

const mixerDefaults = Object.fromEntries([1, 2, 3].flatMap(i => [
  [`voice${i}Level`, 1], [`voice${i}Mute`, false], [`voice${i}Solo`, false],
]));

const voiceRangeIds = [1, 2, 3].flatMap(i => [
  `voice${i}OctaveMin`, `voice${i}OctaveMax`, `voice${i}DurationMinMs`, `voice${i}DurationMaxMs`,
]);

export const CONTROL_IDS = [
  ...voiceRangeIds,
  "systemId",
  "dt",
  "speed",
  "projection",
  "root",
  "scale",
  "lobeAOctave",
  "lobeBOctave",
  "lobeAVel",
  "lobeBVel",
  "lobeADur",
  "lobeBDur",
  "lobeAPan",
  "lobeBPan",
  "lobeAScale",
  "lobeBScale",
  "lobeAWeights",
  "lobeBWeights",
  "quantize",
  "grid",
  "bpm",
  "timingInfluence",
  "zThreshold",
  "voice1Enable",
  "voice1Wave",
  "voice2Enable",
  "voice2Wave",
  "voice3Enable",
  "voice3Wave",
  ...Object.keys(mixerDefaults),
  "internalAudio",
  "midiEnable",
  "midiChannel1",
  "midiChannel2",
  "midiChannel3",
  "attack",
  "decay",
  "sustain",
  "release",
  "cutoff",
  "resonance",
  "master",
  "modulateFilter",
  "modulatePan",
  "modulateFm",
  "diagnostics",
];

const STORE_KEY = "lorenz.presets.v1";

// Preserve custom starting points from saved performances and plugin sessions.
export function presetInitial(params, defaults) {
  return {
    x: Number.isFinite(params.x0) ? params.x0 : defaults.x,
    y: Number.isFinite(params.y0) ? params.y0 : defaults.y,
    z: Number.isFinite(params.z0) ? params.z0 : defaults.z,
  };
}

export function capturePreset(name, initial) {
  const params = initial ? { x0: initial.x, y0: initial.y, z0: initial.z } : {};
  for (const id of CONTROL_IDS) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (el.type === "checkbox") params[id] = el.checked;
    else if (el.type === "number" || el.type === "range") {
      const n = Number(el.value);
      params[id] = Number.isFinite(n) ? n : el.value;
    } else params[id] = el.value;
  }
  const parameterInputs = document.querySelectorAll?.("[data-attractor-param]") ?? [];
  params.attractorParams = Object.fromEntries(
    [...parameterInputs].map((el) => {
      const n = Number(el.value);
      return [el.dataset.attractorParam, Number.isFinite(n) ? n : el.value];
    }),
  );
  return { v: 2, name: name || undefined, params };
}

export function applyPresetToDom(preset) {
  const params = normalizePreset(preset).params;
  // Older presets used the original lead register before the softer startup patch.
  params.voice2OctaveMin ??= 4;
  params.voice2OctaveMax ??= 6;
  for (const id of voiceRangeIds) {
    params[id] ??= document.getElementById(id)?.defaultValue;
  }
  // A disabled legacy checkbox overrides any stored slider value.
  if (!params.quantize) params.timingInfluence = 0;
  for (const [id, value] of Object.entries({ ...mixerDefaults, ...params })) {
    if (id === "attractorParams") continue;
    setControlValue(id, value);
  }
  for (const [key, value] of Object.entries(params.attractorParams)) {
    setControlValue(`systemParam-${key}`, value);
  }
}

function setControlValue(id, value) {
  const el = document.getElementById(id);
  if (!el) return;
  if (el.type === "checkbox") el.checked = Boolean(value);
  else el.value = value == null ? "" : String(value);
}

export function normalizePreset(preset) {
  const source = preset && typeof preset === "object" ? preset : {};
  const params = { ...source.params };
  params.systemId ||= "lorenz";
  if (!params.attractorParams || typeof params.attractorParams !== "object") {
    params.attractorParams =
      params.systemId === "lorenz"
        ? {
            sigma: params.sigma ?? 10,
            rho: params.rho ?? 28,
            beta: params.beta ?? 8 / 3,
          }
        : {};
  }
  delete params.sigma;
  delete params.rho;
  delete params.beta;
  return { ...source, v: 2, params };
}

export function encodeState(preset) {
  const json = JSON.stringify(preset);
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  for (const b of bytes) bin += String.fromCodePoint(b);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function decodeState(payload) {
  const pad = payload.length % 4 === 0 ? "" : "=".repeat(4 - (payload.length % 4));
  const b64 = payload.replaceAll("-", "+").replaceAll("_", "/") + pad;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.codePointAt(i);
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function parseLocation(loc = window.location) {
  const hash = loc.hash.startsWith("#") ? loc.hash.slice(1) : loc.hash;
  const query = loc.search.startsWith("?") ? loc.search.slice(1) : loc.search;
  const fromHash = new URLSearchParams(hash);
  const fromQuery = new URLSearchParams(query);
  const p = fromHash.get("p") || fromQuery.get("p");
  const preset = fromHash.get("preset") || fromQuery.get("preset");
  if (p) {
    try {
      return { type: "inline", preset: decodeState(p) };
    } catch {
      return { type: "error", error: "Could not read the preset in this link." };
    }
  }
  if (preset) return { type: "named", name: preset };
  return { type: "none" };
}

export function shareUrl(preset, loc = window.location) {
  const url = new URL(loc.href);
  url.search = "";
  url.hash = "p=" + encodeState(preset);
  return url.toString();
}

export function catalogUrl(name, loc = window.location) {
  const url = new URL(loc.href);
  url.search = "";
  url.hash = "preset=" + encodeURIComponent(name);
  return url.toString();
}

export function writeShareHash(preset, loc = window.location) {
  const next = "#p=" + encodeState(preset);
  if (loc.hash === next && loc.search === "") return;
  history.replaceState(null, "", loc.pathname + next);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Only the picker can safely treat unreadable storage as an empty collection.
function readLocalPresets() {
  const raw = localStorage.getItem(STORE_KEY);
  const data = raw === null ? {} : JSON.parse(raw);
  if (!isRecord(data)) throw new Error("Could not read local presets.");
  return data;
}

export function listLocalPresets() {
  try {
    return readLocalPresets();
  } catch {
    return {};
  }
}

export function saveLocalPreset(name, preset) {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Name the preset before saving.");
  const saved = { ...preset, name: trimmed, savedAt: Date.now() };
  localStorage.setItem(STORE_KEY, JSON.stringify({ ...readLocalPresets(), [trimmed]: saved }));
  return trimmed;
}

export function deleteLocalPreset(name) {
  const all = readLocalPresets();
  delete all[name];
  localStorage.setItem(STORE_KEY, JSON.stringify(all));
}

const BANK_TYPE = "lorenz-preset-bank";

export function exportPresetBank() {
  const presets = Object.values(readLocalPresets());
  if (!presets.length) throw new Error("Save a local preset before exporting a bank.");
  return { type: BANK_TYPE, v: 1, presets };
}

function numberedCopyName(original, merged, incoming) {
  let number = 2;
  let candidate;
  do {
    const suffix = ` (${number++})`;
    candidate = original.slice(0, 64 - suffix.length) + suffix;
  } while (merged.has(candidate) || incoming.has(candidate));
  return candidate;
}

export function prepareBankImport(bank) {
  if (bank?.type !== BANK_TYPE || bank.v !== 1 ||
      !Array.isArray(bank.presets) || !bank.presets.length) {
    throw new Error("Choose a preset bank created with Export All.");
  }
  const names = new Set();
  for (const preset of bank.presets) {
    const { name, params, v } = preset ?? {};
    if (typeof name !== "string" || !name.trim() || name !== name.trim() ||
        names.has(name) || ![1, 2].includes(v) || !isRecord(params) ||
        !Object.keys(params).some(key => CONTROL_IDS.includes(key) || key === "sigma")) {
      throw new Error("Bank contains an invalid preset or repeated name. Nothing imported.");
    }
    names.add(name);
  }

  const local = readLocalPresets();
  const conflicts = [...names].filter(name => Object.hasOwn(local, name));
  return {
    count: names.size,
    conflicts,
    commit(policy = "skip") {
      if (!["skip", "replace", "both"].includes(policy)) throw new Error("Unknown duplicate policy.");
      const merged = new Map(Object.entries(local));
      let imported = 0;
      for (const preset of bank.presets) {
        let name = preset.name;
        if (merged.has(name)) {
          if (policy === "skip") continue;
          if (policy === "both") name = numberedCopyName(name, merged, names);
        }
        merged.set(name, { ...preset, name });
        imported++;
      }
      // Another tab may have saved a preset while the preview was open.
      if (JSON.stringify(readLocalPresets()) !== JSON.stringify(local)) {
        throw new Error("Local presets changed. Open the bank again to review.");
      }
      if (imported) localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(merged)));
      return imported;
    },
  };
}

export async function fetchCatalogIndex() {
  const url = new URL("presets/index.json", window.location.href);
  const res = await fetch(url);
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

export async function fetchCatalogPreset(name) {
  const safe = name.replace(/[^a-z0-9_-]/gi, "");
  if (!safe) throw new Error("Unknown preset.");
  const url = new URL(`presets/${safe}.json`, window.location.href);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Preset “${name}” was not found.`);
  return res.json();
}
