// Copyright (C) 2026 James Mittler II
// SPDX-License-Identifier: AGPL-3.0-or-later
#pragma once

#include "Engine/ChaosEngine.hpp"
#include <juce_audio_basics/juce_audio_basics.h>
#include <array>

namespace lorenz {

// Native counterpart of js/synth-voice.js. Voices run on the MIDI sample clock.
class StandaloneSynth {
public:
    enum class Wave { sine, triangle, sawtooth, square, noise, snare, kick };
    struct Settings {
        bool enabled = true;
        std::array<Wave, 3> wave { Wave::triangle, Wave::sine, Wave::snare };
        std::array<double, 3> level { 1, 1, 1 };
        double master = 0.7, attack = 0.012, decay = 0.14, sustain = 0.5, release = 0.22;
        double cutoff = 1600, resonance = 1.2, filter = 0, fm = 0;
    };

    void reset();
    void start (const MidiEvent&, const Settings&, double rate);
    void render (juce::AudioBuffer<float>&, int from, int to, const Settings&, double rate);

private:
    struct Voice {
        int part = 0;
        Wave wave = Wave::sine;
        double age = 0, end = 0, envelopeEnd = 0, phase = 0, bodyPhase = 0, step = 0, fm = 0;
        double left = 0, right = 0, attack = 0, decay = 0, sustain = 0, releaseAt = 0;
        double b0 = 0, b1 = 0, b2 = 0, a1 = 0, a2 = 0, z1 = 0, z2 = 0;
        double next (double dt, juce::Random&);
    };

    std::array<Voice, 32> voices {};
    std::array<double, 3> gain {};
    double compression = 1;
    juce::Random noise;
};

} // namespace lorenz
