import assert from "node:assert/strict";
import test from "node:test";
import { ATTRACTOR_IDS, ATTRACTOR_SYSTEMS, ChaoticAttractor } from "../js/attractors.js";
import { Sequencer } from "../js/sequencer.js";
import { ChaosAnalyzer } from "../js/chaos-analyzer.js";

test("registry contains all eight source systems", () => {
  assert.deepEqual(ATTRACTOR_IDS, [
    "lorenz",
    "chua",
    "rossler",
    "thomas",
    "aizawa",
    "halvorsen",
    "rabinovich",
    "circle",
  ]);
});

test("every system is deterministic, finite, and produces musical events promptly", () => {
  for (const systemId of ATTRACTOR_IDS) {
    const definition = ATTRACTOR_SYSTEMS[systemId];
    const first = new ChaoticAttractor(systemId);
    const second = new ChaoticAttractor(systemId);
    const analyzer = new ChaosAnalyzer({
      zThreshold: definition.zThreshold,
      xThreshold: definition.xCenter ?? 0,
    });
    const eventTypes = new Set();
    const steps = Math.ceil(10 / first.dt);

    for (let i = 0; i < steps; i++) {
      const state = first.step();
      const duplicate = second.step();
      assert.deepEqual(state, duplicate, `${systemId} must be deterministic`);
      assert.ok(
        [state.x, state.y, state.z, state.dx, state.dy, state.dz].every(Number.isFinite),
        `${systemId} must remain finite`,
      );
      for (const event of analyzer.push(state)) eventTypes.add(event.type);
    }

    assert.ok(eventTypes.has("x-crossing"), `${systemId} must produce Bass events`);
    assert.ok(
      eventTypes.has("y-max") || eventTypes.has("y-min"),
      `${systemId} must produce Lead events`,
    );
    assert.ok(eventTypes.has("z-threshold"), `${systemId} must produce Perc events`);
  }
});

test("Circle follows three cosines 120 degrees apart at constant speed", () => {
  const circle = new ChaoticAttractor("circle");
  const phase = 2 * Math.PI / 3;
  for (let i = 0; i < 2000; i++) {
    const { x, y, z, t, dx, dy, dz } = circle.step();
    assert.ok(Math.abs(x - Math.cos(t)) < 1e-8);
    assert.ok(Math.abs(y - Math.cos(t + phase)) < 1e-8);
    assert.ok(Math.abs(z - Math.cos(t - phase)) < 1e-8);
    assert.ok(Math.abs(Math.hypot(dx, dy, dz) - Math.sqrt(1.5)) < 1e-8);
  }
});

test("Lissajous 1:2:3 gives distinct bass, lead and percussion rates", () => {
  const curve = new ChaoticAttractor("circle", { freqY: 2, freqZ: 3 });
  const analyzer = new ChaosAnalyzer({ zThreshold: 0 });
  const events = [];
  analyzer.push(curve.state());
  const phase = 2 * Math.PI / 3;
  for (let i = 0; i < 1000; i++) {
    const state = curve.step(2 * Math.PI / 1000);
    const { x, y, z, t, dx, dy, dz } = state;
    assert.ok(Math.abs(x - Math.cos(t)) < 1e-10);
    assert.ok(Math.abs(y - Math.cos(2 * t + phase)) < 1e-10);
    assert.ok(Math.abs(z - Math.cos(3 * t - phase)) < 1e-10);
    assert.ok(Math.abs(dx + Math.sin(t)) < 1e-10);
    assert.ok(Math.abs(dy + 2 * Math.sin(2 * t + phase)) < 1e-10);
    assert.ok(Math.abs(dz + 3 * Math.sin(3 * t - phase)) < 1e-10);
    events.push(...analyzer.push(state));
  }
  const count = type => events.filter(event => event.type === type).length;
  assert.equal(count("x-crossing"), 2);
  assert.equal(count("y-max") + count("y-min"), 4);
  assert.equal(count("z-threshold"), 6);
});

test("live frequency changes preserve phase and clone independently", () => {
  const curve = new ChaoticAttractor("circle");
  const before = curve.step(0.7);
  curve.setParams({ freqX: 2.5 });
  assert.equal(curve.state().x, before.x);
  const copy = curve.clone();
  const next = curve.step(0.2);
  assert.ok(Math.abs(next.x - Math.cos(0.7 + 2.5 * 0.2)) < 1e-12);
  assert.deepEqual(copy.step(0.2), next);
  curve.reset();
  assert.deepEqual(curve.step(), new ChaoticAttractor("circle", { freqX: 2.5 }).step());
});

test("switching systems restores that system's parameters and seed", () => {
  const attractor = new ChaoticAttractor("lorenz", { sigma: 12 });
  attractor.setSystem("rossler", { a: 0.25 });

  assert.equal(attractor.systemId, "rossler");
  assert.deepEqual(attractor.params, { a: 0.25, b: 0.2, c: 5.7 });
  assert.equal(attractor.x0, 1);
  assert.equal(attractor.dt, 0.01);
  assert.deepEqual(attractor.clone().state(), attractor.state());
});

test("Rabinovich–Fabrikant defaults use an irregular chaotic regime", () => {
  const definition = ATTRACTOR_SYSTEMS.rabinovich;
  const attractor = new ChaoticAttractor("rabinovich");
  const crossingTimes = [];
  let previousX = attractor.x;

  for (let i = 0; i < Math.ceil(100 / attractor.dt); i++) {
    const state = attractor.step();
    const center = definition.xCenter;
    if (
      (previousX < center && state.x >= center) ||
      (previousX > center && state.x <= center)
    ) {
      crossingTimes.push(state.t);
    }
    previousX = state.x;
  }

  const intervals = crossingTimes.slice(1).map((time, i) => time - crossingTimes[i]);
  const mean = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
  const variance =
    intervals.reduce((sum, value) => sum + (value - mean) ** 2, 0) / intervals.length;

  assert.equal(attractor.params.alpha, 1.1);
  assert.equal(attractor.params.gamma, 0.87);
  assert.ok(crossingTimes.length > 50);
  assert.ok(Math.sqrt(variance) / mean > 0.4);
});

// Average 3D path length in units of the system's view bounds.
function measureMotion(attractor, simulationTime) {
  const { x, y, z } = attractor.definition.viewBounds;
  const width = x[1] - x[0], height = y[1] - y[0], depth = z[1] - z[0];
  const steps = Math.round(simulationTime / attractor.dt);
  let prev = attractor.state();
  let distance = 0;
  for (let i = 0; i < steps; i++) {
    const next = attractor.step();
    distance += Math.hypot(
      (next.x - prev.x) / width,
      (next.y - prev.y) / height,
      (next.z - prev.z) / depth,
    );
    prev = next;
  }
  return distance / (steps * attractor.dt);
}

test("default motion tracks Lorenz across the speed slider", () => {
  const reference = measureMotion(new ChaoticAttractor("lorenz"), 1560);
  assert.equal(ATTRACTOR_SYSTEMS.lorenz.speedFactor, 1);
  for (const id of ATTRACTOR_IDS) {
    const attractor = new ChaoticAttractor(id);
    const motion = measureMotion(attractor, 1560);
    for (const speed of [0.2, 2.6, 6]) {
      const seq = new Sequencer({ speed: attractor.playbackSpeed(speed) });
      const ratio = motion * seq.audioToSimulation(1) / (reference * speed);
      assert.ok(Math.abs(ratio - 1) < 0.05, id + " relative motion: " + ratio);
    }
  }
});
