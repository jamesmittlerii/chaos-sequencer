// Lorenz MIDI effect
// Copyright (C) 2026 James Mittler II
// SPDX-License-Identifier: AGPL-3.0-or-later

#include "PluginProcessor.hpp"

#include "PluginEditor.hpp"

#include <algorithm>
#include <cmath>

namespace {

bool has (const juce::var& obj, const char* key)
{
    if (auto* o = obj.getDynamicObject())
        return o->hasProperty (key);
    return false;
}

double number (const juce::var& obj, const char* key, double fallback)
{
    if (! has (obj, key))
        return fallback;
    return static_cast<double> (obj.getProperty (key, fallback));
}

int integer (const juce::var& obj, const char* key, int fallback)
{
    return static_cast<int> (std::lround (number (obj, key, fallback)));
}

bool flag (const juce::var& obj, const char* key, bool fallback)
{
    if (! has (obj, key))
        return fallback;
    const auto value = obj.getProperty (key, fallback);
    if (value.isBool())
        return static_cast<bool> (value);
    if (value.isString())
        return value.toString() == "true" || value.toString() == "1";
    return std::fpclassify (static_cast<double> (value)) != FP_ZERO;
}

juce::String text (const juce::var& obj, const char* key, const juce::String& fallback)
{
    if (! has (obj, key))
        return fallback;
    return obj.getProperty (key, fallback).toString();
}

lorenz::StandaloneSynth::Settings readSynth (const juce::var& preset)
{
    const auto params = preset.getProperty ("params", preset);
    lorenz::StandaloneSynth::Settings s;
    auto read = [&] (const char* key, double& value, double low, double high)
    {
        const double input = number (params, key, value);
        if (std::isfinite (input))
            value = std::clamp (input, low, high);
    };
    s.enabled = flag (params, "internalAudio", true);
    read ("master", s.master, 0, 1);
    read ("attack", s.attack, 0.001, 0.4);
    read ("decay", s.decay, 0.01, 0.8);
    read ("sustain", s.sustain, 0.05, 1);
    read ("release", s.release, 0.02, 1.2);
    read ("cutoff", s.cutoff, 120, 8000);
    read ("resonance", s.resonance, 0.1, 18);
    read ("modulateFilter", s.filter, 0, 1);
    read ("modulateFm", s.fm, 0, 1);
    const juce::StringArray waves { "sine", "triangle", "sawtooth", "square", "noise", "snare", "kick" };
    std::array<bool, 3> solo {};
    bool anySolo = false;
    for (size_t i = 0; i < s.level.size(); ++i)
    {
        const auto prefix = "voice" + juce::String (static_cast<int> (i) + 1);
        const auto wave = waves.indexOf (text (params, (prefix + "Wave").toRawUTF8(), {}));
        if (wave >= 0)
            s.wave[i] = static_cast<lorenz::StandaloneSynth::Wave> (wave);
        read ((prefix + "Level").toRawUTF8(), s.level[i], 0, 1);
        if (flag (params, (prefix + "Mute").toRawUTF8(), false))
            s.level[i] = 0;
        solo[i] = flag (params, (prefix + "Solo").toRawUTF8(), false);
        anySolo |= solo[i] && flag (params, (prefix + "Enable").toRawUTF8(), i == 0);
    }
    for (size_t i = 0; i < s.level.size(); ++i)
        if (anySolo && ! solo[i])
            s.level[i] = 0;
    return s;
}

void readLobe (lorenz::LobeConfig& lobe, const juce::var& params, const char* prefix)
{
    const auto oct = juce::String (prefix) + "Octave";
    const auto vel = juce::String (prefix) + "Vel";
    const auto dur = juce::String (prefix) + "Dur";
    const auto pan = juce::String (prefix) + "Pan";
    const auto scale = juce::String (prefix) + "Scale";
    const auto weights = juce::String (prefix) + "Weights";
    lobe.octaveOffset = integer (params, oct.toRawUTF8(), lobe.octaveOffset);
    lobe.velocityScale = number (params, vel.toRawUTF8(), lobe.velocityScale);
    lobe.durationScale = number (params, dur.toRawUTF8(), lobe.durationScale);
    lobe.pan = number (params, pan.toRawUTF8(), lobe.pan);
    lobe.scale = text (params, scale.toRawUTF8(), lobe.scale).toStdString();
    lobe.weights = text (params, weights.toRawUTF8(), juce::String (lobe.weights)).toStdString();
}

} // namespace

// JUCE adds the AU MIDI processor's timing output itself and advertises zero
// audio inputs. Live's VST3 effect instead requires silent stereo buses.
LorenzAudioProcessor::LorenzAudioProcessor (WrapperType format)
    : AudioProcessor (format == wrapperType_AudioUnit ? BusesProperties()
                      : format == wrapperType_Standalone ? BusesProperties().withOutput ("Output", juce::AudioChannelSet::stereo(), true)
                      : BusesProperties()
                          .withInput ("Input", juce::AudioChannelSet::stereo(), true)
                          .withOutput ("Output", juce::AudioChannelSet::stereo(), true)),
      standalone (format == wrapperType_Standalone)
{
    config = lorenz::Config::websiteDefault();
    presetJson = presetFromConfig (config);
    for (int ch = 0; ch < 16; ++ch)
        lastPan[ch] = -1;
    engine.setConfig (config, true);
}

LorenzAudioProcessor::~LorenzAudioProcessor() = default;

void LorenzAudioProcessor::prepareToPlay (double, int) { synth.reset(); }
void LorenzAudioProcessor::releaseResources() {}

bool LorenzAudioProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    if (standalone)
        return layouts.inputBuses.isEmpty() && (layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo()
                                               || layouts.getMainOutputChannelSet() == juce::AudioChannelSet::mono());
    if (getBusCount (true) == 0)
        return layouts.inputBuses.isEmpty() && layouts.outputBuses.isEmpty();

    const auto in = layouts.getMainInputChannelSet();
    const auto out = layouts.getMainOutputChannelSet();
    if (in != out)
        return false;
    return in.isDisabled()
        || in == juce::AudioChannelSet::mono()
        || in == juce::AudioChannelSet::stereo();
}

juce::String LorenzAudioProcessor::presetFromConfig (const lorenz::Config& source) const
{
    auto* params = new juce::DynamicObject();
    params->setProperty ("systemId", juce::String (source.systemId));
    auto* attractor = new juce::DynamicObject();
    if (source.systemId == "chua")
    {
        attractor->setProperty ("alpha", source.alpha);
        attractor->setProperty ("beta", source.beta);
        attractor->setProperty ("m0", source.m0);
        attractor->setProperty ("m1", source.m1);
    }
    else if (source.systemId == "rossler")
    {
        attractor->setProperty ("a", source.a);
        attractor->setProperty ("b", source.b);
        attractor->setProperty ("c", source.c);
    }
    else if (source.systemId == "thomas" || source.systemId == "halvorsen")
    {
        attractor->setProperty (source.systemId == "thomas" ? "b" : "a", source.systemId == "thomas" ? source.b : source.a);
    }
    else if (source.systemId == "aizawa")
    {
        attractor->setProperty ("a", source.a);
        attractor->setProperty ("b", source.b);
        attractor->setProperty ("c", source.c);
        attractor->setProperty ("d", source.d);
        attractor->setProperty ("e", source.e);
        attractor->setProperty ("f", source.f);
    }
    else if (source.systemId == "rabinovich")
    {
        attractor->setProperty ("alpha", source.alpha);
        attractor->setProperty ("gamma", source.gamma);
    }
    else if (source.systemId == "circle")
    {
        attractor->setProperty ("freqX", source.freqX);
        attractor->setProperty ("freqY", source.freqY);
        attractor->setProperty ("freqZ", source.freqZ);
    }
    else
    {
        attractor->setProperty ("sigma", source.sigma);
        attractor->setProperty ("rho", source.rho);
        attractor->setProperty ("beta", source.beta);
    }
    params->setProperty ("attractorParams", juce::var (attractor));
    params->setProperty ("dt", source.dt);
    params->setProperty ("speed", source.speed);
    params->setProperty ("x0", source.x0);
    params->setProperty ("y0", source.y0);
    params->setProperty ("z0", source.z0);
    params->setProperty ("root", juce::String (source.root));
    params->setProperty ("scale", juce::String (source.scale));
    params->setProperty ("lobeAOctave", source.lobeA.octaveOffset);
    params->setProperty ("lobeBOctave", source.lobeB.octaveOffset);
    params->setProperty ("lobeAVel", source.lobeA.velocityScale);
    params->setProperty ("lobeBVel", source.lobeB.velocityScale);
    params->setProperty ("lobeADur", source.lobeA.durationScale);
    params->setProperty ("lobeBDur", source.lobeB.durationScale);
    params->setProperty ("lobeAPan", source.lobeA.pan);
    params->setProperty ("lobeBPan", source.lobeB.pan);
    params->setProperty ("lobeAScale", juce::String (source.lobeA.scale));
    params->setProperty ("lobeBScale", juce::String (source.lobeB.scale));
    params->setProperty ("lobeAWeights", juce::String (source.lobeA.weights));
    params->setProperty ("lobeBWeights", juce::String (source.lobeB.weights));
    params->setProperty ("quantize", source.quantize);
    params->setProperty ("grid", juce::String (source.grid));
    params->setProperty ("bpm", source.bpm);
    params->setProperty ("timingInfluence", source.timingInfluence);
    params->setProperty ("zThreshold", source.zThreshold);
    auto writeVoice = [params] (const juce::String& index, const lorenz::VoiceConfig& voice)
    {
        const auto prefix = "voice" + index;
        params->setProperty (prefix + "Enable", voice.enabled);
        params->setProperty ("midiChannel" + index, voice.channel);
        params->setProperty (prefix + "OctaveMin", voice.octaveMin);
        params->setProperty (prefix + "OctaveMax", voice.octaveMax);
        params->setProperty (prefix + "DurationMinMs", voice.durationMinMs);
        params->setProperty (prefix + "DurationMaxMs", voice.durationMaxMs);
    };
    writeVoice ("1", source.voice1);
    writeVoice ("2", source.voice2);
    writeVoice ("3", source.voice3);
    params->setProperty ("modulatePan", source.modulatePan);
    params->setProperty ("modulateVelocity", source.modulateVelocity);
    params->setProperty ("projection", "xy");
    params->setProperty ("diagnostics", true);

    auto* root = new juce::DynamicObject();
    root->setProperty ("v", 2);
    root->setProperty ("name", "Lorenz");
    root->setProperty ("params", juce::var (params));
    return juce::JSON::toString (juce::var (root));
}

lorenz::Config LorenzAudioProcessor::configFromPreset (const juce::var& preset) const
{
    auto next = lorenz::Config::websiteDefault();
    const auto params = preset.getProperty ("params", preset);
    if (! params.isObject())
        return next;

    next.systemId = text (params, "systemId", "lorenz").toStdString();
    const auto attractor = params.getProperty ("attractorParams", {});
    if (attractor.isObject())
    {
        auto take = [&] (const char* key, double& dest)
        {
            if (has (attractor, key))
                dest = number (attractor, key, dest);
        };
        take ("sigma", next.sigma);
        take ("rho", next.rho);
        take ("beta", next.beta);
        take ("alpha", next.alpha);
        take ("gamma", next.gamma);
        take ("freqX", next.freqX);
        take ("freqY", next.freqY);
        take ("freqZ", next.freqZ);
        take ("m0", next.m0);
        take ("m1", next.m1);
        take ("a", next.a);
        take ("b", next.b);
        take ("c", next.c);
        take ("d", next.d);
        take ("e", next.e);
        take ("f", next.f);
    }

    next.dt = number (params, "dt", next.dt);
    next.speed = number (params, "speed", next.speed);
    next.x0 = number (params, "x0", next.x0);
    next.y0 = number (params, "y0", next.y0);
    next.z0 = number (params, "z0", next.z0);
    next.root = text (params, "root", "C").toStdString();
    next.scale = text (params, "scale", "pentatonic-minor").toStdString();
    readLobe (next.lobeA, params, "lobeA");
    readLobe (next.lobeB, params, "lobeB");
    next.quantize = flag (params, "quantize", next.quantize);
    next.grid = text (params, "grid", "1/8").toStdString();
    next.bpm = number (params, "bpm", next.bpm);
    next.timingInfluence = number (params, "timingInfluence", next.timingInfluence);
    next.zThreshold = number (params, "zThreshold", next.zThreshold);
    auto readVoice = [&params] (const juce::String& index, lorenz::VoiceConfig& voice)
    {
        const auto prefix = "voice" + index;
        voice.enabled = flag (params, (prefix + "Enable").toRawUTF8(), voice.enabled);
        voice.channel = std::clamp (integer (params, ("midiChannel" + index).toRawUTF8(), voice.channel), 1, 16);
        auto read = [&] (const char* key, int fallback, int lo, int hi)
        {
            return std::clamp (integer (params, (prefix + key).toRawUTF8(), fallback), lo, hi);
        };
        voice.octaveMin = read ("OctaveMin", voice.octaveMin, 0, 8);
        voice.octaveMax = read ("OctaveMax", voice.octaveMax, voice.octaveMin, 8);
        voice.durationMinMs = read ("DurationMinMs", voice.durationMinMs, 30, 4000);
        voice.durationMaxMs = read ("DurationMaxMs", voice.durationMaxMs, voice.durationMinMs, 4000);
    };
    readVoice ("1", next.voice1);
    readVoice ("2", next.voice2);
    readVoice ("3", next.voice3);
    next.modulatePan = number (params, "modulatePan", next.modulatePan);
    next.modulateVelocity = number (params, "modulateVelocity", next.modulateVelocity);
    return next;
}

void LorenzAudioProcessor::setStandalonePlaying (bool play)
{
    const std::lock_guard<std::mutex> lock (mutex);
    standalonePlaying = play;
}

void LorenzAudioProcessor::pushPresetFromUi (const juce::var& payload)
{
    if (! payload.isObject())
        return;
    const bool restart = flag (payload, "restart", false);
    const auto preset = payload.getProperty ("preset", {});
    if (! preset.isObject())
        return;

    const auto json = juce::JSON::toString (preset);
    const auto next = configFromPreset (preset);
    const auto sound = standalone ? readSynth (preset) : lorenz::StandaloneSynth::Settings{};
    const std::lock_guard<std::mutex> lock (mutex);
    presetJson = json;
    config = next;
    synthSettings = sound;
    if (restart)
        mode = ApplyMode::restartHere;
    ++revision;
}

juce::String LorenzAudioProcessor::getPresetJson() const
{
    const std::lock_guard<std::mutex> lock (mutex);
    return presetJson;
}

int LorenzAudioProcessor::getStateEpoch() const
{
    const std::lock_guard<std::mutex> lock (mutex);
    return stateEpoch;
}

LorenzAudioProcessor::Viz LorenzAudioProcessor::takeViz()
{
    const std::lock_guard<std::mutex> lock (vizMutex);
    Viz out = std::move (viz);
    viz = {};
    viz.noteCount = out.noteCount;
    viz.eventCount = out.eventCount;
    viz.bpm = out.bpm;
    viz.sequenceTime = out.sequenceTime;
    viz.t = out.t;
    viz.x = out.x;
    viz.y = out.y;
    viz.z = out.z;
    viz.playing = out.playing;
    return out;
}

void LorenzAudioProcessor::getStateInformation (juce::MemoryBlock& destData)
{
    const auto json = getPresetJson();
    destData.replaceAll (json.toRawUTF8(), json.getNumBytesAsUTF8());
}

void LorenzAudioProcessor::setStateInformation (const void* data, int sizeInBytes)
{
    const auto json = juce::String::fromUTF8 (static_cast<const char*> (data), sizeInBytes);
    const auto parsed = juce::JSON::parse (json);
    if (! parsed.isObject())
        return;
    const auto next = configFromPreset (parsed);
    const auto sound = standalone ? readSynth (parsed) : lorenz::StandaloneSynth::Settings{};
    const std::lock_guard<std::mutex> lock (mutex);
    presetJson = json;
    config = next;
    synthSettings = sound;
    mode = ApplyMode::replaceState;
    ++revision;
    ++stateEpoch;
}

void LorenzAudioProcessor::addAllNotesOff (juce::MidiBuffer& midi)
{
    for (int channel = 1; channel <= 16; ++channel)
    {
        for (int note = 0; note < 128; ++note)
        {
            if (! held[channel - 1][note])
                continue;
            midi.addEvent (juce::MidiMessage::noteOff (channel, note), 0);
            held[channel - 1][note] = false;
        }
        midi.addEvent (juce::MidiMessage::allNotesOff (channel), 0);
        midi.addEvent (juce::MidiMessage::allSoundOff (channel), 0);
        lastPan[channel - 1] = -1;
    }
}

void LorenzAudioProcessor::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi)
{
    midi.clear();
    buffer.clear();
    const int numSamples = buffer.getNumSamples();
    const double sampleRate = getSampleRate();
    if (numSamples <= 0 || sampleRate <= 0)
        return;

    lorenz::Config blockConfig;
    lorenz::StandaloneSynth::Settings sound;
    ApplyMode blockMode = ApplyMode::live;
    int blockRevision = appliedRevision;
    bool playing = false;
    {
        const std::lock_guard<std::mutex> lock (mutex);
        playing = standalonePlaying;
        sound = synthSettings;
        blockConfig = config;
        blockMode = mode;
        blockRevision = revision;
        mode = ApplyMode::live;
    }

    double playhead = 0;
    double bpm = blockConfig.bpm;
    if (standalone)
    {
        if (blockMode != ApplyMode::live || (wasPlaying && ! playing) || ! sound.enabled)
            synth.reset();
        // JUCE's device clock runs even during pause and has no transport state.
        if (blockMode != ApplyMode::live)
            standaloneTime = 0;
        playhead = standaloneTime;
        if (playing)
            standaloneTime += static_cast<double> (numSamples) / sampleRate;
    }
    else if (auto* head = getPlayHead())
    {
        if (const auto position = head->getPosition())
        {
            playing = position->getIsPlaying();
            if (const auto hostBpm = position->getBpm())
                bpm = *hostBpm > 0 ? *hostBpm : bpm;
            if (const auto seconds = position->getTimeInSeconds())
                playhead = *seconds;
            else if (const auto ppq = position->getPpqPosition())
                playhead = *ppq * 60.0 / std::max (1.0, bpm);
        }
    }
    blockConfig.bpm = bpm;

    if (blockRevision != appliedRevision)
    {
        if (blockMode == ApplyMode::restartHere)
            origin = playhead;
        else if (blockMode == ApplyMode::replaceState)
            origin = 0;

        const bool reset = blockMode != ApplyMode::live;
        engine.setConfig (blockConfig, reset);
        if (reset)
        {
            addAllNotesOff (midi);
            noteCount = 0;
            engine.beginSeek (blockMode == ApplyMode::restartHere ? 0.0 : std::max (0.0, playhead - origin));
            const std::lock_guard<std::mutex> lock (vizMutex);
            viz = {};
            viz.cleared = true;
        }
        appliedRevision = blockRevision;
    }
    else
    {
        engine.setBpm (bpm);
    }

    const double blockSeconds = static_cast<double> (numSamples) / sampleRate;
    const double sequenceStart = std::max (0.0, playhead - origin);
    const auto discontinuous = [&] ()
    {
        const double target = engine.chasing() ? engine.chaseTarget() : engine.cursor();
        const double gap = sequenceStart - target;
        // A normal callback is continuous. Anything further back is a loop or
        // scrub, and anything more than a few blocks ahead is a seek. Falling
        // a little behind the playhead just keeps rendering; re-seeking there
        // would restart a long chase forever.
        const double forwardSlack = std::max (0.25, blockSeconds * 4.0);
        return gap < -1.0e-3 || gap > forwardSlack;
    };

    if (! playing)
    {
        if (wasPlaying)
            addAllNotesOff (midi);
        wasPlaying = false;
        if (discontinuous())
            engine.beginSeek (sequenceStart);
        const std::lock_guard<std::mutex> lock (vizMutex);
        viz.playing = false;
        viz.bpm = bpm;
        viz.sequenceTime = sequenceStart;
        return;
    }

    wasPlaying = true;
    if (discontinuous())
    {
        addAllNotesOff (midi);
        engine.beginSeek (sequenceStart);
        const std::lock_guard<std::mutex> lock (vizMutex);
        viz.cleared = true;
        viz.points.clear();
    }

    const double blockEnd = sequenceStart + static_cast<double> (numSamples) / sampleRate;
    std::vector<lorenz::MidiEvent> events;
    std::vector<lorenz::Point> points;
    engine.renderTo (blockEnd, 8000, events, points);

    const bool audible = standalone && sound.enabled && buffer.getNumChannels() > 0;
    int rendered = 0;
    juce::ScopedNoDenormals noDenormals;
    for (const auto& event : events)
    {
        if (event.time < sequenceStart - 0.02)
            continue;
        const int offset = std::clamp (static_cast<int> (std::lround ((event.time - sequenceStart) * sampleRate)), 0, numSamples - 1);
        const int channel = std::clamp (event.channel, 1, 16);
        const int note = std::clamp (event.midi, 0, 127);
        if (event.kind == lorenz::MidiEvent::Kind::noteOn)
        {
            if (audible)
            {
                synth.render (buffer, rendered, offset, sound, sampleRate);
                synth.start (event, sound, sampleRate);
                rendered = offset;
            }
            const int pan = std::clamp (static_cast<int> (std::lround ((event.pan + 1.0) * 63.5)), 0, 127);
            if (pan != lastPan[channel - 1])
            {
                midi.addEvent (juce::MidiMessage::controllerEvent (channel, 10, pan), offset);
                lastPan[channel - 1] = pan;
            }
            midi.addEvent (juce::MidiMessage::noteOn (channel, note, static_cast<juce::uint8> (event.velocity)), offset);
            held[channel - 1][note] = true;
            ++noteCount;
        }
        else
        {
            midi.addEvent (juce::MidiMessage::noteOff (channel, note), offset);
            held[channel - 1][note] = false;
        }
    }

    if (audible)
        synth.render (buffer, rendered, numSamples, sound, sampleRate);

    const std::lock_guard<std::mutex> lock (vizMutex);
    viz.playing = true;
    viz.bpm = bpm;
    viz.sequenceTime = blockEnd;
    viz.noteCount = noteCount;
    if (engine.hasLatest())
    {
        viz.t = engine.latest().t;
        viz.x = engine.latest().x;
        viz.y = engine.latest().y;
        viz.z = engine.latest().z;
    }
    viz.points.insert (viz.points.end(), points.begin(), points.end());
    constexpr size_t maxTrail = 4500;
    if (viz.points.size() > maxTrail)
        viz.points.erase (viz.points.begin(), viz.points.begin() + static_cast<std::ptrdiff_t> (viz.points.size() - maxTrail));
    for (const auto& event : events)
    {
        if (event.kind != lorenz::MidiEvent::Kind::noteOn)
            continue;
        viz.eventCount = std::max (viz.eventCount, event.eventId);
        viz.notes.push_back (event);
        if (viz.notes.size() > 48)
            viz.notes.erase (viz.notes.begin());
    }
}

juce::AudioProcessorEditor* LorenzAudioProcessor::createEditor()
{
    return new LorenzAudioProcessorEditor (*this);
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new LorenzAudioProcessor();
}
