import assert from "node:assert/strict";
import test from "node:test";
import { ATTRACTOR_SYSTEMS, ChaoticAttractor } from "../js/attractors.js";
import { ChaosAnalyzer } from "../js/chaos-analyzer.js";
import { EventGenerator } from "../js/event-generator.js";
import {
  midiToFreq,
  midiToName,
  MusicalMapper,
  noteNameToMidi,
} from "../js/musical-mapper.js";

const LORENZ = ATTRACTOR_SYSTEMS.lorenz;

function chaosEvent(overrides = {}) {
  return {
    type: "x-crossing",
    timestamp: 1,
    x: 2,
    y: 4,
    z: 25,
    velocity: 30,
    distance: 24,
    lobe: "B",
    ...overrides,
  };
}

test("Lorenz attractor uses defaults and computes derivatives", () => {
  const attractor = new ChaoticAttractor("lorenz");

  assert.deepEqual(attractor.params, { sigma: 10, rho: 28, beta: 8 / 3 });
  assert.deepEqual(
    {
      dt: attractor.dt,
      x: attractor.x,
      y: attractor.y,
      z: attractor.z,
    },
    {
      dt: LORENZ.dt,
      ...LORENZ.initial,
    },
  );
  assert.deepEqual(attractor.derivatives(1, 2, 3), {
    dx: 10,
    dy: 23,
    dz: -6,
  });
});

test("Lorenz trajectory remains bounded and deterministic", () => {
  const first = new ChaoticAttractor("lorenz");
  const replay = new ChaoticAttractor("lorenz");

  for (let i = 0; i < 8000; i++) {
    first.step();
    replay.step();
  }

  assert.deepEqual(first.state(), replay.state());
  assert.ok([first.x, first.y, first.z].every(Number.isFinite));
  assert.ok(Math.abs(first.x) < 40);
  assert.ok(Math.abs(first.y) < 50);
  assert.ok(first.z > -5);
  assert.ok(first.z < 60);
});

test("nearby Lorenz trajectories diverge", () => {
  const first = new ChaoticAttractor("lorenz", { x: 0.1 });
  const perturbed = new ChaoticAttractor("lorenz", { x: 0.1 + 1e-6 });

  for (let i = 0; i < 6000; i++) {
    first.step();
    perturbed.step();
  }

  const drift = Math.hypot(
    first.x - perturbed.x,
    first.y - perturbed.y,
    first.z - perturbed.z,
  );
  assert.ok(drift > 1, `expected chaotic divergence, got ${drift}`);
});

test("reset and clone preserve the intended Lorenz state", () => {
  const attractor = new ChaoticAttractor("lorenz", { sigma: 12, x: 2, y: 3, z: 4 });
  attractor.step();
  const clone = attractor.clone();

  assert.deepEqual(clone.state(), attractor.state());
  clone.step();
  assert.notDeepEqual(clone.state(), attractor.state());

  assert.deepEqual(attractor.reset({ y: 8 }), {
    x: 2,
    y: 8,
    z: 4,
    t: 0,
    dx: 72,
    dy: 40,
    dz: 2 * 8 - (8 / 3) * 4,
  });
});

test("chaos analyzer interpolates crossings and tracks event timing", () => {
  const analyzer = new ChaosAnalyzer({ zThreshold: 25 });
  assert.deepEqual(
    analyzer.push({ x: -2, y: -1, z: 20, t: 0, dx: 1, dy: 1, dz: 1 }),
    [],
  );

  const events = analyzer.push({
    x: 2,
    y: 1,
    z: 30,
    t: 2,
    dx: -1,
    dy: -1,
    dz: -1,
  });
  const xCrossing = events.find(({ type }) => type === "x-crossing");
  const threshold = events.find(({ type }) => type === "z-threshold");

  assert.equal(xCrossing.x, 0);
  assert.equal(xCrossing.timestamp, 1);
  assert.equal(xCrossing.direction, "up");
  assert.equal(xCrossing.lobe, "B");
  assert.equal(threshold.z, 25);
  assert.equal(threshold.timestamp, 1);
  assert.ok(events.some(({ type }) => type === "x-max"));
  assert.ok(events.every(({ id }, index) => id === index + 1));

  analyzer.setZThreshold(40);
  analyzer.reset();
  assert.equal(analyzer.zThreshold, 40);
  assert.equal(analyzer.eventCount, 0);
});

test("the simulated pipeline produces mappable crossings", () => {
  const attractor = new ChaoticAttractor("lorenz");
  const analyzer = new ChaosAnalyzer();
  const mapper = new MusicalMapper();
  const crossings = [];

  for (let i = 0; i < 12000; i++) {
    crossings.push(
      ...analyzer
        .push(attractor.step())
        .filter(({ type }) => type === "x-crossing"),
    );
  }

  assert.ok(crossings.length > 10);
  const note = mapper.map(crossings[0]);
  assert.ok(note.midi >= 12);
  assert.ok(note.midi <= 108);
  assert.ok(note.velocity >= 0.01);
  assert.ok(note.velocity <= 1);
  assert.ok(note.duration >= 0.03);
  assert.ok(note.duration <= 4);
});

test("musical note conversions use standard MIDI tuning", () => {
  assert.equal(noteNameToMidi("C", 4), 60);
  assert.equal(midiToName(69), "A4");
  assert.equal(midiToFreq(69), 440);
  assert.throws(() => noteNameToMidi("H"), /Unknown note name/);
});

test("blues and Hirajoshi map each degree globally and as lobe overrides", () => {
  for (const [scaleName, notes] of Object.entries({
    "blues-major": [60, 62, 63, 64, 67, 69],
    "blues-minor": [60, 63, 65, 66, 67, 70],
    hirajoshi: [60, 62, 63, 67, 68],
  })) {
    for (const config of [{ scaleName }, { lobeA: { scale: scaleName } }]) {
      const mapper = new MusicalMapper({ ...config, octaveRange: [4, 4] });
      const actual = notes.map((_, i) => {
        const y = -27 + 54 * (i + 0.5) / notes.length;
        return mapper.map(chaosEvent({ lobe: "A", y })).midi;
      });
      assert.deepEqual(actual, notes, scaleName);
    }
  }
});

test("musical mapping respects lobe configuration and clamps output", () => {
  const mapper = new MusicalMapper({
    rootName: "D",
    scaleName: "major",
    octaveRange: [3, 3],
    lobeA: {
      scale: "whole-tone",
      octaveOffset: -10,
      velocityScale: 10,
      durationScale: 20,
      pan: -2,
      waveform: "square",
      degreeWeights: [0, 0, 0, 0, 0, 1],
    },
  });

  const note = mapper.map(
    chaosEvent({ lobe: "A", x: -1, y: 27, z: 100, velocity: -1 }),
  );

  assert.equal(note.scaleName, "whole-tone");
  assert.equal(note.degree, 5);
  assert.equal(note.midi, 12);
  assert.equal(note.velocity, 1);
  assert.equal(note.duration, 4);
  assert.equal(note.pan, -1);
  assert.equal(note.waveform, "square");
});

test("velocity from Z blends toward a flat mid velocity", () => {
  const high = chaosEvent({ lobe: "A", z: 48 });
  const low = chaosEvent({ lobe: "A", z: 1 });
  const full = new MusicalMapper({ velocityFromZ: 1, lobeA: { velocityScale: 1 } });
  const flat = new MusicalMapper({ velocityFromZ: 0, lobeA: { velocityScale: 1 } });

  assert.ok(full.map(high).velocity > full.map(low).velocity);
  assert.equal(flat.map(high).velocity, flat.map(low).velocity);
  assert.equal(flat.map(high).velocity, (0.15 + 0.95) / 2);
});

test("event generator routes every matching event to enabled voices", () => {
  const generator = new EventGenerator([
    { id: "bass", eventTypes: ["x-crossing"] },
    { id: "disabled", enabled: false, eventTypes: ["x-crossing"] },
    { id: "other", eventTypes: ["y-crossing"] },
  ]);
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(generator.generate(chaosEvent()).map(v => v.voiceId), ["bass"]);
  }
  generator.setVoices([{ id: "lead", eventTypes: ["y-max", "y-min"] }]);
  assert.deepEqual(generator.generate(chaosEvent()), []);
  assert.equal(generator.generate(chaosEvent({ type: "y-min" }))[0].voiceId, "lead");
});

test("legacy voice settings cannot suppress matching events", () => {
  const generator = new EventGenerator([
    { id: "legacy", densityMode: "probability", probability: 0 },
  ]);
  assert.equal(generator.generate(chaosEvent())[0].voiceId, "legacy");
});
