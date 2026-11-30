# End-user problems in audio annotation / transcription tools (state as of 2026-11-30)

Method note: facts marked (checked) come from a page I opened and read in this session (GitHub pages and GitHub API lists via a fetch tool that summarizes pages, so wording is the tool's paraphrase of the page). (unverified) means only a search snippet or a list entry, not the full page. Counts are what I saw, not complete tallies: GitHub API list results were truncated (about 100k characters read), so real counts are likely higher. G2/Capterra yielded nothing usable. No issue was found for several requested topics (see Gaps).

## 1. Which problems recur most, with evidence (ranked)

### Takeaway
The most-repeated complaints are (1) playback drifting out of sync with the waveform on long files, (2) overlapping regions that are hard to create or select, (3) long/large audio performance and size limits, (4) missing spectrogram (fixed only in 2025), (5) keyboard shortcuts missing or breaking. Label Studio audio has been rewritten twice (wavesurfer, then AudioUltra), and sync bugs came back each time. Ranking is my judgement from the number of independent reports, recency and severity; the data is thin (a few dozen issues).

### Cited Findings

**P1. Playback / waveform / region desync, especially long files (about 7 issues seen: #699, #3010, #3924, #825, #9658, #10061, plus Subtitle Edit forum)**
- #3924 (opened 2023-03-29): in LS 1.7.2 audio drifted from waveform and regions on 20-30 min stereo files. Reporters re-hit it in 1.12.0 (2024-05-09) and 1.18 (2025-05-15; drift noticeable within about 3 s on 30+ min, "unusable"). Closed as completed 2025-11-27 with no fix version stated. Workaround: `decoder="webaudio"` plus `player="webaudio"` — [issue #3924](https://github.com/HumanSignal/label-studio/issues/3924) (checked)
- #3010 (2022-09-27): playback starts later each time the cursor is moved back; maintainer attributed it to wavesurfer reporting wrong timings/duration for some files; closed 2023-01-25 pointing to 1.7.0's new audio engine — [issue #3010](https://github.com/HumanSignal/label-studio/issues/3010) (checked)
- #699 (2021-03-22): 25 min / 25 MB file, waveform and audio mismatch after zoom; re-encoding at lower bit rate worked around it; fix via PR #806, closed 2021-04-15 — [issue #699](https://github.com/HumanSignal/label-studio/issues/699) (checked)
- #9658 (2026-03-27, open, LS 1.23.0, Firefox and Safari): playback stops about 500 ms before the end of the file; a second user saw it too, only for one of two annotators — [issue #9658](https://github.com/HumanSignal/label-studio/issues/9658) (checked)
- #10061 (2026-11-22, open): audio lags the cursor about 250-500 ms in Safari/macOS and about 100 ms in Chrome, so short segments play silence — [issue #10061](https://github.com/HumanSignal/label-studio/issues/10061) (checked)
- Subtitle Edit users report waveform/audio lag of 1-1.5 s that grows with length (forum, date not captured) — [VideoHelp thread](https://forum.videohelp.com/threads/416396-waveform-problem-in-Subtitle-Edit) (unverified, search snippet only)

**P2. Overlapping regions: cannot create a region inside/over another, selection ambiguity (2 seen: #325, #10061)**
- #325 (2020-06-18): clicking inside an existing region moves it instead of starting a new one; ideas were regions movable only when selected, a lock button, and hide ("eye") button; closed 2024-12-09 with no described change — [issue #325](https://github.com/HumanSignal/label-studio/issues/325) (checked)
- #10061 (2026-11-22): same symptom still reported for two-speaker overlapping dialogue; proposes one timeline row per label under the waveform, like a video editor — [issue #10061](https://github.com/HumanSignal/label-studio/issues/10061) (checked)

**P3. Long/large audio: size limits, high client load, errors (3 seen: #9103, #8576, #5343)**
- #9103 (2025-12-30, open): about 3 h WAV files over 2 GB give a 206 error; UI import limited to 200 MB, maintainers advise cloud storage; reporter saw very high client load when opening such files — [issue #9103](https://github.com/HumanSignal/label-studio/issues/9103) (checked)
- #8576 "Web UI shows error on 206 response" (2025-10-02, open, 7 comments) and #5343 "Error loading uploaded audio file" (2024-01-23, open) — [API listing](https://api.github.com/search/issues?q=repo:HumanSignal/label-studio+audio+multichannel+OR+stereo+is:issue&per_page=20) (checked as list entries only, bodies unverified)
- Generic cause: wavesurfer docs say decoding 60 min stereo can exceed 500 MB RAM; canvases cap at 8,000 px; very wide zoom can crash the tab — [wavesurfer performance docs](https://wavesurfer.xyz/docs/performance/) (checked)
- Praat's manual has a separate LongSound object for recordings too big to load into memory — [Praat manual](https://www.fon.hum.uva.nl/praat/manual/LongSound.html) (unverified, snippet)
- ELAN: crash threads with 840 MB / 20 min MP4 on 6.3; forum advice was to link a separate .wav and hide spectrogram/signal viewers; multiple Full HD videos cause freezes — [MPI forum](https://archive.mpi.nl/forums/t/v6-3-frequent-crashing-on-windows/3490) and [TLA thread](https://tla.mpi.nl/topic/bug-elan-freezes-crashes/) (unverified, snippets)

**P4. No spectrogram / poor spectrogram (1 long thread with 39 comments)**
- #384, opened 2020-08-03, requested for low-SNR audio; a 2021 prototype took 12-14 s per zoom level on a 3 min file; a user said in 2025 the gap pushed their team to other tools; shipped in v1.20 (PR #7400, closed 2025-07-07), so about 5 years from request to fix — [issue #384](https://github.com/HumanSignal/label-studio/issues/384) (checked)
- #7235 "Audio Labeling Spectrogram Function" (2025-03-17, closed) — [listing](https://api.github.com/search/issues?q=repo:HumanSignal/label-studio+audio+waveform+is:issue&per_page=40&sort=comments&order=desc) (checked as list entry only)
- #7267 amplitude (Y-axis) scale request, open since 2025-03-21 (3 comments) — same listing (checked as list entry only)

**P5. Keyboard / shortcuts broken or missing (2 seen: #9697, #10061)**
- #9697 (2026-04-16, open): shortcuts stop working after a few audio tasks (LS 1.23.0); 2026-06-15 another user (Dvorak, macOS) saw the same; maintainers said "under review" — [issue #9697](https://github.com/HumanSignal/label-studio/issues/9697) (checked)
- #10061 also lists missing spacebar play/pause and play-from-cursor behaviour — [issue #10061](https://github.com/HumanSignal/label-studio/issues/10061) (checked)

**P6. Zoom and scrolling (2 seen: #3543, #10061)**
- #3543 (2023-01-11): user could not find zoom on 10+ min speaker segmentation; answer was ctrl/cmd + wheel (a discoverability problem, no code fix) — [issue #3543](https://github.com/HumanSignal/label-studio/issues/3543) (checked)
- #10061: zoom resets and re-centres on cursor — [issue #10061](https://github.com/HumanSignal/label-studio/issues/10061) (checked)

**P7. Multi-channel audio (1 request, open since 2023-08-01)**
- #4587: channels display separately but can only be played together; user wants to solo a channel; noted Audacity already offers it; assigned, no fix; also a 2023 report that 1.7.0 lost the stereo waveform (#3010 thread) — [issue #4587](https://github.com/HumanSignal/label-studio/issues/4587) (checked)

**P8. Region limit / save errors that lose work (1 seen: #6061)**
- #6061 (2024-07-04, LS 1.12.1): the fifth labelled region with a transcript throws a Django body-read error before submit; confirmed bug 2024-08-01, still open — [issue #6061](https://github.com/HumanSignal/label-studio/issues/6061) (checked)

**P9. Export format gaps (RTTM, TextGrid, per-track export)**
- Audino #129 (2024-05-22, open, enhancement label 2024-07-22): asked for RTTM; maintainer said not supported, maybe roadmap — [audino #129](https://github.com/midas-research/audino/issues/129) (checked)
- Audacity: label export is plain text start/end/label, cannot export a single label track (workaround: delete other tracks, export, undo), "Export Multiple" uses only the first label track; no RTTM/TextGrid — [Audacity manual](https://manual.audacityteam.org/man/importing_and_exporting_labels.html) and [forum thread](https://forum.audacityteam.org/t/multiple-label-tracks-export/137608) (unverified, snippets)

**P10. Loading/format support (minor)**
- #6513 OPUS upload request (2024-10-14, open); #4736 audio tag fails with data URLs (2023-09-04, open) — [API listing](https://api.github.com/search/issues?q=repo:HumanSignal/label-studio+audio+multichannel+OR+stereo+is:issue&per_page=20) (checked as list entries only)

**P11. Collaborative / slow manual segmentation (research, not tool bug)**
- Praat TextGrids are called tedious to build; a 2021 tool (POnSS) reached comparable reliability to Praat segmentation with 23% less annotator time — [Praat search result summary incl. Rodd et al. 2021](https://pure.mpg.de/pubman/item/item_3240668_6/component/file_3318713/Rodd_etal_2021_A%20tool%20for%20efficient%20and%20accurate%20segmentation%20of%20speech%20data.pdf) (unverified, snippet)
- Transcription cost: LDC Quick Transcription about 5 h per audio hour for English, optionally starting from automatic segmentation — [LDC doc](https://Catalog.ldc.upenn.edu/docs/LDC2013T08/TranscriptionMethods.pdf) (unverified, snippet); LREC 2024 reports 9x (read speech) to 47x (hard multilogue) real time — [LREC 2024](https://aclanthology.org/2024.lrec-main.582.pdf) (unverified, snippet)

Only 11 problems have any evidence; I did not pad to 15.

### Inferences
- Sync drift recurs after every audio-engine change (wavesurfer, 1.7.0 engine, AudioUltra webaudio/html5), so a desktop app should avoid relying on browser decoders for timing and use a single clock (decoded PCM or ffmpeg-produced WAV).
- Because Label Studio users could not zoom or overlap regions without discovering hidden gestures, visible zoom controls and a lanes-per-label view are cheap wins.
- Most reports are from Label Studio only because I could search its tracker effectively; the ranking is biased toward it.

### Gaps
- No evidence found for: snapping to zero crossings or silence, bulk speaker rename/merge, auto-rewind, autosave/lost-work (other than #6061), emotion/paralinguistics tooling complaints, Labelbox/Encord/SuperAnnotate audio complaints, community.labelstud.io threads (search returned nothing), Reddit (closed). G2 pages have only 1-2 Label Studio reviews and no audio comments.
- Subtitle Edit GitHub tracker, Praat mailing list and ELAN full threads were not opened.

## 2. Did the vendor fix it?

### Takeaway
Slow and partial. Spectrogram took about 5 years; sync drift fixed repeatedly and still reported in 2026; overlap, multichannel solo, shortcuts and large-file handling are open.

### Cited Findings
- Spectrogram: shipped in Label Studio v1.20 (closed 2025-07-07) — [issue #384](https://github.com/HumanSignal/label-studio/issues/384) (checked)
- New audio engine in 1.7.0 (by 2023-01-25) fixed delayed seeking but dropped stereo display at first — [issue #3010](https://github.com/HumanSignal/label-studio/issues/3010) (checked)
- Wavesurfer is described as deprecated; AudioUltra (`AudioNext` tag, `WaveformRenderer`) is the current renderer unless flag FF_DEV_2715 is off — [issue #7809](https://github.com/HumanSignal/label-studio/issues/7809) (checked)
- Still open: #9658 (2026-03), #9697 (2026-04), #10061 (2026-11-22), #9103 (2025-12), #4587 (2023-08), #6061 (2024-07) — links above (checked)
- A 2026-09-10 item "Let the audio waveform live in its own panel" (#9934) was closed same day, 0 comments — [API listing](https://api.github.com/search/issues?q=repo:HumanSignal/label-studio+audio+(spectrogram+OR+%22long+audio%22+OR+speed+OR+memory+OR+AudioUltra)+is:issue&per_page=40&sort=created&order=desc) (checked as list entry only; meaning unverified)

### Inferences
- A competing desktop tool that ships solid sync, lanes and spectrogram addresses the unfixed core of the Label Studio audio complaints.

### Gaps
- Fix versions for #3924 and #325 are not stated in the threads.

## 3. Proven fixes we can adopt (Electron, ffmpeg in main, React canvas)

### Takeaway
Pre-computed peaks, streaming playback with a single clock, and pre-segmentation are well supported. Others (auto-rewind, speaker merge) are common practice but I could not verify them with sources.

### Cited Findings
- Pre-computed peaks plus streaming media element so the waveform draws instantly; 1,000-2,000 points per channel is enough for overview — [wavesurfer performance docs](https://wavesurfer.xyz/docs/performance/) (checked)
- Waveform-playlist reports about 30 s browser decode for a 1 h file versus about 50 ms with precomputed peaks (search summary) — [Loading Audio guide](https://naomiaro.github.io/waveform-playlist/docs/guides/loading-audio) (unverified)
- Keep few visible regions; for thousands use a custom canvas overlay; cap canvas width at 8,000 px — [wavesurfer performance docs](https://wavesurfer.xyz/docs/performance/) (checked)
- ELAN guidance: link a separate .wav for better waveform accuracy and performance — [ELAN manual](https://www.mpi.nl/corpus/html/elan/ch01.html) (unverified, snippet)
- oTranscribe: Esc toggles play/pause, Ctrl+J inserts timestamp, clickable timestamps, manual save; the page does not describe auto-rewind — [oTranscribe](https://otranscribe.com/) (checked)
- Automatic segmentation before manual work: LDC Quick Transcription (about 5 h per audio hour) — [LDC doc](https://Catalog.ldc.upenn.edu/docs/LDC2013T08/TranscriptionMethods.pdf) (unverified); Fearless Steps speech activity for 100 h in under 45 min — [Interspeech 2019](https://www.isca-archive.org/interspeech_2019/fallgren19_interspeech.html) (unverified)

### Inferences
- Concrete design for our app: ffmpeg in main makes a mono/per-channel peaks file and a 16 kHz or original-rate WAV once per file; the page streams it and reads peaks in tiles; all regions use one sample-based clock.
- Fixes tied to evidence: lanes per label (P2), solo/mute channel (P7), visible zoom buttons plus spectrogram toggle (P4, P6), spacebar play/pause and rebindable keys (P5), ffmpeg silence-detect pre-segmentation (P11).

### Gaps
- No verified source for auto-rewind on pause, speaker merge in diarization tools, snapping to zero crossings, or autosave interval practice; these are common practice from my memory and are not presented as fact.
- No annotation-time study isolating the speedup of silence-based pre-segmentation was found.
