# Lorenz — chaotic sequencer

A real-time generative music system. Choose Lissajous, Lorenz, Chua, Rössler, Thomas, Aizawa, Halvorsen, or Rabinovich–Fabrikant. The sequencer maps geometric events to notes and rhythms for Web MIDI and a simple synthesizer.

For a predictable first example, select **Lissajous** under **Attractor** and set **Simulation speed** to 0.5 for a lap of about 3.7 seconds. Watch X cross zero, Y reach its peaks and valleys, and Z cross the threshold. The same events recur each lap. The circle is tilted in 3D, so it looks like an ellipse in the XY and XZ views.

The attractor never writes the audio waveform. It only produces a stream of `(x, y, z)` states. Music is derived from features of that trajectory.

In **Chaos**, the X, Y, and Z frequency multipliers default to **1×, 1×, 1×**. Try **1×, 2×, 3×** for a 3D Lissajous curve. Each X cycle then has two Y cycles and three Z cycles. Switch between XY and XZ to see the different loops. Live edits preserve phase. Use **Stop & reset** to return to the starting phases.

## Run

Install dependencies and start the Vite development server:

```bash
npm install
npm run dev
```

Then open [http://localhost:5173](http://localhost:5173). Click **Play**. Space also toggles play/pause.

`npm run build` creates the production site in `dist/`. The GitHub Pages workflow builds and deploys that directory automatically.

Live site: [https://jamesmittlerii.github.io/chaos-sequencer/](https://jamesmittlerii.github.io/chaos-sequencer/)

**Walkthrough:** [TUTORIAL.md](TUTORIAL.md) — first listen, mapping, lobes, voices, quantization, presets, and how to read the diagnostic log.

```bash
npm test    # pipeline determinism / RK4 bounds / preset encoding
```

## Shareable presets

The address bar is the preset. **••• → Copy link** puts a URL on the clipboard that recreates every control, including the selected system, its parameters, and seed.

Examples:

- Full snapshot (portable between people): `https://jamesmittlerii.github.io/chaos-sequencer/#p=…`
- Named library preset from this repo: [https://jamesmittlerii.github.io/chaos-sequencer/#preset=trio](https://jamesmittlerii.github.io/chaos-sequencer/#preset=trio)

Library presets are JSON files in `presets/`. Add `presets/my-pad.json` and list it in `presets/index.json` to get a short `#preset=my-pad` link after you push.

**Save** stores a name in this browser only (`localStorage`). That does not travel with a link — copy the share URL (or export JSON) to send a setup to someone else.

## Pipeline

```text
Selected chaotic flow
    → trajectory (x, y, z, t)
    → event detection
    → musical mapping
    → event scheduling
    → synthesis
```

| Stage | Module | Responsibility |
|---|---|---|
| 1 | `js/attractors.js` | Seven-system registry and RK4 integration. No musical knowledge. |
| 2 | `js/chaos-analyzer.js` | Zero crossings, extrema, distance, velocity, thresholds. |
| 3 | `js/event-generator.js` | Routes detected events to enabled voices. |
| 4 | `js/musical-mapper.js` | Normalized features → scale degrees, velocity, duration, register. |
| 5 | `js/sequencer.js` | Simulation time → audio clock; optional quantization blend. |
| 6 | `js/synth-voice.js` | Oscillator, ADSR, low-pass, pan. |
| 7 | `js/audio-engine.js` | AudioContext, master bus, voices. |

Every registered flow returns the same `{ x, y, z, t, dx, dy, dz }` state shape, so the musical pipeline remains independent of its equations.

## Default mapping (voice 1)

- **X zero-crossings** fire notes (sign of the crossing is the event type / destination lobe)
- **Y** selects a degree inside the chosen scale (not a raw MIDI number)
- **Z** maps to velocity
- **Trajectory speed** maps to duration (faster → shorter)
- **Distance from origin** maps to octave
- Timing is the raw simulation time (no grid) unless you raise **Quantization**

Each system starts with its standard chaotic parameters and a calibrated view/musical range. The same system, parameters, and seed always replay the same sequence. **Perturb seed** adds `1e-6` to `x₀` so you can hear sensitive dependence.

## Lobes

`x < 0` is state A (teal), `x > 0` is state B (ember). Each state has its own octave, velocity, duration, pan, optional scale, and degree weighting. A lobe crossing is a musical transition, not just another random note.

**Deep dive:** [LOBES.md](LOBES.md) — how lobe assignment works, every control in the panel, formulas, defaults, experiments, and interaction with Harmony / Voices / Modulation.

## Voices

All voices share one attractor. Each enabled voice responds to every matching event.

Expand a range in **Perform → Voices** to adjust the base octaves and durations. Presets store these settings. Lobe offsets and multipliers apply afterward.

| Voice | Default source | Base octaves | Base duration |
|---|---|---|---|
| Bass | X zero-crossings | 2–4 | 180–720 ms |
| Lead | Y maxima and minima | 3–4 | 60–320 ms |
| Percussion | Z threshold crossings | 3–5 | 40–110 ms |

## Rhythm

In **Perform**, raise **Quantization** from 0% (free timing) toward 100% (fully on the grid). Choose a grid and tempo once the slider is above zero. The DAW supplies tempo in plugin mode.
