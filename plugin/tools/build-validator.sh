#!/usr/bin/env bash
# Build Steinberg's command-line validator locally or on a release runner.
set -euo pipefail

cd "$(dirname "$0")/.."
sdk=build/vst3sdk
tools=build/vst3-tools
tag=v3.8.1_build_84
revision=3cdf9ca5d1f5b1b21e0a86832aa4abe55607bd96

if [[ ! -d "$sdk/.git" ]]; then
  git clone --depth 1 --branch "$tag" https://github.com/steinbergmedia/vst3sdk.git "$sdk"
fi
if [[ "$(git -C "$sdk" rev-parse HEAD)" != "$revision" ]]; then
  echo "Expected Steinberg SDK $tag ($revision) in plugin/$sdk" >&2
  exit 1
fi
git -C "$sdk" submodule update --init --depth 1 --jobs 4 base cmake pluginterfaces public.sdk

case "$(uname -s)" in
  Darwin) platform=(-DCMAKE_OSX_DEPLOYMENT_TARGET=11.0) ;;
  MINGW*|MSYS*) platform=(-G "Visual Studio 18 2026" -A x64) ;;
  *) echo "Use macOS or Git Bash on Windows." >&2; exit 1 ;;
esac

cmake -S "$sdk" -B "$tools" "${platform[@]}" -DCMAKE_BUILD_TYPE=Release \
  -DSMTG_ENABLE_VSTGUI_SUPPORT=OFF \
  -DSMTG_ENABLE_VST3_PLUGIN_EXAMPLES=OFF \
  -DSMTG_ENABLE_VST3_HOSTING_EXAMPLES=OFF
cmake --build "$tools" --config Release --parallel 4 --target validator
