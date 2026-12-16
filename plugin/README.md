# Lorenz MIDI effect

AGPLv3 MIDI effect for macOS (Audio Unit and VST3) and Windows (VST3). It runs the Lorenz sequencer in the plugin processor and shows the existing page in a web view. The website in the repository root stays a separate MIT-licensed program.

This build uses JUCE 9.0.5, also under the AGPL. Source for a binary is the git tag of this repository plus that JUCE tag.

## Standalone on macOS

Open Lorenz.app from the build path below. The internal stereo synth is on by default. Use **Sound** for waveforms, levels, mute, solo, envelope, filter and modulation. The native synth follows the web controls and may sound slightly different.

For external MIDI, choose a destination in **Options → Audio/MIDI Settings**. Uncheck **I/O → internal synth** for MIDI-only playback. Stop playback before changing destinations.

Click **Play** or press Space to play or pause. **Stop & reset** returns to the beginning. Under **Perform → Rhythm**, raise Quantization above zero to enable Tempo and Grid. Simulation speed controls how fast the attractor moves.

The local app is ad hoc signed. The release installer includes only AU and VST3.

## Build

```bash
cmake -S plugin -B plugin/build -DCMAKE_BUILD_TYPE=Release
cmake --build plugin/build --config Release
ctest --test-dir plugin/build -C Release --output-on-failure
```

Products:

- `plugin/build/LorenzMIDI_artefacts/Release/AU/Lorenz.component`
- `plugin/build/LorenzMIDI_artefacts/Release/VST3/Lorenz.vst3`
- `plugin/build/LorenzMIDI_artefacts/Release/Standalone/Lorenz.app`

`lorenz_engine_test` checks the C++ renderer against `tests/lorenz-fixture.csv`, which the JavaScript renderer produced. `lorenz_host_test` plays the processor with the editor closed and checks transport, preset state, and factory presets. `lorenz_host_test --ui` loads the page and checks that the synth is hidden. Use `--standalone-ui` to verify the standalone mixer, title and transport.

Look for **Lorenz** under **Rheosoft** in the plug-in browser. In Logic Pro, insert it in the MIDI FX slot above a software instrument. Play starts when the DAW transport starts. Reset and Perturb start the sequence at the current playhead. The saved plugin state is the same preset JSON the website uses.

## Steinberg VST3 validator

From the repository root on macOS, use Git, CMake 3.25 or newer and the Xcode command line tools. The first command downloads the pinned [Steinberg VST3 SDK](https://github.com/steinbergmedia/vst3sdk/tree/v3.8.1_build_84) and builds its validator in the ignored build folder. The second command tests the Release bundle directly.

```bash
bash plugin/tools/build-validator.sh
plugin/build/vst3-tools/bin/Release/validator "$PWD/plugin/build/LorenzMIDI_artefacts/Release/VST3/Lorenz.vst3"
```

For the current terminal session, `export PATH="$PWD/plugin/build/vst3-tools/bin/Release:$PATH"` makes `validator` available from any directory. On Windows, run the build script from Git Bash with Visual Studio 2026 installed and use `validator.exe`.

## pluginval

Both release jobs verify the SHA-256 of [pluginval 1.0.4](https://github.com/Tracktion/pluginval/releases/tag/v1.0.4) and run level 10 with editor tests enabled. Windows checks the VST3. macOS checks the signed VST3 and the registered AU. A nonzero exit blocks packaging. Warnings remain visible in the logs.

On macOS, set `PLUGINVAL` to the executable inside the app. Run each format separately so the results identify the plugin that produced them.

```bash
export PLUGINVAL="$HOME/Applications/pluginval.app/Contents/MacOS/pluginval"
"$PLUGINVAL" --strictness-level 10 --validate "$PWD/plugin/build/LorenzMIDI_artefacts/Release/VST3/Lorenz.vst3"
"$PLUGINVAL" --strictness-level 10 --validate "AudioUnit:MidiEffects/aumi,LzSq,LnFr"
```

## Release checks

The macOS and Windows jobs run the engine and headless host tests and require the Steinberg validator to pass. macOS validates the signed VST3 in the staging directory. Windows validates the Release VST3 before building the installer. Before packaging on macOS, the workflow temporarily installs the signed AU in the runner's user Components folder. It checks the signature, Rheosoft name, release version, and sandbox status, then runs `auval -v aumi LzSq LnFr`. A failure blocks publication. The installer check requires a clean runner and will not overwrite an existing user AU.

To check an existing user installation without replacing it, pass its expected version from the repository root. If `PLUGINVAL` is set, this command also runs the level 10 AU check after `auval`.

```bash
xcrun swift plugin/packaging/macos/validate-au.swift 0.7.1
```
