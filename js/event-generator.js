export const DEFAULT_VOICE = {
  id: "voice-1",
  name: "Bass",
  enabled: true,
  eventTypes: ["x-crossing"],
  instrument: "bass",
  waveform: "triangle",
};

export class EventGenerator {
  constructor(voices = [DEFAULT_VOICE]) {
    this.setVoices(voices);
  }

  setVoices(voices) {
    this.voices = voices.map((v) => ({ ...DEFAULT_VOICE, ...v }));
  }

  generate(chaosEvent) {
    const out = [];
    for (const voice of this.voices) {
      if (!voice.enabled) continue;
      if (!voice.eventTypes.includes(chaosEvent.type)) continue;

      out.push({
        voiceId: voice.id,
        voiceName: voice.name,
        instrument: voice.instrument,
        waveform: voice.waveform,
        chaos: chaosEvent,
      });
    }
    return out;
  }
}
