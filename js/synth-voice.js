/**
 * SynthVoice — subtractive voice: oscillator → low-pass → ADSR → pan.
 *
 * Musical decisions live elsewhere. This class only renders a note
 * at a scheduled AudioContext time.
 */

export const WAVEFORMS = ["sine", "triangle", "sawtooth", "square", "noise", "snare", "kick"];

function midiToFreq(midi) {
  return 440 * 2 ** ((midi - 69) / 12);
}

export class SynthVoice {
  constructor(ctx, destination, config = {}) {
    this.ctx = ctx;
    this.destination = destination;
    this.setConfig(config);
    this._noise = null;
    this._active = [];
  }

  setConfig(config = {}) {
    this.waveform = config.waveform ?? this.waveform ?? "triangle";
    this.attack = config.attack ?? this.attack ?? 0.01;
    this.decay = config.decay ?? this.decay ?? 0.12;
    this.sustain = config.sustain ?? this.sustain ?? 0.55;
    this.release = config.release ?? this.release ?? 0.18;
    this.cutoff = config.cutoff ?? this.cutoff ?? 1800;
    this.resonance = config.resonance ?? this.resonance ?? 0.8;
    this.amplitude = config.amplitude ?? this.amplitude ?? 0.35;
    this.mono = config.mono ?? this.mono ?? true;
    this.fmAmount = config.fmAmount ?? this.fmAmount ?? 0;
    this.fmRatio = config.fmRatio ?? this.fmRatio ?? 2;
  }

  play(note, when) {
    const ctx = this.ctx;
    const duration = Math.max(0.03, note.duration);
    const velocity = Math.max(0.01, Math.min(1, note.velocity));
    const amp = this.amplitude * velocity;
    const waveform = note.waveform || this.waveform;
    const snare = waveform === "snare";
    const kick = waveform === "kick";
    const cutoff = this.cutoff + (note.filterOffset ?? 0);
    const pan = note.pan ?? 0;
    const freq = note.frequency ?? midiToFreq(note.midi);
    const attackEnd = when + Math.max(0.005, this.attack);
    const decayEnd = attackEnd + Math.max(0.005, this.decay);
    const relStart = Math.max(decayEnd, when + duration);
    let releaseEnd = relStart + Math.max(0.02, this.release);
    if (snare) releaseEnd = when + Math.min(0.4, duration + 0.12);
    if (kick) releaseEnd = when + Math.min(0.85, duration + 0.32);
    const stopAt = releaseEnd + 0.02;

    if (this.mono) this._releaseActive(when);

    const filter = ctx.createBiquadFilter();
    filter.type = snare ? "bandpass" : "lowpass";
    filter.frequency.setValueAtTime(snare ? 2400 + cutoff * 0.5 : Math.max(40, cutoff), when);
    filter.Q.setValueAtTime(snare ? 0.7 : this.resonance, when);

    const gain = ctx.createGain();
    if (snare || kick) {
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(amp, when + 0.001);
      gain.gain.exponentialRampToValueAtTime(0.0001, releaseEnd);
    } else {
      const peak = amp;
      const sustainLevel = peak * this.sustain;
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), attackEnd);
      gain.gain.exponentialRampToValueAtTime(
        Math.max(0.0002, sustainLevel),
        decayEnd,
      );
      gain.gain.setValueAtTime(Math.max(0.0002, sustainLevel), relStart);
      gain.gain.exponentialRampToValueAtTime(0.0001, releaseEnd);
    }

    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), when);

    // Fade independently so a scheduled retrigger never rewrites the ADSR ramp.
    const gate = ctx.createGain();
    filter.connect(gain);
    gain.connect(gate);
    gate.connect(panner);
    panner.connect(this.destination);

    const nodes = { filter, gain, gate, panner, stopAt, fadeStart: Infinity };

    if (snare) {
      // The drumhead drops in pitch and fades faster than the rattling wires.
      const body = ctx.createOscillator();
      const level = ctx.createGain();
      body.type = "sine";
      body.frequency.setValueAtTime(320, when);
      body.frequency.exponentialRampToValueAtTime(185, when + 0.026);
      level.gain.setValueAtTime(0.65, when);
      level.gain.exponentialRampToValueAtTime(0.001, when + 0.11);
      body.connect(level);
      level.connect(gain);
      body.start(when);
      body.stop(when + 0.11);
      nodes.body = body;
    }

    if (snare || waveform === "noise") {
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuffer();
      src.loop = true;
      src.connect(filter);
      src.start(when);
      src.stop(stopAt);
      nodes.src = src;
    } else {
      const osc = this._createOscillator(nodes, waveform, freq, note.fmAmount ?? this.fmAmount, when);
      osc.connect(filter);
      osc.start(when);
      osc.stop(stopAt);
      nodes.src = osc;
    }

    this._active.push(nodes);
    this._prune(when);
    return nodes;
  }

  _createOscillator(nodes, waveform, freq, fm, when) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    if (waveform === "kick") {
      // A fast pitch drop gives the attack a click before the low tail.
      osc.type = "sine";
      osc.frequency.setValueAtTime(155, when);
      osc.frequency.exponentialRampToValueAtTime(65, when + 0.025);
      osc.frequency.exponentialRampToValueAtTime(50, when + 0.1);
    } else {
      osc.type = waveform;
      osc.frequency.setValueAtTime(freq, when);
    }

    if (waveform !== "kick" && fm > 0) {
      const mod = ctx.createOscillator();
      const modGain = ctx.createGain();
      mod.frequency.setValueAtTime(freq * this.fmRatio, when);
      modGain.gain.setValueAtTime(fm * freq, when);
      mod.connect(modGain);
      modGain.connect(osc.frequency);
      mod.start(when);
      mod.stop(nodes.stopAt);
      nodes.mod = mod;
    }
    return osc;
  }

  modulateFilter(cutoff, when) {
    for (const n of this._active) {
      if (n.stopAt > when) {
        n.filter.frequency.setTargetAtTime(Math.max(40, cutoff), when, 0.05);
      }
    }
  }

  _releaseActive(when) {
    for (const n of this._active) {
      if (n.fadeStart <= when || n.stopAt <= when) continue;
      // Stop can arrive before a lookahead-scheduled transition.
      if (n.fadeStart < Infinity) n.gate.gain.cancelScheduledValues(when);
      n.fadeStart = when;
      const end = Math.min(when + 0.015, n.stopAt);
      n.gate.gain.setValueAtTime(1, when);
      n.gate.gain.linearRampToValueAtTime(0, end);
      n.stopAt = end;
      n.src.stop(end);
      n.mod?.stop(end);
      n.body?.stop(end);
    }
  }

  _prune(now) {
    this._active = this._active.filter((n) => n.stopAt > now - 1);
  }

  _noiseBuffer() {
    if (this._noise) return this._noise;
    const length = this.ctx.sampleRate * 1;
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    const randomValues = new Uint32Array(length);
    const maxValuesPerCall = 16384; // Web Crypto limits each request to 65,536 bytes.
    for (let offset = 0; offset < length; offset += maxValuesPerCall) {
      globalThis.crypto.getRandomValues(
        randomValues.subarray(offset, Math.min(offset + maxValuesPerCall, length)),
      );
    }
    for (let i = 0; i < length; i++) {
      data[i] = (randomValues[i] / 2 ** 32) * 2 - 1;
    }
    this._noise = buffer;
    return buffer;
  }

  stop() {
    this._releaseActive(this.ctx.currentTime);
    this._active = [];
  }
}
