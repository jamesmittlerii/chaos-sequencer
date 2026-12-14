import assert from "node:assert/strict";
import test from "node:test";
import { SynthVoice } from "../js/synth-voice.js";
import { makeReferenceEngine } from "./reference-engine.js";

function makeEngine() {
  return makeReferenceEngine();
}

function noteOns(events) {
  return events.filter((event) => event.kind === "noteOn");
}

for (const influence of [0, 0.5, 1]) {
  test(`render is block-size independent at timing influence ${influence}`, () => {
    const make = () => {
      const engine = makeEngine();
      engine.sequencer.setConfig({ quantize: true, timingInfluence: influence, grid: "1/4" });
      return engine;
    };
    const signature = (events) => events.map(({ kind, time, note }) =>
      [kind, time, note.voiceId, note.midi, note.velocity, note.duration]);
    const expected = make().render(0, 16);
    for (const block of [0.003, 0.025, 0.12]) {
      const engine = make();
      const actual = [];
      for (let start = 0; start < 16; start += block) {
        actual.push(...engine.render(start, Math.min(16, start + block)));
      }
      assert.deepEqual(signature(actual), signature(expected));
    }
    const sought = make();
    sought.seek(8);
    assert.deepEqual(signature(sought.render(8, 16)), signature(expected.filter(e => e.time >= 8)));
  });
}

test("render windows partition note events without duplicates", () => {
  const engine = makeEngine();
  const first = engine.render(0, 8);
  const second = engine.render(8, 16);
  const ons = [...noteOns(first), ...noteOns(second)];

  assert.ok(ons.length > 8, `expected several notes, got ${ons.length}`);
  for (let i = 1; i < ons.length; i++) assert.ok(ons[i].time >= ons[i - 1].time);
  assert.ok(ons.every((event) => event.time >= 0 && event.time < 16));
  assert.ok(first.every((event) => event.time < 8));
  assert.ok(second.every((event) => event.time >= 8 && event.time < 16));

  const drained = engine.render(16, 24);
  const offs = [...first, ...second, ...drained].filter((event) => event.kind === "noteOff");
  for (const on of ons) {
    const off = offs.find((event) => event.note === on.note);
    assert.ok(off);
    assert.ok(Math.abs(off.time - (on.time + on.note.duration)) < 1e-9);
  }
});

test("render is deterministic and seek matches a forward pass", () => {
  const direct = makeEngine();
  const played = [...noteOns(direct.render(0, 8)), ...noteOns(direct.render(8, 16))];
  const replay = noteOns(makeEngine().render(0, 16));
  assert.deepEqual(
    replay.map((event) => [event.time, event.note.midi, event.note.velocity, event.note.duration]),
    played.map((event) => [event.time, event.note.midi, event.note.velocity, event.note.duration]),
  );

  const chased = makeEngine();
  chased.seek(8);
  const tail = noteOns(chased.render(8, 16));
  const directTail = played.filter((event) => event.time >= 8);
  assert.deepEqual(
    tail.map((event) => [event.time, event.note.midi]),
    directTail.map((event) => [event.time, event.note.midi]),
  );
});

test("mono retriggers fade once without rewriting the previous note envelope", () => {
  function parameter() {
    const events = [];
    return {
      events,
      setValueAtTime: (v, t) => events.push(["set", v, t]),
      exponentialRampToValueAtTime: (v, t) => events.push(["exp", v, t]),
      linearRampToValueAtTime: (v, t) => events.push(["linear", v, t]),
      cancelScheduledValues: t => events.push(["cancel", t]),
    };
  }
  const node = { connect() {} };
  const ctx = {
    currentTime: 0,
    createBiquadFilter: () => ({ ...node, frequency: parameter(), Q: parameter() }),
    createGain: () => ({ ...node, gain: parameter() }),
    createStereoPanner: () => ({ ...node, pan: parameter() }),
    createOscillator: () => ({ ...node, frequency: parameter(), start() {}, stop(t) { this.end = t; } }),
  };
  const voice = new SynthVoice(ctx, {}, { waveform: "sine", mono: true });
  const note = { midi: 60, duration: 0.06, velocity: 0.8 };
  const first = voice.play(note, 0);
  const envelope = [...first.gain.gain.events];
  assert.ok(first.src.end >= envelope.at(-1)[2]);
  voice.play(note, 0.1);
  voice.play(note, 0.11);
  assert.deepEqual(first.gain.gain.events, envelope);
  assert.deepEqual(first.gate.gain.events, [["set", 1, 0.1], ["linear", 0, 0.1 + 0.015]]);
  assert.equal(first.src.end, 0.1 + 0.015);
  ctx.currentTime = 0.05;
  voice.stop();
  assert.equal(first.src.end, 0.05 + 0.015);
});
