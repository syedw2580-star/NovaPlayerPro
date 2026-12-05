# Nova Player Pro

A browser-based video player built with React, TypeScript, and the Web Audio API. Designed for watching local MKV/MP4 files and network streams without needing to install a desktop player.

Live site: [nova-player-pro.web.app](https://nova-player-pro.web.app)

## What It Does

- **Multi-track MKV & MP4 parsing in the browser**: Reads EBML (Matroska/WebM) and ISO BMFF (MP4/MOV/M4V) headers client-side to list embedded audio and subtitle tracks.
- **Audio track switching (even in Chrome/Edge)**: Browsers like Chrome and Edge don't expose `HTMLVideoElement.audioTracks` by default. When you switch to a secondary audio track (AAC, Opus, MP3, or FLAC), the player extracts and remuxes that track in the browser and plays it in sync through the same audio pipeline. Defaults to English when available.
- **Subtitle workspace**: Extracts embedded text subtitles (`SRT`, `ASS`/`SSA`, `WebVTT`, `tx3g`), auto-selects English, and lets you load external `.srt`/`.vtt`/`.ass` files. Includes timing sync (`±0.1s` / `±1.0s`), search across cues, inline cue injection/editing, and skips unextractable bitmap tracks (PGS/VobSub) without crashing.
- **Web Audio DSP**: Gain boost up to 300% with a compressor/soft-limiter stage, 5.1/7.1-to-stereo downmixing, EQ presets (Flat, Bass, Vocal, Cinema, Treble, Dialogue), dialogue presence boost, and audio delay adjustment.
- **Streams & URLs**: Plays `.m3u8` HLS streams via `hls.js`, direct video URLs, and YouTube/Vimeo links.
- **Playback tools**: A-B loop, playback speed, video filter presets (Cinema, HDR, Cyberpunk, Noir, Vintage, Night Vision), 3D modes, scene bookmarks, and custom playlists.
- **Local persistence**: Uses IndexedDB to keep uploaded files, playlists, bookmarks, and your last selected audio/subtitle tracks across refreshes.

## Running Locally

Requires Node.js 18+.

```bash
git clone https://github.com/syedw2580-star/NovaPlayerPro.git
cd NovaPlayerPro
npm install
npm run dev
```

To build the standalone single-file bundle (`dist/index.html`):

```bash
npm run build
```

You can also serve the built `dist/` folder directly with the included Python launcher (`http://localhost:4173`):

```bash
python start_player.py
```

On Windows, double-clicking `start_player.bat` does the same thing.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` / `K` | Play / Pause |
| `ArrowUp` / `ArrowDown` | Volume / Boost (`±10%`) |
| `V` | Toggle 300% Boost |
| `B` / `Shift+A` | Cycle audio track |
| `S` | Cycle subtitle track |
| `D` | Toggle dialogue boost |
| `[` / `]` (or `G` / `H`) | Subtitle delay `±1.0s` (hold `Shift` for `±0.1s`) |
| `Shift+J` / `Shift+L` | Audio delay `±0.1s` (hold `Ctrl` for `±1.0s`) |
| `R` / `U` | Reset audio & subtitle delay |
| `A` / `B` / `C` | Set loop A / Set loop B / Clear loop |
| `3` | Cycle 3D mode |
| `Shift+?` | Toggle shortcuts modal |

## Transcoding Helper (`universal_video.py`)

Browsers can't hardware-decode every codec found in MKV/AVI files (for example certain 10-bit profiles or AC-3/DTS audio). If a file plays with a black screen or unsupported audio, `universal_video.py` can remux or transcode it to browser-compatible H.264 + AAC MP4 with embedded subtitles:

```bash
python universal_video.py
```

If `ffmpeg` and `ffprobe` aren't on your `PATH`, the script downloads static binaries into `./tools/`.

## Project Layout

```text
src/
  App.tsx                          # Library state, track defaults, IndexedDB sync
  components/
    VideoPlayer.tsx                # Playback, synced alt-audio, overlays, controls
    SubtitleManager.tsx            # Cue list, search, sync controls, raw SRT editor
    CatalogueList.tsx              # Library, playlists, drag-and-drop upload
    BookmarksTab.tsx               # Scene bookmarks
  utils/
    embeddedSubtitleExtractor.ts   # Streaming MKV (EBML) & MP4 subtitle/track parser
    embeddedAudioExtractor.ts      # Client-side MKV/MP4 audio extractor & MP4 remuxer
    audioEngine.ts                 # Web Audio API DSP graph (boost, EQ, downmix, delay)
    subtitleParser.ts              # SRT / VTT / ASS parser
    db.ts                          # IndexedDB wrapper
  hooks/
    useAudioEngine.ts
    useKeyboardShortcuts.ts
    useFullscreen.ts
```

## Tech Stack

- React 19, TypeScript 5.8, Vite 8 (`vite-plugin-singlefile`)
- Tailwind CSS v4, Lucide icons, Motion
- `hls.js`, Web Audio API, IndexedDB
- Its Hosted on Firebase Hosting

## License

[MIT](LICENSE)
