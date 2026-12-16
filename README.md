# spiderai-studio-assets
Downloadable assets for SpiderAI Studio (voice packs)

## Building the voice pack

`.github/workflows/voice-pack.yml` builds the VieNeu voice pack on GitHub's Windows x64 and macOS Intel runners. The scripts in `scripts/` are copied from SpiderAI Studio. A pack is only produced if it can actually speak: `fetch-voice-models` reads a test sentence with it. To run it, go to Actions → voice-pack → Run workflow. Tick `upload` to merge the new packs into the `voice-pack-v1` release.
