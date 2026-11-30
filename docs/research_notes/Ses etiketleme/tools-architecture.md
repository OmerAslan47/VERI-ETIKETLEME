# Audio annotation tools: architecture and data model (state as of 30 Nov 2026)

Conventions: "(checked)" = I opened the page, file or API response in this session. "(unverified)" = only a search snippet, a secondary source, or my own inference. Note: WebFetch returns model-written summaries of pages, so quoted fragments come from those summaries and code line numbers were not available; exact constants should be re-read in the repo before being copied.

Abbreviations for sources: LS = github.com/HumanSignal/label-studio (branch `develop`), AU = `web/libs/editor/src/lib/AudioUltra`.

## 1. Label Studio: the Audio tag, AudioUltra, regions, result JSON, ML backend

### Takeaway
Label Studio's audio is a React/MobX editor tag (`<Audio>`) that wraps its own in-house engine "AudioUltra" (TypeScript, canvas layers, optional spectrogram, three decoders). A region is a `{start, end, channel}` span; labels, text and choices are separate result items that share the region id. Pre-annotation is a plain HTTP `/predict` call returning `{"results":[{"result":[...], "score", "model_version"}]}`.

### Cited Findings

**Installed version and templates (checked, local files)**
- Installed: label-studio 1.23.2 (`pip show`). GitHub latest release is also 1.23.2, published 2026-09-29 (checked) — [GitHub releases API](https://api.github.com/repos/HumanSignal/label-studio/releases/latest). Its notes are security/export related, nothing audio.
- Bundled templates, folder `label_studio/annotation_templates/audio-speech-processing/` (checked, read from disk). Key XML:
  - `automatic-speech-recognition`: `<Audio name="audio" value="$audio" zoom="true" hotkey="ctrl+enter" />` + `<TextArea name="transcription" toName="audio" rows="4" editable="true" maxSubmissions="1" />`. Result is only a `textarea` item with `value.text:["..."]`, no times.
  - `automatic-speech-recognition-using-segments`: `<Labels name="labels" toName="audio"><Label value="Speech"/><Label value="Noise"/></Labels>`, `<Audio .../>`, `<TextArea name="transcription" toName="audio" rows="2" editable="true" perRegion="true" required="true" />`.
  - `intent-classification`: `<Labels name="labels" toName="audio"><Label value="Segment"/></Labels>` + `<Choices name="intent" toName="audio" perRegion="true" required="true">` with Question, Request, Satisfied, Interested, Unsatisfied.
  - `signal-quality-detection`: `<Rating name="rating" toName="audio" maxRating="10" icon="star" size="medium" />` + `<Audio .../>`; result `{"value":{"rating":8},"type":"rating"}`, whole-file, no region.
  - `sound-event-detection`: `<Labels name="label" toName="audio" zoom="true" hotkey="ctrl+enter"><Label value="Event A" background="red"/><Label value="Event B" background="green"/></Labels>`.
  - `speaker-segmentation`: same shape, `<Label value="Speaker one" background="#00FF00"/>`, `<Label value="Speaker two" background="#12ad59"/>`.
  - `speech-transcription` (config only in `config.yml`, no `config.xml`): `<Audio name="audio" value="$audio" />`, `<Labels name="label" toName="audio"><Label value="Speech"/><Label value="Noise" background="grey"/></Labels>`, `<TextArea name="transcription" toName="audio" perRegion="true" whenTagName="label" whenLabelValue="Speech" displayMode="region-list"/>`, `<Choices name="sentiment" toName="audio" showInline="true" perRegion="true" whenTagName="label" whenLabelValue="Speech">` with Positive/Neutral/Negative (emoji `html`).
  - `conversational-analysis` (config in `config.yml`): `<Audio name="audio" value="$audio" hotkey="space" sync="text"/>`, `<Paragraphs audioUrl="$audio" sync="audio" name="text" value="$text" layout="dialogue" textKey="text" nameKey="author" granularity="paragraph" contextscroll="true" />`, `<ParagraphLabels name="label" toName="text">` with Positive/Negative. Task data: `text` is an array of `{author, text, start, end}` (some entries use `duration` instead of `end`).
- Note: `whenTagName`/`whenLabelValue` (conditional per-region fields) appear in the bundled template but are not documented on the TextArea tag page (checked, [TextArea docs](https://labelstud.io/tags/textarea)); `granularity` is not documented on the Paragraphs page either (checked, [Paragraphs docs](https://labelstud.io/tags/paragraphs)).

**`<Audio>` tag parameters (checked)** — [Audio tag docs](https://labelstud.io/tags/audio) and [model.js](https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/tags/object/Audio/model.js):
- `name`, `value` ($field with path or URL), `defaultspeed` (1, range 0.5-2), `defaultscale` (1, y amplitude), `defaultzoom` (1, range 1-1500 in docs), `defaultvolume` (1, 0-1), `hotkey` (play/pause), `sync` (name of object to sync with), `height` (96), `waveheight` (32, min height per channel in splitchannels), `spectrogram` (bool, default false, shows spectrogram on load), `splitchannels` (bool, false, "requires more memory"), `decoder` (`webaudio` default, `ffmpeg`, `none`; the code enum also has `wasm-stream`, not in docs), `player` (`html5` default, `webaudio`).
- Undocumented model props in code: `muted`, `zoom`, `volume`, `speed` (booleans that show/hide controls, default true), `showlabels`, `showscores`, `cursorwidth` ("2"), `cursorcolor` ("#333"), `autocenter`, `scrollparent`.
- `decoder="none"`: "loads large files quickly but disables waveform visualization" (docs). In `MediaLoader` it forces HTML5 playback and reads only metadata (`audioElement.preload = "metadata"`) (checked, [MediaLoader.ts](https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Media/MediaLoader.ts)).
- Result parameters documented: `original_length` (s), `value.start`, `value.end`, `value.channel`. Docs example: `{"original_length":18,"value":{"start":3.1,"end":8.2,"channel":0,"labels":["Voice"]}}`.

**AudioUltra structure (checked, GitHub contents API + files)**
- Directories in AU: `Analysis, Common, Controls, Cursor, Interaction, Media, Regions, Timeline, Tooltip, Visual, hooks, react, __tests__`, plus `Waveform.ts`, `index.ts` — [contents API](https://api.github.com/repos/HumanSignal/label-studio/contents/web/libs/editor/src/lib/AudioUltra?ref=develop).
- `Waveform.ts` composes `MediaLoader` (load/decode), `Visualizer` (layers, zoom, scroll), a `Player` (`Html5Player` or `WebAudioPlayer`), and `Timeline`, `Regions`, `Cursor`, `Tooltip`. Options include `decoderType` (webaudio/ffmpeg/wasm-stream/none), `playerType`, `splitChannels`, `followCursor` ("center"/"paged"/false), `seekStep` (default 1 s), `rate`, `volume`, `amp`. Events: play, pause, playing, seek, playend, load, error, buffering, rateChanged, volumeChanged, zoom, scroll, resize, frameDrawn, layersUpdated plus region events. Player is forced to HTML5 for ffmpeg and wasm-stream. For wasm-stream files over 30 min the view auto-zooms to a window clamped to 300-1200 s — [Waveform.ts](https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Waveform.ts).
- Media dir files: `AudioDecoder, AudioDecoderPool, BaseAudioDecoder, MediaLoader, SplitChannel, SplitChannelWorker, WasmStreamingDecoder, WaveformAudio, WebAudioDecoder`. Visual dir: `ColorMapper, Layer, LayerGroup, Loader, PlayHead, Visualizer, WindowFunctions, Composition/, Renderer/`. Analysis dir: `FFTProcessor.ts`, `MelBanks.ts` (checked, contents API).

**Decoding (checked)**
- Default `webaudio` path: whole file downloaded with `XMLHttpRequest` as `arraybuffer` (cache-busting `lsref=1` param unless signed URL), then `AudioContext.decodeAudioData` (callback form on Safari); each channel kept as one full `Float32Array`; mono mix unless `multiChannel` (= `splitchannels`) — [WebAudioDecoder.ts](https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Media/WebAudioDecoder.ts). The whole decoded file lives in memory; no streaming. This is why the docs warn splitchannels needs more memory.
- `wasm-stream` path: streams from a URL in 10 s chunks (`samplesPerChunk = sampleRate * 10`), each decoded on demand in a WASM worker from `@humansignal/audio-file-decoder` (`decode-audio.wasm`; a code comment mentions FFmpeg seeking). Chunk store is `rawChunks[channel][chunk]` Float32Arrays with LRU eviction (`MAX_CACHED_CHUNKS = 200`, adapted to zoom), loads only when the visible window is at most `loadingThreshold ?? 1800` s, with 30 s behind / 90 s ahead padding, prefetch next 2 and previous 1 chunk, silent placeholder on cache miss, 3 retries then silence, presigned-URL refresh (S3/GCS/Azure expiry parsing). Worker is single-threaded and serialized — [WasmStreamingDecoder.ts](https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Media/WasmStreamingDecoder.ts).
- `waveform` selection of `wasm-stream` for non-WAV is behind a feature flag in the constructor (checked, Waveform.ts); flag names are not public settings.

**Rendering (checked, [Visualizer.ts](https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Visual/Visualizer.ts))**
- One visible `main` canvas; offscreen layers (`background`, `waveform`, `waveform-resize` with `difference` blend, `regions` LayerGroup, and when the spectrogram flag is on `spectrogram`, `spectrogram-resize`, `progress`, `spectrogram-grid`) are composited onto it each frame, then the playhead. Layout stack: timeline on top, waveform above spectrogram.
- Windowed rendering: canvas is only container width and `position: sticky`; a filler div (`width = fullWidth + 1 px`) provides native scrolling; the visible window is redrawn. `zoomedWidth = width * zoom`.
- Zoom: `maxZoom` default 1500, recomputed as `ceil(dataLength / width)` (up to one sample per pixel); `setZoom` clamps 1..maxZoom; Ctrl/Cmd+wheel zoom inside `requestAnimationFrame`. A `RateLimitedRenderer` throttles composition. `devicePixelRatio` is applied to layers. Whether the waveform uses min/max per pixel is in `WaveformRenderer` which I did not open (gap).
- Split channels: `SplitChannel.ts` / `SplitChannelWorker.ts` exist in Media (a worker is used for per-channel processing; contents not opened).

**Spectrogram (checked)**
- Exists, controlled by the `spectrogram` tag param and (in the version of code I read) by feature flag `FF_AUDIO_SPECTROGRAMS`. Options: `spectrogramScale` default `"mel"`, `spectrogramHopFactor` default 2, colour scheme default VIRIDIS (`ColorMapper`), `spectrogramFftSamples`, `numberOfMelBands`, `spectrogramWindowingFunction` (Hann default in `FFTProcessor`), `spectrogramMinDb`, `spectrogramMaxDb`.
- `FFTProcessor`: uses `webfft`, runs on the calling thread (no worker), output bins `fftSamples/2+1`, magnitude normalised by FFT size (dB conversion elsewhere), Mel bank cache — [FFTProcessor.ts](https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Analysis/FFTProcessor.ts).
- Timeline: PR "FIT-173: Audio spectrograms" #7740 merged 2025-06-13 (checked, [PR API](https://api.github.com/repos/HumanSignal/label-studio/pulls/7740)); it points to #7400 (opened 2025-04-20) for the real work. Docs PR #7922 "Add spectrogram parameter to Audio tag page" opened 2025-07-06; PR #8116 "interactive resize handles for waveform and spectrogram" opened 2025-08-08; PR #7820 fixed split-channel + spectrogram blank space (all from the search result list, checked via [issue search API](https://api.github.com/search/issues?q=repo:HumanSignal/label-studio+spectrogram+audio&per_page=8)). Which numbered release first shipped the spectrogram: not found (unverified).
- Open issues of interest: #9658 "Audio playback cuts off too early" (2026-03-27), #7267 amplitude y-scale request (2025-03-21), #8963 `formatTime` throws on `Infinity` duration (2025-12-08) (same search result).

**Regions and tag view (checked)**
- Drag on the waveform creates a region once the cursor moves more than 5 px; zero-length regions are deleted on mouseup; a mousedown on an existing hovered region does not start a new one unless Shift is held; no snapping; new region is a `Segment` (no labels) or `Region` (when labels are active) — [Regions.ts](https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Regions/Regions.ts). Overlap is allowed (no overlap check seen).
- `view.tsx`: `Waveform` is created with `src, decoderType, playerType, splitChannels, volume, amp, zoom, rate, regions:{createable: !readonly}`; the model reacts to `regionCreated`, `regionSelected` (Ctrl/Cmd extends selection), `regionUpdatedEnd` — [view.tsx](https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/tags/object/Audio/view.tsx). Controls component shows time, speed, zoom; spectrogram toggle via `toggleVisibility`.
- Hotkeys registered in group "Audio / Audio Segmentation": `region:delete` and `segment:delete` (clear selected), `region:delete-all`. Persisted default settings name `audio:playpause`, `audio:step-backward`, `audio:step-forward` (key values not seen). The tag's `hotkey` param calls `togglePlay()` via `onHotKey`. Template hotkeys seen: `ctrl+enter`, `space` (templates above) (checked, view.tsx + model.js).
- Serialization (checked, [AudioRegionModel.js](https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/regions/AudioRegion/AudioRegionModel.js)): `serialize()` returns `{original_length: ws.duration, value:{start, end, channel}}`; `channel` defaults to 0. `id`, `from_name`, `to_name`, `type` are added by the generic area/result layer (not in this file).
- Sync: `SyncableMixin`; events `play`, `pause`, `seek`, `speed`, data `{playing, time, speed}`; with `<Paragraphs contextscroll="true">` the paragraph segments are loaded as locked, external regions on the waveform (model.js).

**Real annotation `result` example (checked, from bundled template comments, 1.23.2)** — ASR-using-segments template: two items with the same `id` (region id `wavesurfer_...`) joined by that id:
```json
{"original_length":3.77437641723356,"value":{"start":0.9167245904503621,"end":2.4340618436095824,"labels":["Speech"]},"id":"wavesurfer_8q3en87p138","from_name":"labels","to_name":"audio","type":"labels"}
{"original_length":3.77437641723356,"value":{"start":0.9167245904503621,"end":2.4340618436095824,"text":["Wow wow wow!!!...."]},"id":"wavesurfer_8q3en87p138","from_name":"transcription","to_name":"audio","type":"textarea"}
```
Choices per region: `value:{start,end,choices:["Question"]}` `type:"choices"`, same id. Whole-file textarea has no `start/end/original_length`. Time unit: seconds (float). Hex-like ids `wavesurfer_<random>` come from the older wavesurfer-based editor; the template comments are legacy-format examples, so newer exports may differ in id style (unverified).

**Paragraphs tag (checked, [docs](https://labelstud.io/tags/paragraphs))**: params `valueType` (json|url), `audioUrl`, `sync`, `showPlayer`, `saveTextResult` (yes|no), `layout` (none|dialogue), `nameKey` ("author"), `textKey` ("text"), `contextScroll`. Data: array of `{text, author, start, end}`.

**ML backend protocol (checked)**
- Server routes (Flask) in `label_studio_ml/api.py`: `POST /predict`, `POST /setup`, `POST /webhook`, `GET /health` and `/`, `GET /metrics` — [api.py](https://raw.githubusercontent.com/HumanSignal/label-studio-ml-backend/master/label_studio_ml/api.py).
- `/predict` request JSON: `tasks`, `label_config`, `project` (`"<id>.<...>"`), `params` (including `context` with `annotation_id`, `draft_id`, `user_id`, `result`). Response: `{"results": [ ... ]}` where each element is a prediction (`ModelResponse.model_dump()` → `predictions`).
- Python hook: `predict(self, tasks, context, **kwargs)` returns predictions; `fit(self, event, data, **kwargs)` for training on `ANNOTATION_CREATED/UPDATED` webhooks (checked, [ML docs](https://labelstud.io/guide/ml_create)).
- ASR example (NeMo, `examples/nemo_asr/model.py`, checked): reads `task['data'][value]`, `get_local_path`, `_model.transcribe(audio=paths)`, returns per task `{"result":[{"from_name":<TextArea name>,"to_name":<Audio name>,"type":"textarea","value":{"text":[text]}}],"score":1.0,"model_version":"<Class>-v0.0.1"}` — [model.py](https://raw.githubusercontent.com/HumanSignal/label-studio-ml-backend/master/label_studio_ml/examples/nemo_asr/model.py). Whole-file transcript only (no segment times).
- The ML repo's examples list (26 dirs, checked) has only `nemo_asr` and `deepgram` as speech-related; no whisper, no diarization/pyannote example — [examples listing](https://api.github.com/repos/HumanSignal/label-studio-ml-backend/contents/label_studio_ml/examples?ref=master). Segmentation pre-annotation would use the same result shape as the region template (labels + textarea items sharing one `id`), which is inferred from the template result, not from an official example (unverified).
- HumanSignal says (blog, 2026-01-23) its new dedicated Enterprise transcription UI is built on a "programmable UI engine" of standard React components: audio left, transcript right synced, overlapping segments auto laid out in swim lanes, segments movable/splittable/mergeable, shortcuts for play/pause/jump/split/merge/delete (checked, [HumanSignal blog](https://humansignal.com/blog/building-a-better-ui-for-audio-transcription-at-scale/)). Enterprise only; not in the open-source editor.

### Inferences
- The editor design to copy: one sticky canvas of container width + native scroll filler + offscreen layers (waveform, spectrogram, regions, playhead) composed in rAF; zoom up to 1 sample/pixel; decode either whole (short files) or in 10 s chunks with LRU (long files).
- Result model worth copying: region geometry once (`start,end,channel`) + each annotation field as a separate item keyed by the same region id, plus `original_length` for sanity checks.
- Their spectrogram FFT runs on the main thread; a desktop app can do better by computing in the Electron main process / a worker (inference).

### Gaps
- Exact default key values for `audio:playpause`, step keys, and the full hotkey list for the Audio tag: not found (the `hotkeys` defaults file was not opened).
- `WaveformRenderer` min/max algorithm, `Segment`/`Region` overlap rules, and split-channel region channel assignment: not opened.
- First release number containing the spectrogram and the `wasm-stream` decoder: release notes page was not reachable (docs moved to docs.humansignal.com; not fetched).
- No official LS example of diarization or Whisper pre-annotation with segment results.

## 2. Other programs: architecture and data model

### Takeaway
Every serious tool is a time-aligned "tier/layer of labelled spans on top of a waveform (and often spectrogram)". File formats are simple: Audacity tab-separated TXT, Praat TextGrid (interval and point tiers), ELAN EAF (XML, typed tiers with constraints and controlled vocabularies), Sonic Visualiser `.sv/.svl` and CSV, Raven tab-delimited selection tables, oTranscribe JSON. These formats are good import/export targets.

### Cited Findings

**Audacity** (checked)
- Label track format: plain tab-delimited text, one label per line: start (s), end (s), optional text; point label has start = end. Extended format (option "Exported Label Style") adds a second line starting with a backslash holding low and high frequency in Hz (`\<TAB>6928.456055<TAB>6928.456055`); undefined frequency is `-1.000000`; UTF-8 recommended — [Audacity manual: importing and exporting labels](https://manual.audacityteam.org/man/importing_and_exporting_labels.html). Spectral selection labels come from spectrogram selections.
- Repo is in active development (`pushed_at` 2026-11-30); README says "We're currently working on Audacity 4" and 3.x patches go to branch `audacity3` — [README](https://raw.githubusercontent.com/audacity/audacity/master/README.md), [API](https://api.github.com/repos/audacity/audacity).

**Praat TextGrid** (checked) — [TextGrid file formats](https://www.fon.hum.uva.nl/praat/manual/TextGrid_file_formats.html)
- Long text format: header `File type = "ooTextFile"`, `Object class = "TextGrid"`, `xmin`, `xmax`, `tiers? <exists>`, `size = N`, then `item []:` with `item [n]:` blocks.
- `IntervalTier`: `class`, `name`, `xmin`, `xmax`, `intervals: size = N`, each `intervals [i]:` has `xmin`, `xmax`, `text`; intervals are contiguous, start where previous ends, positive duration, at least one interval (gap-free partition of the tier).
- `TextTier` (point tier): `points: size = N`, each `points [i]:` has `number` (time) and `mark`; times strictly increasing. Quote inside text is doubled (`""`). Short format also exists (not opened).

**ELAN** (partly checked)
- EAF is XML with tier-based data model, time-aligned annotations linked to time slots; same-tier annotations may not overlap; constraint types for tier types: None, Time Subdivision, Symbolic Subdivision, Symbolic Association (and Included In) — search snippet describing the [EAF 3.0 spec PDF](https://www.mpi.nl/tools/elan/EAF_Annotation_Format_3.0_and_ELAN.pdf) (the PDF itself came back as binary, so details below are unverified).
- Structure (unverified, from my knowledge and the tool's recollection): `ANNOTATION_DOCUMENT` > `HEADER` (media descriptors), `TIME_ORDER` of `TIME_SLOT` (ms), `TIER` (TIER_ID, LINGUISTIC_TYPE_REF, optional PARENT_REF) containing `ANNOTATION` > `ALIGNABLE_ANNOTATION` (two slot refs) or `REF_ANNOTATION` (ANNOTATION_REF), `LINGUISTIC_TYPE` (TIME_ALIGNABLE, CONSTRAINTS, CONTROLLED_VOCABULARY_REF), `CONSTRAINT`, `CONTROLLED_VOCABULARY`.
- Current version listed: ELAN 7.1 (checked, [download page](https://archive.mpi.nl/tla/elan/download)); no release date shown. The older page mpi.nl/tools/elan.html still lists 2.6.3 (checked) — stale.

**Sonic Visualiser** (checked, [reference manual 4.0](https://www.sonicvisualiser.org/doc/reference/4.0/en/))
- Panes (vertically stacked, time axes aligned) hold layers (stacked, share zoom). Layer types: Waveform (peak+mean per pixel, linear/dB/meter scale, separate/mean/butterfly channels, draws samples when zoomed far in), Time Ruler, Spectrogram, Time Instants, Regions (duration, value, label), Text. Spectrogram parameters: window size, overlap, oversampling 1/2/4/8x, window shape (Hann default), colour scale (linear, meter, dBV, dBV², phase), normalization (column/view/hybrid), gain, colour map, threshold, peak bins vs frequencies, linear or log (piano) axis; presets Plain, Melodic Range, Peak Frequency.
- Export a layer by extension: `.csv`, `.txt` (tab), `.svl` (XML), `.ttl` (RDF Turtle), `.mid`; session `.sv` stores layout, layers, data and a reference to audio (not the audio).
- Latest version 5.2.1, 21 March 2025 (checked, [homepage](https://www.sonicvisualiser.org/)).

**Raven Pro/Lite** (unverified) — only third-party snippets: selection table columns `Selection, View, Channel, Begin Time (s), End Time (s), Low Freq (Hz), High Freq (Hz)` plus file columns (R package vignette [Rraven](https://cran.r-project.org/web/packages/Rraven/vignettes/Rraven.html), search snippet). Delimiter (tab) and official spec not confirmed. Model: a box in time x frequency drawn on spectrogram, rows in a table, extra user columns for annotation.

**Subtitle Edit / Aegisub** (partly checked)
- Aegisub (checked, [timing doc](https://aegisub.org/docs/latest/timing/)): waveform with draggable height, a spectrum-analyser mode (frequency vs time, colour = loudness; FFTW3 raises quality); left-click sets start, right-click sets end, drag handles; Shift snaps to other lines/keyframes, Ctrl drags shared boundaries, Alt moves all selected; default keys `s` play selection, `q` 500 ms before selection start, `w` 500 ms after selection end, `e` first 500 ms, `d` last 500 ms, `g` commit, `z`/`x` previous/next line without saving; optional "go to next line on commit"; auto-commit; karaoke mode by syllable.
- Subtitle Edit: repo license MIT, pushed 2026-11-30 (checked, [API](https://api.github.com/repos/SubtitleEdit/subtitleedit)); Subtitle Edit 5 (Avalonia, beta per docs) audio visualizer has waveform-only, spectrogram-only and combined modes, "Seek silence", scroll = move, Ctrl+scroll = horizontal zoom, Shift+scroll = vertical zoom, middle-drag = pan, drag in empty area creates a subtitle, shortcuts configurable and exportable to a `.shortcuts` JSON file (search snippet of [Avalonia docs](https://niksedk.github.io/subtitleedit-avalonia/features/audio-visualizer.html); unverified, not opened).

**Transcription players**
- oTranscribe (checked, [README](https://raw.githubusercontent.com/oTranscribe/oTranscribe/master/README.md)): keyboard-first (Esc pause, F1 rewind, F2 forward, F3/F4 speed), `contentEditable` text, autosave to `localStorage` each second, `.otr` JSON file with `text` (HTML), `media`, `media-source`, `media-time`; webpack + Workbox. License not stated in the README fetched.
- Express Scribe (NCH): "Auto Backstep on Stop" in milliseconds, e.g. 1500 winds back 1.5 s, 0 disables, max 60000 (search snippet of NCH knowledge base, unverified because my fetch of the kb page returned no value); global hotkeys while typing in other apps; variable speed; foot pedal emulates keystrokes / configured under Options > Control (snippets, unverified). Pitch-preserving speed claim comes from a third-party blog (unverified).

**Audino** (checked)
- Repo `midas-research/audino` (the `midas-network` path 404s): "Open source audio annotation tool for humans", 1148 stars, not archived, last push 2026-02-03, README says `main` is actively developed (checked via [API](https://api.github.com/repos/midas-research/audino) and [repo page](https://github.com/midas-research/audino)). Current stack is CVAT-derived (cvat_server, cvat_db, Redis, Docker) with a separate `audino-frontend`; features: transcription and labelling for VAD, diarization, speaker id, ASR, emotion recognition. No wavesurfer mention found, export formats not listed.
- The old (2020) Audino was a Flask + React + wavesurfer.js app (unverified, from my memory, not checked).

**Commercial editors (docs only)**
- Encord (checked, [annotate-audio](https://docs.encord.com/platform-documentation/Annotate/annotate-label-editor/annotate-audio)): Audio Region objects with Transcript attributes; click-drag on waveform or timeline; Speaker + Transcription fields; right-hand Transcription Pane in chronological order; Ctrl/Cmd+C/V copy regions; range hotkeys Alt+V (fill to playhead), Alt+Right/Left expand/shrink right, Alt+Shift+Left/Right expand/shrink left; overlapping regions can be hidden; "STRONGLY recommend generating a waveform file for any audio files that are an hour or longer", made with `audiowaveform -i ./input.mp3 -o ./waveform-output.json`, same base name as the audio, same storage location.
- Labelbox (checked, [audio editor](https://docs.labelbox.com/docs/audio-editor)): waveform + spectrogram per data row; timeline resolution default 500 ms (slider changes it); ontology classifications radio/checklist/free text, global or temporal or nested; Whisper-based transcription over a selected range; 10 s back/forward buttons, speed control; Space play/pause, arrows move one frame, Shift+mouse selects frames, Cmd/Ctrl+/ shows shortcuts. Export format described in separate developer guides (not opened).
- SuperAnnotate: no editor documentation found; `docs.superannotate.com/docs/audio-editor` returned 404 (checked) and the search found only marketing pages — treat as gap.

### Inferences
- Interchange formats worth supporting for export: Audacity labels TXT (cheap), Praat TextGrid (needs gap-free interval tiers; fill gaps with empty-text intervals), ELAN EAF (only if tier hierarchy is needed), CSV/JSON of start,end,label,text.
- Time units differ: seconds float (LS, Audacity, Praat, SV), milliseconds integer (ELAN time slots, Encord SDK per snippet). Store seconds or integer milliseconds internally and convert at the edge.

### Gaps
- ELAN EAF attribute tables, ELAN controlled-vocabulary XML, and ELAN keyboard shortcuts: the PDF/manual pages did not yield readable text.
- Raven selection table spec and Raven Lite capability limits: no official source opened.
- Express Scribe pitch-preserving speed, foot-pedal mapping defaults: no primary source.
- Subtitle Edit classic (WinForms) manual and default shortcuts: not opened.

## 3. Licenses (verified from repo/API/official page where marked)

### Takeaway
Label Studio, wavesurfer.js, Subtitle Edit are permissive (Apache-2.0, BSD-3-Clause, MIT); peaks.js is LGPL-3.0; Audacity, Praat, Sonic Visualiser, ELAN are GPL family; Audino has conflicting statements (MIT file vs CC BY-NC README text). For a commercial or closed desktop app, copying code from GPL tools is not safe; reimplementing the ideas is.

### Cited Findings
| Project | License | Evidence |
|---|---|---|
| Label Studio (repo) | Apache-2.0, "© Heartex 2020-2025" | README text on [repo page](https://github.com/HumanSignal/label-studio) (checked); local `licenses/LICENSE` and `NOTICE` exist in 1.23.2 dist-info (listed, not read) |
| Label Studio editor (`web/libs/editor`, AudioUltra) | No separate license found; part of the Apache-2.0 repo | inference; no per-directory LICENSE opened (unverified) |
| label-studio-ml-backend | Apache-2.0 | [GitHub API](https://api.github.com/repos/HumanSignal/label-studio-ml-backend) (checked) |
| wavesurfer.js | BSD-3-Clause; pushed 2026-11-24; ~10.5k stars | [GitHub API](https://api.github.com/repos/katspaugh/wavesurfer.js) (checked) |
| peaks.js (BBC) | LGPL-3.0 per GitHub API (pushed 2026-10-21); README says development moved to Codeberg (codeberg.org/chrisn/peaks.js) and points to a COPYING file | [GitHub API](https://api.github.com/repos/bbc/peaks.js), [README](https://raw.githubusercontent.com/bbc/peaks.js/master/README.md) (checked) |
| Audacity | "GPLv3"; most files GPLv2-or-later with exceptions (third-party, VST3). GitHub API shows NOASSERTION | [README](https://raw.githubusercontent.com/audacity/audacity/master/README.md) (checked) |
| Praat | Most source GPL v2-or-later (also v3 option); "the whole of Praat is distributed under the GPL, version 3 or later"; contains third-party code | [README](https://raw.githubusercontent.com/praat/praat/master/README.md) (checked); GitHub API license field null |
| Sonic Visualiser | GPL-2.0: the `COPYING` file is the GNU GPL Version 2 text, API reports GPL-2.0; "or later" wording not confirmed | [COPYING](https://raw.githubusercontent.com/sonic-visualiser/sonic-visualiser/master/COPYING), [API](https://api.github.com/repos/sonic-visualiser/sonic-visualiser) (checked) |
| ELAN | GPL (version 3 per secondary sources); the official MPI page says only "Sources available under GNU Public License" with no version, and that page is stale (v2.6.3). No official GitHub repo found | [MPI ELAN page](https://www.mpi.nl/tools/elan.html) (checked); GPL-3 claim is from search snippets (unverified) |
| Audino | LICENSE file is MIT, "Copyright (c) 2020 MIDAS, IIIT Delhi"; the README license section says CC BY-NC 4.0; GitHub API says NOASSERTION. The conflict is unresolved | [LICENSE](https://raw.githubusercontent.com/midas-research/audino/master/LICENSE), [repo page](https://github.com/midas-research/audino) (checked) |
| Subtitle Edit | MIT | [API](https://api.github.com/repos/SubtitleEdit/subtitleedit) (checked) |

### Inferences
- Safe-to-depend choices for a closed Electron app: wavesurfer.js (BSD-3) and Label Studio ideas/code (Apache-2.0, keep NOTICE). peaks.js (LGPL-3.0) can be linked dynamically but needs care when bundled with webpack/Vite (inference, not legal advice).
- Do not copy Audacity, Praat, ELAN or Sonic Visualiser code into a non-GPL app; file formats themselves can be read/written.

### Gaps
- Per-directory license of `web/libs/editor` not opened; ELAN license version not confirmed from a primary source; Audino conflict unresolved; Sonic Visualiser "or later" unconfirmed.

## 4. Common design elements and handling hour-long recordings

### Takeaway
Common to all good tools: waveform (often with spectrogram) stacked on a shared time axis, region/segment list with per-region text and labels, playback with speed control and short seek steps, and keyboard-first operation. For long files they precompute peaks (audiowaveform `.dat`/JSON), stream playback through a media element, and draw only the visible window.

### Cited Findings
- Waveform + spectrogram stack: Label Studio (layers stack, waveform above spectrogram), Labelbox (waveform and spectrogram per row), Sonic Visualiser (panes/layers), Aegisub (spectrum mode), Subtitle Edit (combined mode) — sources in sections 1 and 2.
- Region list + per-region text and speaker: LS (`TextArea perRegion`, `displayMode="region-list"`), Encord (transcription pane with Speaker + text), HumanSignal Enterprise UI (audio left, transcript right), Audino (transcription) — sections 1 and 2.
- Keyboard-first: Aegisub play-selection/around-boundary keys, oTranscribe function keys, Encord range-edit hotkeys, Subtitle Edit configurable shortcuts, Labelbox Space/arrows, HumanSignal "shortcuts for essentially every action".
- Speed: LS `defaultspeed` 0.5-2; oTranscribe F3/F4; Labelbox speed control; Express Scribe variable speed (snippet). Pitch preservation: HTML5 media elements keep pitch by default via `preservesPitch` (unverified, my knowledge; not checked in this session).
- Auto-rewind on pause: Express Scribe "Auto Backstep on Stop" in ms (snippet, unverified); Aegisub plays 500 ms before/after selection edges (checked).
- Pre-computed peaks: audiowaveform `.dat` format: little-endian header (version, flags with bit0 = 8-bit, sample rate, samples per pixel, length, channels in v2), then interleaved min/max int8 or int16 pairs per pixel per channel; per pixel 2 bytes (8-bit) or 4 bytes (16-bit) per channel; a documented offset inconsistency (data likely begins at byte 24 for v2) — [audiowaveform DataFormat.md](https://raw.githubusercontent.com/bbc/audiowaveform/master/doc/DataFormat.md) (checked).
- peaks.js: canvas (Konva) overview + zoomview, takes audiowaveform `.dat` or JSON (`dataUri`), or WebAudio decode "suits short files" because it downloads the whole file; media played through an `<audio>/<video>` element; points and segments API; deps `waveform-data.js` and Konva — [README](https://raw.githubusercontent.com/bbc/peaks.js/master/README.md) (checked).
- wavesurfer.js: Web Audio decoding "may fail from memory limits" for large clips; recommends pre-decoded peaks (audiowaveform) with streaming "only with pre-decoded peaks and duration"; Spectrogram plugin `rendering: 'windowed'` draws only visible range and evicts off-screen segments; plugins Regions, Timeline, Minimap, Envelope, Record, Hover — [wavesurfer docs](https://wavesurfer.xyz/docs/) (checked; page was inconsistent on v7 vs v8).
- Encord: hour-plus files need an audiowaveform JSON waveform file (section 2). Label Studio: `decoder="none"` or `wasm-stream` with 10 s chunk LRU cache (section 1).
- Tiled/windowed rendering: LS sticky-canvas + native scroll filler; wavesurfer windowed spectrogram; Sonic Visualiser per-pixel peak/mean summary (sections 1-2).

### Inferences
- Recommended pipeline for Electron: main process runs ffmpeg once to (a) transcode a proxy (e.g. 16 kHz mono or Opus/AAC) for playback, and (b) produce multi-resolution peaks (audiowaveform-style min/max at e.g. 256/1024/4096 samples per pixel) plus optional spectrogram tiles; renderer draws only visible window from peaks, switches to raw samples only at extreme zoom. This matches what peaks.js/audiowaveform, Encord and wavesurfer recommend (inference).
- A small team can reproduce LS's essentials with: wavesurfer.js (or a custom canvas), Regions plugin, per-region fields stored as `{id, start, end, channel, labels, text, choices}` in JSON, `<audio>` playback with `playbackRate`, and exports to LS JSON, Audacity TXT, TextGrid.

### Gaps
- Pitch-preserving speed mechanism in browsers/Electron and `preservesPitch` default: not verified here.
- No primary source on foot-pedal handling beyond Express Scribe snippets.
- No measured performance numbers (memory, load time) for hour-long files in any tool.
