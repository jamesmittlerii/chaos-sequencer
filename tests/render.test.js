import assert from "node:assert/strict";
import test from "node:test";
import { AudioEngine } from "../js/audio-engine.js";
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

function mockAudioContext() {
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
  return {
    currentTime: 0,
    sampleRate: 48000,
    createBuffer: (_, length) => ({ getChannelData: () => new Float32Array(length) }),
    createBufferSource: () => ({ ...node, start() {}, stop(t) { this.end = t; } }),
    createBiquadFilter: () => ({ ...node, frequency: parameter(), Q: parameter() }),
    createGain: () => ({ ...node, gain: parameter() }),
    createStereoPanner: () => ({ ...node, pan: parameter() }),
    createOscillator: () => ({ ...node, frequency: parameter(), start() {}, stop(t) { this.end = t; } }),
  };
}

test("both lobes use the synth cutoff plus modulation from Z", () => {
  const voice = new SynthVoice(mockAudioContext(), {}, { cutoff: 1350, mono: false });
  for (const depth of [0, 0.5]) {
    const engine = makeEngine();
    engine.modulateFilter = depth;
    const notes = noteOns(engine.render(0, 16)).map(event => event.note);
    assert.deepEqual(new Set(notes.map(note => note.lobe)), new Set(["A", "B"]));
    const [low, high] = engine.bounds.z;
    for (const note of notes) {
      const z = Math.max(0, Math.min(1, (note.source.z - low) / (high - low)));
      const sound = voice.play(note, 1);
      assert.equal(sound.filter.frequency.events[0][1], 1350 + z * depth * 4200);
    }
  }
});

test("snare mixes a falling drumhead tone with a longer filtered noise tail", () => {
  const voice = new SynthVoice(mockAudioContext(), {}, { waveform: "snare", mono: false });
  const hit = duration => voice.play({ duration, midi: 60, velocity: 0.8 }, 1);
  const short = hit(0.04);
  const long = hit(0.11);
  assert.equal(short.filter.type, "bandpass");
  assert.ok(short.src.buffer);
  assert.equal(short.body.type, "sine");
  const [start, end] = short.body.frequency.events;
  assert.ok(start[1] > end[1]);
  assert.ok(short.body.end < short.src.end);
  assert.ok(short.src.end < long.src.end);
  voice.stop();
  assert.equal(short.body.end, short.src.end);
});

test("mono retriggers fade once without rewriting the previous note envelope", () => {
  const ctx = mockAudioContext();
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

test("live speed changes keep notes, playhead and beat grid continuous", () => {
  const engine = makeEngine();
  const seq = engine.sequencer;
  seq.reset(10);
  engine.cursor = 10;
  engine.render(10, 40);
  const grid = seq.quantizeTime(42);
  for (const speed of [1.3, 5.2, 2.6]) {
    const start = engine.cursor;
    const t = engine.attractor.t;
    const boundary = seq.simulationToAudio(t);
    const playhead = seq.audioToSimulation(start - 0.12);
    seq.setSpeed(speed, t);
    assert.equal(seq.audioToSimulation(start - 0.12), playhead);
    assert.equal(seq.simulationToAudio(t), boundary);
    assert.equal(seq.quantizeTime(42), grid);
    const events = engine.render(start, start + 5);
    assert.ok(noteOns(events).length > 0);
    assert.ok(Math.abs(engine.attractor.t - t - 5 * speed) < 0.1);
  }
  seq.reset(20);
  assert.equal(seq.audioToSimulation(21), 2.6);
  assert.equal(seq.simulationToAudio(0), 20);
});

test("live waveform changes override queued notes and kick sweeps down to 50 Hz", () => {
  const audio = new AudioEngine();
  audio.ctx = mockAudioContext();
  const note = { voiceId: "voice-1", waveform: "sine", midi: 60, duration: 0.1, velocity: 0.8 };
  const voice = new SynthVoice(audio.ctx, {});
  audio.voices.set(note.voiceId, voice);
  audio.configureVoice(note.voiceId, { waveform: "kick" });
  audio.play(note, 1);
  const hit = voice._active[0];
  assert.equal(hit.src.type, "sine");
  assert.deepEqual(hit.src.frequency.events.map(e => e[1]), [155, 65, 50]);
  assert.ok(hit.src.end > 1.1);
  audio.configureVoice(note.voiceId, { waveform: "noise" });
  audio.play(note, 1.2);
  assert.ok(voice._active.at(-1).src.buffer);
  assert.equal(note.waveform, "sine");
});
