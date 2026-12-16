// Copyright (C) 2026 James Mittler II
// SPDX-License-Identifier: AGPL-3.0-or-later
#include "StandaloneSynth.hpp"
#include <cmath>
#include <numbers>

namespace lorenz {
namespace {
constexpr double tau = 2 * std::numbers::pi;

// Smooth the wrap discontinuity of saw and pulse waves (polyBLEP).
double edge (double p, double step)
{
    if (p < step) return -std::pow (p / step - 1, 2);
    if (p > 1 - step) return std::pow ((p - 1) / step + 1, 2);
    return 0;
}

double ramp (double from, double to, double fraction)
{
    return from * std::pow (to / from, fraction);
}
}

void StandaloneSynth::reset()
{
    voices = {};
    gain = {};
    compression = 1;
}

void StandaloneSynth::start (const MidiEvent& note, const Settings& s, double rate)
{
    const int part = note.voiceId == "voice-1" ? 0 : note.voiceId == "voice-2" ? 1 : 2;
    const auto i = static_cast<size_t> (part);
    Voice* slot = &voices.front();
    for (auto& v : voices)
    {
        if (part != 2 && v.part == part && v.age < v.end)
            v.end = std::min (v.end, v.age + 0.015);
        if (v.end - v.age < slot->end - slot->age)
            slot = &v;
    }
    auto& v = *slot;
    v = {};
    v.part = part;
    v.wave = s.wave[i];
    v.step = std::min (0.49, juce::MidiMessage::getMidiNoteInHertz (note.midi) / rate);
    v.fm = s.fm * note.velocityNorm;
    const double amplitude = (part == 0 ? 0.38 : part == 1 ? 0.22 : 0.28) * note.velocity / 127.0;
    const double angle = (note.pan + 1) * tau / 8;
    v.left = amplitude * std::cos (angle);
    v.right = amplitude * std::sin (angle);
    v.attack = part == 2 ? 0.005 : std::max (0.005, s.attack);
    v.decay = s.decay;
    v.sustain = s.sustain;
    v.releaseAt = std::max (v.attack + v.decay, note.duration);
    v.end = v.releaseAt + (part == 2 ? 0.08 : s.release);
    const bool snare = v.wave == Wave::snare;
    if (snare) v.end = std::min (0.4, note.duration + 0.12);
    if (v.wave == Wave::kick) v.end = std::min (0.85, note.duration + 0.32);

    v.envelopeEnd = v.end;

    // Web Audio uses dB for lowpass Q and linear Q for bandpass.
    const double cutoff = s.cutoff + note.zNorm * s.filter * 4200;
    const double w = tau * std::min (0.49, (snare ? 2400 + cutoff * 0.5 : cutoff) / rate);
    const double alpha = std::sin (w) / (2 * (snare ? 0.7 : std::pow (10, s.resonance / 20)));
    const double scale = 1 / (1 + alpha);
    v.b0 = (snare ? alpha : (1 - std::cos (w)) * 0.5) * scale;
    v.b1 = snare ? 0 : 2 * v.b0;
    v.b2 = snare ? -v.b0 : v.b0;
    v.a1 = -2 * std::cos (w) * scale;
    v.a2 = (1 - alpha) * scale;
}

double StandaloneSynth::Voice::next (double dt, juce::Random& random)
{
    const double t = age;
    age += dt;
    double x = 0;
    double increment = step;
    switch (wave)
    {
        case Wave::noise:
        case Wave::snare: x = 2 * random.nextDouble() - 1; break;
        case Wave::kick:
            increment = dt * (t < 0.025 ? ramp (155, 65, t / 0.025)
                            : t < 0.1 ? ramp (65, 50, (t - 0.025) / 0.075) : 50);
            x = std::sin (tau * phase);
            break;
        case Wave::sine: x = std::sin (tau * phase); break;
        case Wave::triangle: x = 1 - 4 * std::abs (phase - 0.5); break;
        case Wave::sawtooth: x = 2 * phase - 1 - edge (phase, step); break;
        case Wave::square:
            x = (phase < 0.5 ? 1 : -1) + edge (phase, step)
                - edge (phase < 0.5 ? phase + 0.5 : phase - 0.5, step);
            break;
    }
    if (fm > 0 && wave != Wave::kick)
        increment *= 1 + fm * std::sin (2 * tau * step * t / dt);
    phase += increment;
    phase -= std::floor (phase);
    double y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    if (wave == Wave::snare && t < 0.11)
    {
        y += std::sin (tau * bodyPhase) * ramp (0.65, 0.001, t / 0.11);
        bodyPhase += dt * ramp (320, 185, std::min (1.0, t / 0.026));
    }

    double envelope = sustain;
    if (wave == Wave::snare || wave == Wave::kick)
        envelope = t < 0.001 ? t / 0.001 : ramp (1, 0.001, (t - 0.001) / (envelopeEnd - 0.001));
    else if (t < attack) envelope = ramp (0.001, 1, t / attack);
    else if (t < attack + decay) envelope = ramp (1, sustain, (t - attack) / decay);
    else if (t > releaseAt) envelope = ramp (sustain, 0.001, (t - releaseAt) / (envelopeEnd - releaseAt));
    return y * envelope * std::min (1.0, (end - t) / 0.015);
}

void StandaloneSynth::render (juce::AudioBuffer<float>& out, int from, int to, const Settings& s, double rate)
{
    const double dt = 1 / rate;
    const double smooth = 1 - std::exp (-dt / 0.01);
    const double attack = 1 - std::exp (-dt / 0.003);
    const double release = 1 - std::exp (-dt / 0.12);
    for (int n = from; n < to; ++n)
    {
        for (size_t i = 0; i < gain.size(); ++i)
            gain[i] += (s.master * s.level[i] - gain[i]) * smooth;
        double l = 0, r = 0;
        for (auto& v : voices)
        {
            if (v.age >= v.end) continue;
            const double value = v.next (dt, noise) * gain[static_cast<size_t> (v.part)];
            l += value * v.left;
            r += value * v.right;
        }
        // Stereo-linked 6:1 compression above -18 dB.
        const double peak = std::max (std::abs (l), std::abs (r));
        const double target = peak > 0.126 ? std::pow (0.126 / peak, 5.0 / 6) : 1;
        compression += (target - compression) * (target < compression ? attack : release);
        const auto sample = [this] (double x) { return static_cast<float> (std::clamp (x * compression, -1.0, 1.0)); };
        out.setSample (0, n, sample (out.getNumChannels() == 1 ? (l + r) * 0.5 : l));
        if (out.getNumChannels() > 1) out.setSample (1, n, sample (r));
    }
}

} // namespace lorenz
