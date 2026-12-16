import assert from "node:assert/strict";
import test from "node:test";
import defaultPreset from "../presets/default.json" with { type: "json" };
import trioPreset from "../presets/trio.json" with { type: "json" };
import {
  applyPresetToDom,
  capturePreset,
  presetInitial,
  catalogUrl,
  decodeState,
  deleteLocalPreset,
  encodeState,
  exportPresetBank,
  prepareBankImport,
  fetchCatalogIndex,
  fetchCatalogPreset,
  listLocalPresets,
  normalizePreset,
  parseLocation,
  saveLocalPreset,
  shareUrl,
  writeShareHash,
} from "../js/presets.js";

async function withGlobals(overrides, run) {
  const originals = new Map();
  for (const [name, value] of Object.entries(overrides)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    });
  }
  try {
    return await run();
  } finally {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem(key) {
      return Object.hasOwn(data, key) ? data[key] : null;
    },
    setItem(key, value) {
      data[key] = value;
    },
  };
}

const location = {
  href: "https://example.com/chaos/?old=1#old",
  hash: "#old",
  search: "?old=1",
  pathname: "/chaos/",
  origin: "https://example.com",
};

test("preset state round-trips booleans, zeros, and Unicode", () => {
  const preset = {
    ...trioPreset,
    name: "Rössler 🎵",
  };
  const roundTrip = decodeState(encodeState(preset));

  assert.deepEqual(roundTrip, preset);
  assert.equal(roundTrip.params.voice2Enable, true);
  assert.equal(roundTrip.params.timingInfluence, 0);
});

test("parseLocation reads inline presets from hashes and queries", () => {
  const payload = encodeState(defaultPreset);
  const fromHash = parseLocation({
    ...location,
    hash: `#p=${payload}`,
    search: "",
  });
  const fromQuery = parseLocation({
    ...location,
    hash: "",
    search: `?p=${payload}`,
  });

  assert.deepEqual(fromHash, { type: "inline", preset: defaultPreset });
  assert.deepEqual(fromQuery, fromHash);
});

test("parseLocation handles named, missing, and invalid presets", () => {
  assert.deepEqual(
    parseLocation({ ...location, hash: "#preset=trio", search: "" }),
    { type: "named", name: "trio" },
  );
  assert.deepEqual(
    parseLocation({ ...location, hash: "", search: "?preset=default" }),
    { type: "named", name: "default" },
  );
  assert.deepEqual(parseLocation({ ...location, hash: "", search: "" }), {
    type: "none",
  });
  assert.deepEqual(
    parseLocation({ ...location, hash: "#p=not-valid-json", search: "" }),
    { type: "error", error: "Could not read the preset in this link." },
  );
});

test("share and catalog URLs discard queries and encode their payloads", () => {
  const shared = new URL(shareUrl(trioPreset, location));
  const catalog = new URL(catalogUrl("space trio/β", location));

  assert.equal(shared.origin + shared.pathname, "https://example.com/chaos/");
  assert.equal(shared.search, "");
  assert.deepEqual(decodeState(shared.hash.slice(3)), trioPreset);
  assert.equal(catalog.search, "");
  assert.equal(catalog.hash, "#preset=space%20trio%2F%CE%B2");
});

test("presets retain custom starting points without seed controls", async () => {
  const defaults = { x: 1, y: 1, z: 1 };
  assert.deepEqual(presetInitial({}, defaults), defaults);
  const initial = presetInitial({ x0: 0.100001, y0: 0, z0: -1 }, defaults);
  assert.deepEqual(initial, { x: 0.100001, y: 0, z: -1 });
  await withGlobals({ document: { getElementById: () => null } }, () => {
    const saved = decodeState(encodeState(capturePreset("Replay", initial)));
    assert.deepEqual(presetInitial(saved.params, defaults), initial);
  });
});

test("capturePreset reads supported DOM control values", async () => {
  const controls = {
    systemId: { type: "select-one", value: "rossler" },
    voice1Enable: { type: "checkbox", checked: true },
    root: { type: "select-one", value: "D" },
  };
  const attractorControls = [
    { value: "0.25", dataset: { attractorParam: "a" } },
    { value: "not-a-number", dataset: { attractorParam: "b" } },
  ];
  await withGlobals(
    {
      document: {
        getElementById(id) {
          return controls[id] ?? null;
        },
        querySelectorAll() {
          return attractorControls;
        },
      },
    },
    () => {
      assert.deepEqual(capturePreset("Example"), {
        v: 2,
        name: "Example",
        params: {
          systemId: "rossler",
          root: "D",
          voice1Enable: true,
          attractorParams: {
            a: 0.25,
            b: "not-a-number",
          },
        },
      });
      assert.equal(capturePreset().name, undefined);
    },
  );
});

test("legacy presets migrate to Lorenz system parameters", () => {
  assert.deepEqual(
    normalizePreset({
      v: 1,
      params: { sigma: 12, rho: 30, beta: 2.5, root: "E" },
    }),
    {
      v: 2,
      params: {
        systemId: "lorenz",
        attractorParams: { sigma: 12, rho: 30, beta: 2.5 },
        root: "E",
      },
    },
  );
});

test("applyPresetToDom updates checkboxes and values", async () => {
  const controls = {
    voice1Enable: { type: "checkbox", checked: false },
    root: { type: "text", value: "" },
    scale: { type: "text", value: "major" },
  };
  await withGlobals(
    {
      document: {
        getElementById(id) {
          return controls[id] ?? null;
        },
      },
    },
    () => {
      applyPresetToDom({
        params: {
          voice1Enable: 1,
          root: "F#",
          scale: null,
          missing: "ignored",
        },
      });
      assert.equal(controls.voice1Enable.checked, true);
      assert.equal(controls.root.value, "F#");
      assert.equal(controls.scale.value, "");
      assert.doesNotThrow(() => applyPresetToDom(null));
    },
  );
});

test("writeShareHash only replaces a changed location", async () => {
  const calls = [];
  const preset = { v: 1, params: { root: "C" } };
  const nextHash = `#p=${encodeState(preset)}`;

  await withGlobals(
    {
      history: {
        replaceState(...args) {
          calls.push(args);
        },
      },
    },
    () => {
      writeShareHash(preset, {
        ...location,
        hash: nextHash,
        search: "",
      });
      assert.equal(calls.length, 0);

      writeShareHash(preset, location);
      assert.deepEqual(calls, [[null, "", `/chaos/${nextHash}`]]);
    },
  );
});

test("local presets can be listed, saved, and deleted", async () => {
  const storage = memoryStorage();
  await withGlobals({ localStorage: storage }, () => {
    assert.deepEqual(listLocalPresets(), {});
    assert.equal(
      saveLocalPreset("  My preset  ", { v: 1, params: { root: "A" } }),
      "My preset",
    );

    const saved = listLocalPresets()["My preset"];
    assert.equal(saved.name, "My preset");
    assert.equal(saved.params.root, "A");
    assert.ok(Number.isFinite(saved.savedAt));

    deleteLocalPreset("My preset");
    assert.deepEqual(listLocalPresets(), {});
    assert.throws(() => saveLocalPreset("  ", {}), /Name the preset/);
  });
});

test("listLocalPresets tolerates invalid or inaccessible storage", async () => {
  await withGlobals(
    { localStorage: memoryStorage({ "lorenz.presets.v1": "{broken" }) },
    () => assert.deepEqual(listLocalPresets(), {}),
  );
  await withGlobals(
    {
      localStorage: {
        getItem() {
          throw new Error("blocked");
        },
      },
    },
    () => assert.deepEqual(listLocalPresets(), {}),
  );
});

test("fetchCatalogIndex returns catalog arrays and handles bad responses", async () => {
  const responses = [
    { ok: false },
    { ok: true, json: async () => ({ invalid: true }) },
    { ok: true, json: async () => ["default", "trio"] },
  ];
  const urls = [];
  await withGlobals(
    {
      window: { location: { href: "https://example.com/chaos/" } },
      fetch: async (url) => {
        urls.push(url.toString());
        return responses.shift();
      },
    },
    async () => {
      assert.deepEqual(await fetchCatalogIndex(), []);
      assert.deepEqual(await fetchCatalogIndex(), []);
      assert.deepEqual(await fetchCatalogIndex(), ["default", "trio"]);
      assert.ok(
        urls.every((url) => url === "https://example.com/chaos/presets/index.json"),
      );
    },
  );
});

test("fetchCatalogPreset sanitizes names and reports failures", async () => {
  const urls = [];
  const responses = [
    { ok: false },
    { ok: true, json: async () => trioPreset },
  ];
  await withGlobals(
    {
      window: { location: { href: "https://example.com/chaos/" } },
      fetch: async (url) => {
        urls.push(url.toString());
        return responses.shift();
      },
    },
    async () => {
      await assert.rejects(fetchCatalogPreset("***"), /Unknown preset/);
      await assert.rejects(fetchCatalogPreset("missing!"), /was not found/);
      assert.deepEqual(await fetchCatalogPreset("../trio"), trioPreset);
      assert.deepEqual(urls, [
        "https://example.com/chaos/presets/missing.json",
        "https://example.com/chaos/presets/trio.json",
      ]);
    },
  );
});

test("legacy presets restore free timing and clear previous mixer settings", async () => {
  const controls = {
    timingInfluence: { type: "range", value: "1" },
    voice1Mute: { type: "checkbox", checked: true },
    voice2Solo: { type: "checkbox", checked: true },
    voice3Level: { type: "range", value: "0.2" },
  };
  await withGlobals({ document: { getElementById: id => controls[id] } }, () => {
    applyPresetToDom({ params: { quantize: false, timingInfluence: 0.75 } });
    assert.equal(controls.timingInfluence.value, "0");
    assert.equal(controls.voice1Mute.checked, false);
    assert.equal(controls.voice2Solo.checked, false);
    assert.equal(controls.voice3Level.value, "1");
    applyPresetToDom({ params: { quantize: true, timingInfluence: 0.75, voice2Solo: true, voice3Level: 0 } });
    const { params } = capturePreset();
    assert.equal(params.timingInfluence, 0.75);
    assert.equal(params.voice2Solo, true);
    assert.equal(params.voice3Level, 0);
  });
});

test("voice ranges survive share links and reset on legacy preset load", async () => {
  const controls = {
    voice2OctaveMin: { type: "number", defaultValue: "3", value: "0" },
    voice2OctaveMax: { type: "number", defaultValue: "4", value: "3" },
    voice2DurationMinMs: { type: "number", defaultValue: "60", value: "250" },
    voice2DurationMaxMs: { type: "number", defaultValue: "320", value: "250" },
  };
  await withGlobals({ document: { getElementById: id => controls[id] } }, () => {
    const saved = decodeState(encodeState(capturePreset()));
    applyPresetToDom(defaultPreset);
    assert.deepEqual(Object.values(controls).map(el => el.value), ["3", "4", "60", "320"]);
    applyPresetToDom(trioPreset);
    assert.deepEqual(Object.values(controls).map(el => el.value), ["4", "6", "60", "320"]);
    applyPresetToDom(saved);
    assert.deepEqual(Object.values(controls).map(el => el.value), ["0", "3", "250", "250"]);
  });
});

test("every voice preserves noise, snare and kick through share links", async () => {
  const controls = { voice1Wave: {}, voice2Wave: {}, voice3Wave: {} };
  await withGlobals({ document: { getElementById: id => controls[id] } }, () => {
    for (const sound of ["noise", "snare", "kick"]) {
      for (const control of Object.values(controls)) control.value = sound;
      const saved = decodeState(encodeState(capturePreset()));
      applyPresetToDom(trioPreset);
      assert.equal(controls.voice3Wave.value, "snare");
      applyPresetToDom(saved);
      for (const control of Object.values(controls)) assert.equal(control.value, sound);
    }
  });
});

test("a JSON bank transfers saved settings and names between browsers", async () => {
  const source = await withGlobals({ localStorage: memoryStorage() }, () => {
    assert.throws(exportPresetBank, /Save a local preset/);
    saveLocalPreset("夜 🎹", trioPreset);
    saveLocalPreset("__proto__", defaultPreset);
    return { json: JSON.stringify(exportPresetBank()), saved: listLocalPresets() };
  });
  await withGlobals({ localStorage: memoryStorage() }, () => {
    const preview = prepareBankImport(JSON.parse(source.json));
    assert.deepEqual(listLocalPresets(), {});
    assert.deepEqual(preview.conflicts, []);
    assert.equal(preview.commit(), 2);
    assert.deepEqual(listLocalPresets(), source.saved);
  });
});

test("bank conflicts skip by default, keep both without stealing names, or replace", async () => {
  const bank = await withGlobals({ localStorage: memoryStorage() }, () => {
    saveLocalPreset("Jam", trioPreset);
    saveLocalPreset("Jam (2)", defaultPreset);
    return exportPresetBank();
  });
  for (const policy of [undefined, "both", "replace"]) {
    await withGlobals({ localStorage: memoryStorage() }, () => {
      saveLocalPreset("Jam", defaultPreset);
      saveLocalPreset("Other", defaultPreset);
      const preview = prepareBankImport(bank);
      assert.deepEqual(preview.conflicts, ["Jam"]);
      assert.equal(preview.commit(policy), policy ? 2 : 1);
      const saved = listLocalPresets();
      assert.deepEqual(saved.Other.params, defaultPreset.params);
      assert.deepEqual(saved.Jam.params, policy === "replace" ? trioPreset.params : defaultPreset.params);
      assert.deepEqual(saved["Jam (2)"].params, defaultPreset.params);
      if (policy === "both") assert.deepEqual(saved["Jam (3)"].params, trioPreset.params);
    });
  }
});

test("invalid banks, concurrent saves and quota errors leave local presets intact", async () => {
  const storage = memoryStorage();
  await withGlobals({ localStorage: storage }, () => {
    saveLocalPreset("Original", defaultPreset);
    const bank = exportPresetBank();
    const before = listLocalPresets();
    for (const invalid of [defaultPreset, { ...bank, v: 99 }, { ...bank, presets: [] },
      { ...bank, presets: [...bank.presets, ...bank.presets] },
      { ...bank, presets: [...bank.presets, { v: 2, name: "Bad", params: [] }] }]) {
      assert.throws(() => prepareBankImport(invalid));
    }
    assert.deepEqual(listLocalPresets(), before);
    const preview = prepareBankImport(bank);
    saveLocalPreset("Other tab", trioPreset);
    const latest = listLocalPresets();
    assert.throws(() => preview.commit("replace"), /changed/);
    storage.setItem = () => { throw new Error("quota"); };
    assert.throws(() => prepareBankImport(bank).commit("both"), /quota/);
    assert.deepEqual(listLocalPresets(), latest);
  });
});
