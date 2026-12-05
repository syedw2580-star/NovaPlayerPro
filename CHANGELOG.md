# Changelog

## v1.2.1

### Added
- Client-side audio track extractor and MP4 remuxer (`embeddedAudioExtractor.ts`) so secondary MKV/MP4 audio tracks (AAC, Opus, MP3, FLAC) can be switched and played in browsers without `HTMLVideoElement.audioTracks` support (Chrome, Edge, Firefox).
- External `<audio>` routing in `AudioEngine` so 300% boost, EQ presets, dialogue boost, and audio delay work on switched tracks.
- IndexedDB persistence for `preferredAudioTrackId` and `preferredSubtitleTrackId`, plus cached embedded subtitle reuse on reload.

### Changed
- Automatically default both audio and text subtitle tracks to English when loading a video.

### Fixed
- Fixed MKV container detection when `activeVideo.title` lacks a file extension by checking `audio-mkv-*` track IDs and EBML magic bytes (`0x1A45DFA3`).
- Fixed 16 MB chunk-boundary offset drift in `extractMKVAudioTrack` when sliding the read buffer on full-length files.
- Fixed silent playback on switched audio tracks caused by `onTimeUpdate` re-seeking while `<audio>` was still seeking, and unlocked `AudioContext` synchronously on track switch.
- Surfaced `<audio>` decode errors via toast notifications instead of failing silently.

## v1.2.0

### Fixed
- Prevented crashes on MKV files with Blu-ray/DVD bitmap subtitles (`S_HDMV/PGS`, `S_VOBSUB`) by tagging them as `(Bitmap/PGS - Unextractable)` and rejecting binary payloads in the subtitle parser.
- Prioritized text subtitle tracks (SRT, ASS, VTT) over bitmap tracks during auto-selection.
- Paginated the Subtitle Manager cue list in 100-item chunks with a "Load More" button to avoid main-thread freezes on 1,500+ cue files.

## v1.1.9

### Fixed
- Stripped Matroska ASS/SSA packet headers (`ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text`), vector drawing commands (`{\p1}...{\p0}`), and `\h` hard spaces from embedded MKV tracks and external files.
- Added dynamic `Format:` column mapping and drag-and-drop/upload support for `.ass` and `.ssa` files.

## v1.1.8

### Fixed
- Kept subtitles bottom-aligned (`bottom: ${subtitlePosition}%`) and stripped `{\an8}` / `{\pos(...)}` override tags so captions respect the Y-Position slider.

## v1.1.7

### Added
- Parsed ASS alignment tags (`\an8`, `\an7`, etc.) across MKV extraction and SRT/VTT parsing, with a `TOP` badge in the Subtitle Manager cue list.

## v1.1.6

### Fixed
- Rendered `<i>`, `<b>`, `<u>`, `<font>`, and converted ASS style tags (`{\i1}`, `{\b1}`, `{\u1}`) via `sanitizeSubtitleHtml` instead of printing raw tags on screen.

## v1.1.5

### Changed
- Upgraded the MKV subtitle extractor to a 16 MB sliding buffer with 25 ms cooperative yielding and progressive cue streaming while indexing.
- Added loading indicators (`LOADING...`, `Indexing...`) while embedded subtitles are being extracted.

## v1.1.4

### Fixed
- Fixed aspect ratio switching (`Fit`, `Fill`, `Stretch`, `16:9`, `4:3`) by applying explicit `aspectRatio` and `objectFit` styles directly to the video element.

## v1.1.3

### Changed
- Updated Web Audio multichannel downmixing to support 5.1 (6ch) and 7.1 (8ch) streams with isolated center-channel routing for dialogue boost.

## v1.1.2

### Fixed
- Fixed long-playback audio/video drift by initializing `AudioContext` with `{ latencyHint: 'playback' }` and resyncing on seek, pause/resume, and rate changes.

## v1.1.1

### Added
- Added `universal_video.py` to remux or transcode incompatible MKV/AVI/MOV files to H.264 + AAC MP4 (auto-downloads static `ffmpeg`/`ffprobe` into `./tools/` if missing).
- Added a `Codec Fix` guide modal in the library header and decode error warnings.

## v1.1.0

### Changed
- Fixed the sidebar Expand/Compact toggle (440px / 660px) and shrank the standby drop box.
- Removed placeholder header labels (`Decoder: 200%`, `Render Mode: 10-Bit HDR`) and tightened button/dropdown spacing.

### Fixed
- Fixed embedded audio/subtitle track dropdown switching and the 300% boost quick toggle.
