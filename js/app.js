import { ATTRACTOR_SYSTEMS, ChaoticAttractor } from "./attractors.js";
import { ChaosAnalyzer } from "./chaos-analyzer.js";
import { EventGenerator } from "./event-generator.js";
import { MusicalMapper, NOTE_NAMES, SCALE_LABELS, SCALES } from "./musical-mapper.js";
import { Sequencer } from "./sequencer.js";
import { AudioEngine } from "./audio-engine.js";
import { MidiEngine } from "./midi-engine.js";
import { ChaosEngine } from "./engine.js";
import { Visualizer } from "./visualizer.js";
import { installPluginHost } from "./plugin-host.js";
import {
  applyPresetToDom,
  capturePreset as captureControls,
  presetInitial,
  deleteLocalPreset,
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
} from "./presets.js";

const $ = (id) => document.getElementById(id);

const hostMode = typeof location !== "undefined"
  && (location.protocol === "juce:" || location.hostname === "juce.backend");
const standalone = hostMode && window.__JUCE__?.initialisationData?.standalone?.[0] === true;
let publishPreset = () => {};

if (["localhost", "127.0.0.1", "::1"].includes(window.location.hostname)) {
  $("buildStamp").textContent = "[local]";
}

function fillSelect(el, entries, selected) {
  el.innerHTML = "";
  for (const [value, label] of entries) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    if (value === selected) opt.selected = true;
    el.appendChild(opt);
  }
}

function rangeText(input, digits) {
  const n = Number(input.value);
  if (input.dataset.attractorParam?.startsWith("freq")) return n.toFixed(digits) + "×";
  if (input.id === "bpm") return n.toFixed(digits) + " BPM";
  if (input.id === "timingInfluence" || input.id.endsWith("Level")) return Math.round(n * 100) + "%";
  return n.toFixed(digits);
}

function bindRange(id, digits = 2) {
  const input = $(id);
  const out = $(id + "Out");
  const paint = () => {
    if (!out) return;
    out.textContent = rangeText(input, digits);
  };
  input.addEventListener("input", paint);
  paint();
  return input;
}

function degreeWeights(kind, scaleName) {
  const n = (SCALES[scaleName] ?? SCALES.minor).length;
  if (kind === "tonic") return Array.from({ length: n }, (_, i) => (i === 0 || i === Math.floor(n / 2) ? 3 : 1));
  if (kind === "color") return Array.from({ length: n }, (_, i) => (i === 0 ? 1 : 2));
  return Array.from({ length: n }, () => 1);
}

function num(id) {
  return Number($(id).value);
}

const ranges = [
  ["dt", 4],
  ["speed", 2],
  ["lobeAOctave", 0],
  ["lobeBOctave", 0],
  ["lobeAVel", 2],
  ["lobeBVel", 2],
  ["lobeADur", 2],
  ["lobeBDur", 2],
  ["lobeAPan", 2],
  ["lobeBPan", 2],
  ["bpm", 0],
  ["timingInfluence", 2],
  ["zThreshold", 1],
  ["attack", 3],
  ["decay", 2],
  ["sustain", 2],
  ["release", 2],
  ["cutoff", 0],
  ["resonance", 1],
  ["master", 2],
  ...[1, 2, 3].map(i => [`voice${i}Level`, 2]),
  ["modulateFilter", 2],
  ["modulatePan", 2],
  ["modulateFm", 2],
];

for (const [id, digits] of ranges) bindRange(id, digits);

fillSelect(
  $("root"),
  NOTE_NAMES.map((n) => [n, n]),
  "C",
);
fillSelect($("scale"), Object.entries(SCALE_LABELS), "pentatonic-minor");
fillSelect($("lobeAScale"), [["", "inherit"], ...Object.entries(SCALE_LABELS)], "");
fillSelect($("lobeBScale"), [["", "inherit"], ...Object.entries(SCALE_LABELS)], "");
fillSelect(
  $("systemId"),
  Object.values(ATTRACTOR_SYSTEMS).map(({ id, label }) => [id, label]),
  "lorenz",
);

const attractor = new ChaoticAttractor();
let initial = attractor.definition.initial;

function capturePreset(name) {
  return captureControls(name, initial);
}

const analyzer = new ChaosAnalyzer();
const audio = new AudioEngine();
const midi = new MidiEngine({ onChange: refreshMidiOutputs });
const sequencer = new Sequencer();
const viewButtons = document.querySelectorAll(".projection-switch button");
const visualizer = new Visualizer({
  attractor: $("attractor"),
  timeline: $("timeline"),
  onViewChange(active) {
    for (const button of viewButtons) {
      button.setAttribute("aria-pressed", String(button.dataset.view === active));
    }
  },
});

for (const button of viewButtons) {
  button.addEventListener("click", () => {
    const view = button.dataset.view;
    visualizer.setProjection(view);
    if ($("projection").value === view) return;
    $("projection").value = view;
    if (hostMode) publishPreset(false);
    else scheduleUrlSync();
  });
}

const mappers = new Map([1, 2, 3].map(i => [`voice-${i}`, new MusicalMapper()]));

function voiceMapping(i) {
  const prefix = `voice${i}`;
  return {
    octaveRange: [num(prefix + "OctaveMin"), num(prefix + "OctaveMax")],
    durationRange: [num(prefix + "DurationMinMs") / 1000, num(prefix + "DurationMaxMs") / 1000],
  };
}

function normalizeVoiceRange(prefix, edited, unit = "") {
  const low = $(prefix + "Min" + unit);
  const high = $(prefix + "Max" + unit);
  for (const input of [low, high]) {
    const value = Math.round(Number(input.value || input.defaultValue));
    input.value = Math.max(+input.min, Math.min(+input.max, value));
  }
  if (+low.value > +high.value) {
    if (edited === high) low.value = high.value;
    else high.value = low.value;
  }
  return low.value === high.value ? low.value : low.value + "–" + high.value;
}

function updateVoiceRanges(edited) {
  for (const i of [1, 2, 3]) {
    const prefix = `voice${i}`;
    const octaves = normalizeVoiceRange(prefix + "Octave", edited);
    const duration = normalizeVoiceRange(prefix + "Duration", edited, "Ms");
    $(prefix + "Range").textContent = `Octaves ${octaves} · ${duration} ms`;
  }
}

updateVoiceRanges();

const generator = new EventGenerator([]);

function renderAttractorParameters(systemId, values = {}) {
  const definition = ATTRACTOR_SYSTEMS[systemId] ?? ATTRACTOR_SYSTEMS.lorenz;
  const container = $("attractorParams");
  $("lissajousHint").hidden = definition.id !== "circle";
  container.innerHTML = "";
  for (const [key, spec] of Object.entries(definition.params)) {
    const field = document.createElement("div");
    field.className = "field";

    const label = document.createElement("label");
    label.className = "lbl";
    label.htmlFor = `systemParam-${key}`;
    label.textContent = spec.label;

    const input = document.createElement("input");
    input.type = "range";
    input.id = `systemParam-${key}`;
    input.dataset.attractorParam = key;
    input.min = String(spec.min);
    input.max = String(spec.max);
    input.step = String(spec.step);
    input.value = String(values[key] ?? spec.value);

    const output = document.createElement("output");
    output.id = `${input.id}Out`;

    field.append(label, input, output);
    container.appendChild(field);
    bindRange(input.id, spec.digits);
  }
}

function resetSystemControls(systemId) {
  const definition = ATTRACTOR_SYSTEMS[systemId] ?? ATTRACTOR_SYSTEMS.lorenz;
  renderAttractorParameters(definition.id);
  configureSystemRanges(definition);
  $("dt").value = String(definition.dt);
  initial = definition.initial;
  $("zThreshold").value = String(definition.zThreshold);
  refreshRangeOutputs();
}

function configureSystemRanges(definition) {
  const [zLo, zHi] = definition.viewBounds.z;
  const threshold = $("zThreshold");
  threshold.min = String(zLo);
  threshold.max = String(zHi);
  threshold.step = String(Math.max(0.01, (zHi - zLo) / 200));
}

function attractorParamsFromUI() {
  return Object.fromEntries(
    [...document.querySelectorAll("[data-attractor-param]")].map((input) => [
      input.dataset.attractorParam,
      Number(input.value),
    ]),
  );
}

renderAttractorParameters("lorenz");

const debugRows = [];
let noteCount = 0;
let playing = false;
let paused = false;
let idle = true;
let hydrating = false;
let urlSyncTimer = 0;
let catalog = [];

function voicesFromUI() {
  return [
    {
      id: "voice-1",
      name: "Bass",
      enabled: $("voice1Enable").checked,
      eventTypes: ["x-crossing"],
      instrument: "bass",
      waveform: $("voice1Wave").value,
    },
    {
      id: "voice-2",
      name: "Lead",
      enabled: $("voice2Enable").checked,
      eventTypes: ["y-max", "y-min"],
      instrument: "lead",
      waveform: $("voice2Wave").value,
    },
    {
      id: "voice-3",
      name: "Percussion",
      enabled: $("voice3Enable").checked,
      eventTypes: ["z-threshold"],
      instrument: "perc",
      waveform: $("voice3Wave").value,
    },
  ];
}

function applyAttractorFromUI() {
  const systemId = $("systemId").value;
  const config = {
    ...attractorParamsFromUI(),
    dt: num("dt"),
    ...initial,
  };
  if (attractor.systemId !== systemId) attractor.setSystem(systemId, config);
  else attractor.setParams(config);
}

function applyMappingFromUI() {
  const scaleName = $("scale").value;
  const system = ATTRACTOR_SYSTEMS[$("systemId").value] ?? ATTRACTOR_SYSTEMS.lorenz;
  const shared = {
    rootName: $("root").value,
    scaleName,
    bounds: system.bounds,
    xCenter: system.xCenter ?? 0,
    lobeA: {
      octaveOffset: num("lobeAOctave"),
      velocityScale: num("lobeAVel"),
      durationScale: num("lobeADur"),
      pan: num("lobeAPan"),
      scale: $("lobeAScale").value || null,
      degreeWeights: degreeWeights($("lobeAWeights").value, $("lobeAScale").value || scaleName),
    },
    lobeB: {
      octaveOffset: num("lobeBOctave"),
      velocityScale: num("lobeBVel"),
      durationScale: num("lobeBDur"),
      pan: num("lobeBPan"),
      scale: $("lobeBScale").value || null,
      degreeWeights: degreeWeights($("lobeBWeights").value, $("lobeBScale").value || scaleName),
    },
  };
  for (const i of [1, 2, 3]) {
    mappers.get(`voice-${i}`).setConfig({ ...shared, ...voiceMapping(i) });
  }
}

function applyAudioFromUI() {
  const synth = {
    attack: num("attack"),
    decay: num("decay"),
    sustain: num("sustain"),
    release: num("release"),
    cutoff: num("cutoff"),
    resonance: num("resonance"),
    amplitude: 0.38,
    mono: true,
  };
  audio.configureVoice("voice-1", { ...synth, waveform: $("voice1Wave").value, mono: true });
  audio.configureVoice("voice-2", { ...synth, waveform: $("voice2Wave").value, amplitude: 0.22, mono: true });
  audio.configureVoice("voice-3", { ...synth, waveform: $("voice3Wave").value, amplitude: 0.28, mono: false, attack: 0.001, release: 0.08 });
  const solo = [1, 2, 3].some(i => $(`voice${i}Enable`).checked && $(`voice${i}Solo`).checked);
  for (const i of [1, 2, 3]) {
    const muted = $(`voice${i}Mute`).checked || (solo && !$(`voice${i}Solo`).checked);
    audio.setVoiceLevel(`voice-${i}`, muted ? 0 : num(`voice${i}Level`));
  }
  audio.setMasterGain(num("master"));
}

function applyMidiFromUI() {
  engine.internalAudioEnabled = $("internalAudio").checked;
  midi.setConfig({
    enabled: $("midiEnable").checked,
    channels: {
      "voice-1": num("midiChannel1"),
      "voice-2": num("midiChannel2"),
      "voice-3": num("midiChannel3"),
    },
  });
}

function updateControls() {
  for (const i of [1, 2, 3]) {
    $(`voice${i}Solo`).disabled = !$(`voice${i}Enable`).checked;
  }
  $("zThreshold").closest(".field").hidden = !$("voice3Enable").checked;
  $("quantize").checked = num("timingInfluence") > 0;
  $("grid").disabled = !$("quantize").checked;
  $("bpm").disabled = (hostMode && !standalone) || !$("quantize").checked;
  $("debugPanel").classList.toggle("hidden", !$("diagnostics").checked);
}

function applyAll() {
  if (hydrating) return;
  updateControls();
  applyAttractorFromUI();
  applyMappingFromUI();
  const system = ATTRACTOR_SYSTEMS[$("systemId").value] ?? ATTRACTOR_SYSTEMS.lorenz;
  analyzer.setConfig({
    zThreshold: num("zThreshold"),
    xThreshold: system.xCenter ?? 0,
  });
  sequencer.setConfig({
    bpm: num("bpm"),
    grid: $("grid").value,
    quantize: $("quantize").checked,
    timingInfluence: num("timingInfluence"),
    speed: attractor.playbackSpeed(num("speed")),
  }, playing ? attractor.t : 0);
  generator.setVoices(voicesFromUI());
  engine.modulateFilter = num("modulateFilter");
  engine.modulatePan = num("modulatePan");
  engine.modulateFm = num("modulateFm");
  engine.bounds = (ATTRACTOR_SYSTEMS[$("systemId").value] ?? ATTRACTOR_SYSTEMS.lorenz).bounds;
  visualizer.setSystem(ATTRACTOR_SYSTEMS[$("systemId").value] ?? ATTRACTOR_SYSTEMS.lorenz);
  applyAudioFromUI();
  applyMidiFromUI();
}

function pushDebug(note) {
  const c = note.chaos;
  debugRows.unshift({
    id: c.id,
    t: c.timestamp.toFixed(3),
    dir: c.direction ?? "—",
    x: c.x.toFixed(2),
    y: c.y.toFixed(2),
    z: c.z.toFixed(2),
    vel: c.velocity.toFixed(1),
    pitch: note.noteName,
    midi: note.midi,
    dur: note.duration.toFixed(3),
    voice: note.voiceName,
  });
  if (debugRows.length > 48) debugRows.pop();
  $("debugBody").innerHTML = debugRows
    .map(
      (r) =>
        `<tr><td>${r.id}</td><td>${r.t}</td><td>${r.dir}</td><td>${r.x}</td><td>${r.y}</td><td>${r.z}</td><td>${r.vel}</td><td>${r.pitch}</td><td>${r.midi}</td><td>${r.dur}</td><td>${r.voice}</td></tr>`,
    )
    .join("");
}

const engine = new ChaosEngine({
  attractor,
  analyzer,
  generator,
  mappers,
  sequencer,
  audio,
  midi,
  onPoint(state) {
    // Keep the 4500-point trail longer than even a full quarter-note lookahead.
    // Only thin the display samples. The analyzer still receives every step.
    const last = visualizer.points.at(-1);
    if (!last || state.t - last.t >= sequencer.speed / 2000) visualizer.addPoint(state);
  },
  onNote(note, when) {
    noteCount += 1;
    visualizer.addNote(note, when);
    visualizer.addEvent(note.chaos);
    $("noteReadout").textContent =
      `${note.noteName}  vel ${note.velocity.toFixed(2)}  ${Math.round(note.duration * 1000)}ms  lobe ${note.lobe}  ${note.direction ?? ""}  ${note.voiceName}`;
    $("hudNotes").textContent = String(noteCount);
    $("hudEvents").textContent = String(note.eventNumber);
    if ($("diagnostics").checked) pushDebug(note);
  },
});

function resetSim(clearLog = true) {
  applyAll();
  attractor.reset(initial);
  analyzer.reset();
  visualizer.reset();
  noteCount = 0;
  if (clearLog) {
    debugRows.length = 0;
    $("debugBody").innerHTML = "";
  }
  $("hudNotes").textContent = "0";
  $("hudEvents").textContent = "0";
  $("noteReadout").textContent = playing ? "performing…" : "waiting for play";
}

async function play() {
  if (hostMode) return;
  applyAll();
  if (midi.enabled && !midi.access) await connectMidi();
  await audio.resume();
  applyAudioFromUI();
  if (paused && playing) {
    await audio.ctx.resume();
    paused = false;
    idle = false;
    engine.resume();
    $("playBtn").textContent = "Pause";
    return;
  }
  engine.stop();
  resetSim(true);
  idle = false;
  playing = true;
  paused = false;
  engine.start();
  $("playBtn").textContent = "Pause";
}

function pause() {
  if (hostMode || !playing) return;
  paused = true;
  engine.pause();
  $("playBtn").textContent = "Resume";
  audio.ctx?.suspend();
}

function setStandalonePlaying(active) {
  playing = active;
  window.__JUCE__.backend.emitEvent("playing", active);
  $("playBtn").textContent = active ? "Pause" : "Resume";
}

function reset() {
  if (hostMode) {
    visualizer.reset();
    debugRows.length = 0;
    $("debugBody").innerHTML = "";
    $("hudNotes").textContent = "0";
    $("hudEvents").textContent = "0";
    $("noteReadout").textContent = standalone ? "waiting for play" : "waiting for host play";
    publishPreset(true);
    return;
  }
  engine.stop();
  $("playBtn").textContent = "Play";
  playing = false;
  paused = false;
  idle = true;
  resetSim(true);
}

function setPresetStatus(message) {
  $("presetStatus").textContent = message;
}

function setMidiStatus(message) {
  $("midiStatus").textContent = message;
}

function refreshMidiOutputs() {
  const select = $("midiOutput");
  const selected = midi.output?.id ?? select.value;
  const outputs = midi.outputs();
  select.innerHTML = "";

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = outputs.length ? "Choose a MIDI destination…" : "No MIDI outputs found";
  select.appendChild(placeholder);

  for (const output of outputs) {
    const option = document.createElement("option");
    option.value = output.id;
    const manufacturer = output.manufacturer ? ` — ${output.manufacturer}` : "";
    option.textContent = `${output.name}${manufacturer}`;
    select.appendChild(option);
  }

  select.disabled = !midi.access || outputs.length === 0;
  if (outputs.some((output) => output.id === selected)) {
    select.value = selected;
    midi.setOutput(selected);
  }
}

async function connectMidi() {
  setMidiStatus("Requesting MIDI access…");
  try {
    const outputs = await midi.connect();
    refreshMidiOutputs();
    if (!outputs.length) {
      setMidiStatus("MIDI access granted, but no outputs were found.");
      return;
    }
    if (!midi.output) {
      $("midiOutput").value = outputs[0].id;
      midi.setOutput(outputs[0].id);
    }
    setMidiStatus(`Connected to ${midi.output.name}.`);
  } catch (err) {
    setMidiStatus(err.message || "Could not access MIDI devices.");
  }
}

const picker = $("presetSelect");
const menu = $("presetMenu");
let requestId = 0;

function refreshPresets(selected = picker.value) {
  const names = Object.keys(listLocalPresets()).sort((a, b) => a.localeCompare(b));
  picker.replaceChildren(new Option("Custom", ""));
  picker.options[0].disabled = true;
  for (const [label, entries] of [
    ["Factory presets", catalog.map(item => ["factory:" + item.id, item.name || item.id])],
    ["My presets", names.map(name => ["local:" + name, name])],
  ]) {
    if (!entries.length) continue;
    const group = document.createElement("optgroup");
    group.label = label;
    for (const [id, name] of entries) group.append(new Option(name, id));
    picker.append(group);
  }
  picker.value = selected;
  if (picker.selectedIndex < 0) picker.selectedIndex = 0;
  $("deletePresetBtn").disabled = !picker.value.startsWith("local:");
}

function stepPreset(delta) {
  const count = picker.options.length - 1;
  if (!count) return;
  const current = picker.selectedIndex || (delta > 0 ? count : 1);
  picker.selectedIndex = 1 + (current - 1 + delta + count) % count;
  picker.dispatchEvent(new Event("change"));
}

function refreshRangeOutputs() {
  for (const [id, digits] of ranges) {
    const input = $(id);
    const out = $(id + "Out");
    if (!input || !out) continue;
    out.textContent = rangeText(input, digits);
  }
}

function currentShareUrl() {
  return shareUrl(capturePreset($("presetName").value.trim()));
}

function scheduleUrlSync() {
  if (hostMode || hydrating) return;
  clearTimeout(urlSyncTimer);
  urlSyncTimer = setTimeout(() => {
    writeShareHash(capturePreset($("presetName").value.trim()));
  }, 200);
}

async function copyShareLink() {
  const url = currentShareUrl();
  writeShareHash(capturePreset($("presetName").value.trim()));
  try {
    await navigator.clipboard.writeText(url);
    setPresetStatus("Share link copied. Anyone with it gets this exact setup.");
  } catch {
    window.prompt("Copy this share link:", url);
    setPresetStatus("Copy the link from the prompt.");
  }
}

function adoptPreset(preset, { writeUrl = true, status, echo = true } = {}) {
  clearTimeout(urlSyncTimer);
  const normalized = normalizePreset(preset);
  hydrating = true;
  const systemId = normalized.params.systemId;
  normalized.params.systemId = ATTRACTOR_SYSTEMS[systemId] ? systemId : "lorenz";
  $("systemId").value = normalized.params.systemId;
  initial = presetInitial(normalized.params, ATTRACTOR_SYSTEMS[normalized.params.systemId].initial);
  configureSystemRanges(ATTRACTOR_SYSTEMS[$("systemId").value]);
  renderAttractorParameters($("systemId").value, normalized.params.attractorParams);
  normalized.params.projection = normalized.params.projection === "xz" ? "xz" : "xy";
  applyPresetToDom(normalized);
  visualizer.setProjection($("projection").value);
  updateVoiceRanges();
  updateControls();
  refreshRangeOutputs();
  $("presetName").value = normalized.name || "";
  hydrating = false;
  if (writeUrl && !hostMode) writeShareHash(capturePreset(normalized.name || $("presetName").value.trim()));
  if (hostMode) {
    visualizer.reset();
    if (echo) publishPreset(true);
    if (status) setPresetStatus(status);
    return;
  }
  if (playing && !paused) {
    engine.stop();
    resetSim(true);
    playing = true;
    paused = false;
    idle = false;
    engine.start();
  } else {
    reset();
  }
  if (status) setPresetStatus(status);
}

async function loadFromLocation({ replaceNamedHash = true } = {}) {
  const request = ++requestId;
  const parsed = parseLocation();
  if (parsed.type === "error") {
    setPresetStatus(parsed.error);
    return;
  }
  if (parsed.type === "inline") {
    refreshPresets("");
    adoptPreset(parsed.preset, {
      writeUrl: false,
      status: parsed.preset.name
        ? `Loaded “${parsed.preset.name}” from this link.`
        : "Loaded setup from this link.",
    });
    return;
  }
  if (parsed.type === "named") {
    try {
      const preset = await fetchCatalogPreset(parsed.name);
      if (request !== requestId) return;
      refreshPresets("factory:" + parsed.name);
      adoptPreset(preset, {
        writeUrl: !replaceNamedHash,
        status: `Loaded library preset “${preset.name || parsed.name}”. Short link: #preset=${parsed.name}`,
      });
    } catch (err) {
      setPresetStatus(err.message || "Could not load that preset.");
    }
  }
}

function togglePlay() {
  if (standalone) return setStandalonePlaying(!playing);
  if (playing && !paused) pause();
  else play().catch(err => { $("noteReadout").textContent = err.message; });
}
$("playBtn").addEventListener("click", togglePlay);
if (hostMode && !standalone) $("resetBtn").textContent = "Reset";

const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(active) {
  for (const tab of tabs) {
    tab.tabIndex = active === tab ? 0 : -1;
    tab.setAttribute("aria-selected", String(active === tab));
    $(tab.getAttribute("aria-controls")).hidden = active !== tab;
  }
  active.closest(".controls").scrollTop = 0;
}
tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", event => {
    const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length];
    selectTab(target);
    target.focus();
  });
});
$("resetBtn").addEventListener("click", () => {
  if (standalone) {
    setStandalonePlaying(false);
    $("playBtn").textContent = "Play";
  }
  reset();
});
$("copyLinkBtn").addEventListener("click", copyShareLink);
$("midiConnectBtn").addEventListener("click", connectMidi);
$("midiOutput").addEventListener("change", () => {
  midi.setOutput($("midiOutput").value);
  setMidiStatus(midi.output ? `Connected to ${midi.output.name}.` : "Choose a MIDI destination.");
});
$("systemId").addEventListener("change", () => {
  resetSystemControls($("systemId").value);
  reset();
});

function handleControlChange(event) {
  const el = event.target;
  if (!el.matches("input, select") || el.closest("[data-preset-ui]")) return;
  if (el.closest(".voice-range")) {
    // Wait until the whole number is entered before enforcing paired limits.
    if (event.type !== "change") return;
    updateVoiceRanges(el);
    applyMappingFromUI();
  } else if (el.closest(".channel, .master")) applyAudioFromUI();
  else if (el.id === "speed") sequencer.setSpeed(attractor.playbackSpeed(num("speed")), playing ? attractor.t : 0);
  else if (idle && !playing && !hostMode && el.dataset.attractorParam?.startsWith("freq")) resetSim();
  else if (el.id === "diagnostics") updateControls();
  else applyAll();
  if (hostMode) publishPreset(false);
  else scheduleUrlSync();
}

document.addEventListener("input", handleControlChange);
document.addEventListener("change", handleControlChange);

$("prevPreset").onclick = () => stepPreset(-1);
$("nextPreset").onclick = () => stepPreset(1);
$("saveAsBtn").onclick = () => {
  menu.open = true;
  $("presetName").focus();
  $("presetName").select();
};
document.addEventListener("click", e => {
  if (!menu.contains(e.target) && e.target !== $("saveAsBtn")) menu.open = false;
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && menu.open) {
    menu.open = false;
    menu.querySelector("summary").focus();
  }
});

$("savePresetBtn").addEventListener("click", () => {
  try {
    const value = $("presetName").value.trim();
    if (Object.hasOwn(listLocalPresets(), value) && !confirm(`Replace “${value}”?`)) return;
    const name = saveLocalPreset(value, capturePreset(value));
    refreshPresets("local:" + name);
    if (!hostMode) writeShareHash(capturePreset(name));
    menu.open = false;
    setPresetStatus(`Saved “${name}” locally.`);
  } catch (err) {
    setPresetStatus(err.message);
  }
});

$("deletePresetBtn").onclick = () => {
  if (!picker.value.startsWith("local:")) return;
  const name = picker.value.slice(6);
  if (!confirm(`Delete “${name}” from this browser?`)) return;
  try {
    deleteLocalPreset(name);
  } catch (err) {
    setPresetStatus(err.message);
    return;
  }
  refreshPresets("");
  menu.open = false;
  setPresetStatus(`Deleted “${name}”.`);
};

picker.addEventListener("change", async () => {
  const request = ++requestId;
  const local = picker.value.startsWith("local:");
  const id = picker.value.slice(local ? 6 : 8);
  $("deletePresetBtn").disabled = !local;
  try {
    const preset = local ? listLocalPresets()[id] : await fetchCatalogPreset(id);
    if (request !== requestId) return;
    if (!preset) throw new Error("Preset unavailable.");
    adoptPreset(preset, { writeUrl: local });
    setPresetStatus("");
    if (!local && !hostMode) history.replaceState(null, "", location.pathname + "#preset=" + encodeURIComponent(id));
  } catch (err) {
    refreshPresets("");
    setPresetStatus(err.message);
  }
});

function downloadJson(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$("exportBankBtn").onclick = () => {
  menu.open = false;
  try {
    const bank = exportPresetBank();
    downloadJson(bank, "lorenz-presets.json");
    setPresetStatus(`Exported ${bank.presets.length} local preset${bank.presets.length === 1 ? "" : "s"}.`);
  } catch (err) {
    setPresetStatus(err.message);
  }
};

$("importBankBtn").onclick = () => $("importBankFile").click();
$("importBankFile").onchange = async event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  menu.open = false;
  try {
    const preview = prepareBankImport(JSON.parse(await file.text()));
    const dialog = $("bankDialog");
    const matches = preview.conflicts.length;
    $("bankSummary").textContent = `This bank contains ${preview.count} preset${preview.count === 1 ? "" : "s"}. Your current sound will stay unchanged.`;
    $("bankDuplicates").hidden = !matches;
    $("bankPolicy").value = "skip";
    dialog.querySelector("details").open = false;
    $("bankConflictCount").textContent = `${matches} matching name${matches === 1 ? "" : "s"}`;
    $("bankConflictNames").replaceChildren(...preview.conflicts.map(name => {
      const li = document.createElement("li");
      li.textContent = name;
      return li;
    }));
    dialog.returnValue = "";
    dialog.onclose = () => {
      dialog.onclose = null;
      if (dialog.returnValue !== "import") return;
      try {
        const policy = $("bankPolicy").value;
        const imported = preview.commit(policy);
        const replaced = policy === "replace" && preview.conflicts.some(name => picker.value === "local:" + name);
        refreshPresets(replaced ? "" : picker.value);
        setPresetStatus(`Imported ${imported} of ${preview.count} presets. Skipped ${preview.count - imported}.`);
      } catch (err) {
        setPresetStatus(err.message);
      }
    };
    dialog.showModal();
  } catch (err) {
    setPresetStatus(err instanceof SyntaxError ? "Could not read the preset bank JSON." : err.message);
  }
};

$("exportPresetBtn").addEventListener("click", () => {
  const preset = capturePreset($("presetName").value.trim());
  downloadJson(preset, `${(preset.name || "chaos-preset").replace(/\s+/g, "-")}.json`);
  setPresetStatus("Downloaded preset JSON.");
});

$("importPresetBtn").addEventListener("click", () => $("importPresetFile").click());
$("importPresetFile").addEventListener("change", async () => {
  const file = $("importPresetFile").files[0];
  $("importPresetFile").value = "";
  if (!file) return;
  try {
    const preset = JSON.parse(await file.text());
    if (!preset || typeof preset !== "object" || !preset.params) {
      throw new Error("That file is not a chaos sequencer preset.");
    }
    refreshPresets("");
    menu.open = false;
    adoptPreset(preset, { status: `Imported “${preset.name || file.name}”.` });
  } catch (err) {
    setPresetStatus(err.message || "Could not import that file.");
  }
});

window.addEventListener("hashchange", () => {
  loadFromLocation({ replaceNamedHash: true }).catch((err) => {
    setPresetStatus(err.message || "Could not load that preset.");
  });
});

window.addEventListener("keydown", (e) => {
  if ((hostMode && !standalone) || e.repeat) return;
  if (e.target.matches("input, select, textarea, button, summary")) return;
  if (e.code === "Space") {
    e.preventDefault();
    togglePlay();
  }
});

function hudFrom(state) {
  if (!state) return;
  const system = ATTRACTOR_SYSTEMS[$("systemId").value] ?? ATTRACTOR_SYSTEMS.lorenz;
  const isA = state.x < (system.xCenter ?? 0);
  $("hudT").textContent = state.t.toFixed(3);
  $("hudX").textContent = state.x.toFixed(2);
  $("hudY").textContent = state.y.toFixed(2);
  $("hudZ").textContent = state.z.toFixed(2);
  $("hudLobe").textContent = isA ? "A" : "B";
  $("stateA").classList.toggle("active", isA);
  $("stateB").classList.toggle("active", !isA);
  $("hudLobe").parentElement.className = isA ? "a" : "b";
}

function frame() {
  if (idle && !playing) {
    const previewSteps = Math.min(80, Math.ceil(0.04 / attractor.dt));
    for (let i = 0; i < previewSteps; i++) visualizer.addPoint(attractor.step());
    visualizer.setPlayback(attractor.t);
    visualizer.draw(0);
    hudFrom(attractor);
  } else if (playing && audio.ctx) {
    const simulationNow = sequencer.audioToSimulation(audio.currentTime);
    visualizer.setPlayback(simulationNow);
    visualizer.draw(audio.currentTime);
    const pts = visualizer.points;
    let shown = pts[0];
    for (let i = pts.length - 1; i >= 0; i--) {
      if (pts[i].t <= simulationNow) {
        shown = pts[i];
        break;
      }
    }
    hudFrom(shown);
  } else {
    visualizer.draw(0);
  }
  requestAnimationFrame(frame);
}

refreshPresets();
if (hostMode && window.__JUCE__?.backend) {
  if (standalone) {
    document.body.classList.add("standalone");
    $("playBtn").classList.remove("browser-only");
  }
  document.body.classList.add("plugin-host");
  applyAll();
  const host = installPluginHost({
    standalone,
    backend: window.__JUCE__.backend,
    visualizer,
    capture: () => capturePreset($("presetName").value.trim()),
    adopt: adoptPreset,
    setReadout: (message) => {
      $("noteReadout").textContent = message;
    },
    hudFrom,
    pushDebug: (note) => {
      if ($("diagnostics").checked) pushDebug(note);
    },
    refreshRangeOutputs,
    num,
  });
  publishPreset = host.publish;
} else {
  applyAll();
  resetSim(true);
  requestAnimationFrame(frame);
}
const catalogLoad = fetchCatalogIndex();
const locationLoad = loadFromLocation();

try {
  const items = await catalogLoad;
  catalog = items;
  const parsed = parseLocation();
  refreshPresets(parsed.type === "named" ? "factory:" + parsed.name : picker.value);
} catch {
  // The app remains usable without the optional preset catalog.
}

await locationLoad;
