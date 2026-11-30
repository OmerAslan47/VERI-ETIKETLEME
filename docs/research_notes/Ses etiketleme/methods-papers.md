# Audio annotation: models, labels, metrics and formats (state as of 30 Nov 2026)

Convention: "(checked)" = I opened the page and the fact came from its content (read through the fetch tool, which summarizes pages, so exact wording was not seen). "(unverified)" = seen only in a search-result snippet, or constructed by me from a checked spec. No fact below comes from memory. Example lines marked "illustrative" were written by me to match the checked spec; they are not copied from a real file.

## 1. ASR pre-annotation (Whisper, faster-whisper, WhisperX, Parakeet, Canary)

### Takeaway
Whisper large-v3-turbo (MIT) and NVIDIA Parakeet-tdt-0.6b-v3 / Canary-1b-v2 (CC-BY-4.0) are the permissively licensed pre-annotation engines; faster-whisper (MIT) is the runtime, WhisperX (BSD-2-Clause) adds wav2vec2 forced alignment for word times. Whisper's own timestamps are coarse, so word-level review needs alignment; no source I opened documents per-word confidence output for WhisperX.

### Cited Findings
- Whisper large-v3-turbo: MIT license, about 809M parameters, decoder pruned from 32 to 4 layers, "minor quality degradation" for speed (no speedup number on the card), 99 languages tagged, word timestamps via `return_timestamps="word"` in the Transformers pipeline (checked) — [HF openai/whisper-large-v3-turbo](https://huggingface.co/openai/whisper-large-v3-turbo)
- Turbo model card is inconsistent about translation (example transcription uses task "translate"); do not rely on turbo for translation (checked) — same source
- faster-whisper: MIT; claims up to 4x faster than openai/whisper at equal accuracy with less memory; `word_timestamps=True` gives per-word start/end; built-in Silero VAD via `vad_filter=True` (default removes silences over 2 s, tunable with `vad_parameters`); `BatchedInferencePipeline` with `batch_size`; examples use large-v3 and turbo; distil-large-v3 supported (checked) — [GitHub SYSTRAN/faster-whisper](https://github.com/SYSTRAN/faster-whisper)
- WhisperX: BSD-2-Clause; aligns the transcript with language-specific phoneme wav2vec2 models using dynamic programming; says Whisper's own timestamps are per utterance and can be off by several seconds; about 70x realtime with large-v2 batched; words containing characters missing from the aligner dictionary (e.g. "2014.", "£13.60") get no timing; overlapping speech handled poorly; no confidence score documented on the README; diarization uses pyannote community-1 and needs a Hugging Face read token plus accepting the agreement (checked) — [GitHub m-bain/whisperX](https://github.com/m-bain/whisperX)
- NVIDIA Parakeet-tdt-0.6b-v3: CC-BY-4.0, "ready for commercial/non-commercial use", 0.6B parameters, 25 European languages with automatic language detection, released 14 Aug 2025 on Hugging Face, word/segment (and character) timestamps, automatic punctuation and capitalization, Open ASR Leaderboard average WER 6.34% on the card (LibriSpeech test-clean 1.93, AMI 11.31, Earnings-22 11.42), up to 24 min audio with full attention on an A100 80GB or up to 3 h with local attention (checked) — [HF nvidia/parakeet-tdt-0.6b-v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
- NVIDIA Canary-1b-v2: CC-BY-4.0, about 978M parameters (32 encoder, 8 decoder layers), 25 European languages, ASR plus speech translation (English to 24 languages and 24 to English), released 14 Aug 2025; word and segment timestamps for transcription only (translation: segment only); needed NeMo main branch until NeMo 2.5; Fleurs WER 8.40%, Open ASR Leaderboard mean 7.15% (checked) — [HF nvidia/canary-1b-v2](https://huggingface.co/nvidia/canary-1b-v2)
- Label Studio's export page lists an ASR_MANIFEST export for projects using the `Audio` + `TextArea` tags, producing NeMo-style records with `audio_filepath`, `text`, `offset`, `duration` (checked) — [Label Studio export guide](https://labelstud.io/guide/export#JSON)

### Inferences
- A desktop tool can ship faster-whisper (MIT, turbo weights MIT) as the default pre-annotator without license friction, with an optional wav2vec2 alignment pass for word times. Parakeet/Canary weights are CC-BY-4.0 (attribution needed) and run through NeMo, a heavier dependency.
- Since Whisper segment times may be off by seconds (per WhisperX README), review UIs should treat Whisper-only times as draft and prefer aligned words.
- Languages beyond 25 European ones (e.g. Turkish is not in the Parakeet/Canary list) mean Whisper is the only option among these for Turkish, Arabic, Hindi, Chinese. This follows from the checked language list, not from a Whisper per-language WER source.

### Gaps
- Release date of Whisper large-v3 and large-v3-turbo: not on the card; not found.
- Per-word confidence for review: WhisperX README documents none; faster-whisper page does not mention word probability (it exists in code in my memory only, not verified). Needs a check of the faster-whisper `Word` object or Parakeet/NeMo output fields.
- Whisper large-v3 own WER and hallucination behaviour on silence: not researched.
- Latest faster-whisper and WhisperX release numbers/dates: pages did not show them.

## 2. Speaker diarization and identity

### Takeaway
pyannote community-1 (pyannote.audio 4.x, CC-BY-4.0, gated: must accept conditions and use an HF token, but can run offline once cloned) is the main open pipeline and adds an `exclusive_speaker_diarization` output designed to align with transcripts. NeMo Streaming Sortformer v2 (CC-BY-4.0) handles at most 4 speakers. DER/JER are scored with dscore or pyannote.metrics (collar, UEM, overlap options).

### Cited Findings
- pyannote/speaker-diarization-community-1: CC-BY-4.0; gated (accept conditions, share info, HF token); needs pyannote.audio 4.x; mono 16 kHz input (others resampled/downmixed); new vs 3.1: better speaker assignment and counting, exclusive diarization, easier offline use; outputs `speaker_diarization` and `exclusive_speaker_diarization` (backported from commercial precision-2); `num_speakers`, `min_speakers`, `max_speakers` options; offline by cloning with git-lfs (checked) — [HF community-1](https://huggingface.co/pyannote/speaker-diarization-community-1)
- Benchmark DER % (no collar, overlap not skipped), 3.1 vs community-1 vs precision-2: AliMeeting 24.5/20.3/15.2, AVA-AVD 49.7/44.6/37.1, CALLHOME part 2 28.5/26.7/16.6, RAMC 22.2/20.8/10.5, VoxConverse v0.3 11.2/11.2/8.5, REPERE 7.9/8.9/7.4; the card was updated Sept 2025 (checked) — same source
- Python usage returns turns iterated as `(turn, speaker)`; speaker labels are anonymous strings (e.g. SPEAKER_00) — pattern from the card's code example (checked) — same source
- NVIDIA diar_streaming_sortformer_4spk-v2: CC-BY-4.0; streaming; max 4 speakers (degrades with 5+; a newer Nemotron-3-Diarization supports 8); output is a T x S matrix of activity probabilities per 0.08 s frame, or segments (begin, end, speaker index); mono 16 kHz; DER with post-processing at 30.4 s latency: DIHARD III 18.85, CALLHOME 9.54 (checked) — [HF Sortformer v2](https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2)
- dscore (BSD-2-Clause): RTTM = space-delimited, one turn per line, ten fields (type, file ID, channel ID, onset, duration, four always `<NA>`), type always `SPEAKER`, channel always `1`; UEM line = file ID, channel ID, onset, offset of the scoring region, passed with `-u`; DER = missed speech + false alarm + speaker error via NIST md-eval.pl; default collar 0 ms (`--collar 0.100` for 100 ms); overlap regions included by default, `--ignore_overlaps` excludes; JER = 1 minus mean Jaccard index over Hungarian-mapped speakers, never above 100%; `validate_rttm.py` checks files (checked) — [GitHub nryant/dscore](https://github.com/nryant/dscore)
- pyannote.metrics (MIT): `DiarizationErrorRate(collar=0.0, skip_overlap=False)`; UEM passed as optional `uem` Timeline argument to methods like `compute_components`; JER takes the same `collar`/`skip_overlap`, Hungarian mapping, per-speaker (FA + MISS)/TOTAL averaged so every speaker counts equally; DER = (false alarm + miss + confusion) / total reference speech (checked) — [pyannote-metrics reference](https://pyannote.github.io/pyannote-metrics/reference.html), [GitHub](https://github.com/pyannote/pyannote-metrics)
- RTTM illustrative line (field layout checked above, values mine): `SPEAKER meeting01 1 12.340 3.200 <NA> <NA> SPK_A <NA> <NA>` (identity name sits in the eighth field per the NIST layout; that position is from the NIST spec I did not open: unverified)
- UEM illustrative line: `meeting01 1 0.000 600.000` (layout checked via dscore)

### Inferences
- Representation: a diarization annotation is a list of (start, end, speaker label) per file, with overlapping turns allowed in RTTM, and one-speaker-per-instant allowed only in the "exclusive" variant. An import/export layer should keep both views or mark which one it holds.
- Anonymous labels (SPEAKER_00) are cluster IDs, not identities; "identity" must be a separate user-assigned mapping (name table) stored per project. I found no source on speaker-identification pre-annotation.
- For scoring a corrected result against pre-annotation, use collar 0 and 0.25 s (both common) and keep overlap included; the 0.25 s value is my suggestion, not in a source I opened.

### Gaps
- NIST RTTM spec page itself was not opened; the name of each of the ten fields and the speaker-name field position come from memory/unverified.
- Diarization-correction timing studies: none found. 
- Pyannote 3.x vs 4.0 exact release dates and code license (pyannote.audio repo LICENSE) not opened; the repo page was not fetched.
- DIHARD/NIST scoring conventions (collar 0.25 s for NIST RT) not verified.
- Speaker identification (enrollment/embedding matching) models: not researched.

## 3. Sound event detection (SED)

### Takeaway
DCASE task 4 (through 2024) defines SED with weak, strong and soft labels in tab-separated files and scores segment-based F1 (sed_eval) plus PSDS and pAUC (sed_scores_eval). DCASE 2025 and 2026 no longer have a plain SED task, so the 2024 task 4 is the latest SED setup I could verify. BEATs, PANNs and AST are allowed pretrained front ends there.

### Cited Findings
- DCASE 2024 task 4 (DESED + MAESTRO Real): DESED = 10 s clips, 10 classes, weak set 1,578 clips, unlabeled 14,412, synthetic strong 10,000; MAESTRO Real = about 3 min recordings with soft labels from crowdsourced opinions; classes People talking -> Speech and Cutlery & dishes -> dishes were merged (checked) — [DCASE 2024 task 4](https://dcase.community/challenge2024/task-sound-event-detection-with-heterogeneous-training-dataset-and-potentially-missing-labels)
- Label files, tab-separated: weak `filename<TAB>label1,label2`; strong `filename<TAB>onset<TAB>offset<TAB>event_label` (seconds); soft = strong plus a final float; thresholding at 0.5 gives hard labels (checked) — same source
- Metrics there: segment-based F1 on 1 s segments via sed_eval (micro F1, error rate, macro F1, macro F1 with per-class optimal thresholds); pAUC (FPR limit 0.1) via sed_scores_eval; PSDS-scenario1 with DTC 0.7, GTC 0.7, alpha_ST 1, alpha_CT 0, e_max 100; collar-based F1 contrastive (200 ms onset collar, 200 ms or 20% offset collar); ranking = pAUC_M (MAESTRO) + PSDS (DESED) with energy consumption also a factor (checked) — same source
- Baseline: Mean-Teacher plus BEATs frame embeddings fused with CRNN; dev PSDS1 0.50, mean pAUC 0.637; allowed external models include BEATs, PANNs, AST, PaSST, BYOL-A, COLA, OpenL3, VGGish, YAMNet (checked) — same source
- sed_eval: provides segment-based and event-based metrics (`SegmentBasedMetrics`, `EventBasedMetrics`), precision/recall/F-score, error rate, `load_event_list` for csv-formatted text files (checked); the parameters t_collar and percentage_of_length were not shown on the page I opened — [sed_eval docs](https://tut-arg.github.io/sed_eval/), [io page](https://tut-arg.github.io/sed_eval/io.html)
- sed_scores_eval (MIT, fgnt): evaluates from frame/segment scores for all thresholds jointly; intersection-based and collar-based criteria, segment-based and clip-based (tagging); PSD-ROC and PSDS, post-processing independent piPSDS; input per file TSV with columns onset, offset, then one column per class (non-overlapping, gapless windows); ground truth file columns filename, onset, offset, event_label; optional audio durations file filename, duration (checked) — [GitHub fgnt/sed_scores_eval](https://github.com/fgnt/sed_scores_eval)
- DCASE 2025 challenge tasks: ASC (task 1), anomalous sound detection, stereo SELD, spatial semantic segmentation of sound scenes, audio question answering, language-based audio retrieval; no pure SED task (checked) — [DCASE 2025](https://dcase.community/challenge2025/)
- DCASE 2026 (1 Apr to 15 Jun 2026, results 30 Jun): seven tasks including Spatial Semantic Segmentation of Sound Scenes and Semantic Acoustic Imaging for SELD; 421 submissions reported (checked) — [DCASE 2026 challenge](https://dcase.community/challenge2026/), [tasks list](https://dcase.community/articles/challenge-tasks-for-dcase2026)
- Strong-label illustrative line (layout checked): `clip_0001.wav	1.250	3.870	Speech`; weak: `clip_0001.wav	Speech,Dishes`

### Inferences
- A tool should store events as (file, onset, offset, label) rows (strong) and derive weak labels by grouping; soft labels need an extra float column. These three map directly to the checked TSV layouts.
- Pre-annotation by an audio tagger (PANNs, BEATs-based, AST) gives clip- or frame-level scores, then thresholds and median filtering give strong rows; sed_scores_eval's score-TSV format is the natural way to keep scores for review ranking.
- CLAP zero-shot tagging, AudioSet-class AST/PANNs details: none of these were opened.

### Gaps
- PANNs, AST, BEATs, CLAP papers/repos, licenses and checkpoints: not opened this session (only named as allowed in the DCASE page).
- sed_eval metric parameter definitions (t_collar default, percentage_of_length) not seen; Mesaros et al. 2016 paper not opened.
- psds_eval repo returned 404 at the URL I guessed; Ronchini/Bilen PSDS definition not directly read (only via the DCASE page and sed_scores_eval README).
- DCASE 2025 and 2026 SED-specific tasks beyond SELD/S5: none found; a "2025 task 4 SED with soft labels" URL I tried returned 404 and appears not to exist.

## 4. Acoustic scene classification (ASC)

### Takeaway
DCASE 2025 task 1 is the last ASC task I could verify: 10 scene classes, one label per clip, macro-averaged accuracy. DCASE 2026 task 1 changes to Heterogeneous Audio Classification with a two-level taxonomy.

### Cited Findings
- DCASE 2025 task 1 "Low-Complexity ASC with Device Information": subset of TAU Urban Acoustic Scenes 2022 Mobile (25% split, about 18 h dev training), 10 classes: airport, bus, metro, metro_station, park, public_square, shopping_mall, street_pedestrian, street_traffic, tram; one scene label per recording; 1 s analysis segments; ranking by class-wise macro-averaged accuracy, log loss also reported; devices A, B, C, S1 to S3 plus "unknown" (checked) — [DCASE 2025 task 1](https://dcase.community/challenge2025/task-low-complexity-acoustic-scene-classification-with-device-information)
- System output file: tab-separated with header; per row the filename, the predicted scene label, and one probability per class; metadata YAML per system (checked) — same source
- DCASE 2026 task 1 "Heterogeneous Audio Classification": Broad Sound Taxonomy, 5 top-level and 23 second-level categories, datasets BSD10k-v1.2 and BSD35k-CS (Freesound), hierarchy-aware metric penalizing misses at both levels more than second-level misses only (checked) — [DCASE 2026](https://dcase.community/challenge2026/)
- Illustrative scene output (layout checked, values mine): header `filename	scene_label	airport	bus	...`, row `audio/a001.wav	tram	0.01	0.07	...`

### Inferences
- Scene labels are single-choice per clip (or per fixed segment); an annotation UI is a radio choice with optional device field. A two-level taxonomy (2026) means a label should be a path (top/second).

### Gaps
- The development-set metadata format (meta.csv with filename, scene_label, city, device columns) was not verified; only the system-output format was.
- 2026 results/scores not read.

## 5. Speech emotion and paralinguistics

### Takeaway
emotion2vec+ (code MIT per README badge; weight license unclear) gives 9-class categorical output with scores via FunASR. Human labels are often both categorical and dimensional (valence/arousal/dominance, 7-point in MSP-Podcast) and agreement is low, so reviewer disagreement should be stored, not collapsed.

### Cited Findings
- emotion2vec: README shows an MIT badge, so code appears MIT; weights license not stated in README; HF card for emotion2vec_plus_large gives no license text, only "model-license" metadata tag, so weight terms are unresolved (checked) — [GitHub ddlBoJack/emotion2vec](https://github.com/ddlBoJack/emotion2vec), [HF emotion2vec_plus_large](https://huggingface.co/emotion2vec/emotion2vec_plus_large)
- 9 classes: angry, disgusted, fearful, happy, neutral, other, sad, surprised, unknown; versions: emotion2vec base (features), Jan 2024 fine-tuned 9-class, emotion2vec+ seed (201 h), base (~90M, 4,788 h), large (~300M, 42,526 h pseudo-labeled), released May 2024 and recommended over the Jan 2024 model; FunASR `AutoModel(model="iic/emotion2vec_plus_large")` returns `labels` and `scores`; granularity "utterance" or "frame"; features 768-d (checked) — GitHub README above
- MSP-Podcast: at least five raters per speaking turn; primary emotion category plus secondary set, and valence, arousal, dominance on a seven-point scale; "No Agreement" label for turns without consensus (unverified; search snippet of [arXiv 2509.09791](https://arxiv.org/html/2509.09791v1))
- Agreement figures quoted in a secondary paper: MSP-Podcast categorical Fleiss' kappa 0.23; Krippendorff's alpha arousal 0.27, valence 0.33, dominance 0.21; IEMOCAP arousal 0.68; MSP-Conversation Cronbach's alpha 0.50/0.54/0.41 (unverified; search snippet, source paper not identified; check [arXiv 2509.09791](https://arxiv.org/html/2509.09791v1))

### Inferences
- A label schema needs: categorical (set from project config, with "other"/"unknown"), optional dimensional values, per-annotator entries, and an agreement field computed per item (Fleiss' kappa for categories, Krippendorff's alpha for scales).
- Pre-annotation by emotion2vec+ is usable as a suggestion only; its large model was trained on pseudo-labels, which suggests caution but I have no source measuring its accuracy.

### Gaps
- emotion2vec weight license: not resolved; check the ModelScope and HF Files tab LICENSE.
- IEMOCAP label set and annotation protocol: not researched (no source opened).
- Other paralinguistics (age, gender, laughter, disfluency) models and labels: not researched.
- Verified MSP-Podcast agreement numbers from the primary paper: not read.

## 6. Human-in-the-loop timing and agreement

### Takeaway
Evidence I found says correcting ASR output helps only when WER is low; at average or high WER it takes about as long as typing from scratch. I found no verified study for diarization correction or temporal-segment agreement.

### Cited Findings
- Gorisch and Schmidt, LREC-COLING 2024: transcribing from scratch and correcting automatic transcripts took equally long, about 7x real time on average, on interview, colloquial, dialectal and historic recordings; more complex data needs more correction time; ASR system and WER not on the abstract page (checked) — [ACL Anthology 2024.lrec-main.582](https://aclanthology.org/2024.lrec-main.582)
- Crossover with accuracy: a CMU caption-editing study found workers switched to typing from scratch at roughly 45% WER (unverified; search snippet of [asr_threshold_w4a.pdf](https://www.cs.cmu.edu/~fmetze/interACT/Publications_files/publications/asr_threshold_w4a.pdf)); a TRITON 2021 paper cites a crowdsourcing result that post-editing is preferable below about 30% WER (unverified; [PDF](https://preview.aclanthology.org/moar-dois/2021.triton-1.23.pdf)); Althingi (Icelandic parliament) reports post-editing was faster and more accurate than from scratch (unverified; [arXiv 1807.11893](https://arxiv.org/pdf/1807.11893))
- Agreement on diarization segments is scored by DER/JER (see section 2); sed_eval segment/event-based F1 is the reference approach for event segments (section 3) (checked).

### Inferences
- Do not assume pre-annotation always saves time; show per-file ASR confidence or estimated difficulty and let annotators skip to from-scratch mode. Log time per file to measure it in-product.
- Inter-annotator agreement for segments can reuse the same metrics: DER/JER between two annotators for speakers, segment-based F1 for events.

### Gaps
- Diarization correction time studies: none found.
- Inter-annotator agreement measures for temporal boundaries (e.g. boundary tolerance, alpha-U) : not researched.
- The three unverified WER-threshold claims need the original papers opened.

## 7. File formats (spec, reader, example)

### Takeaway
All eight requested formats have an openly documented layout; I confirmed RTTM/UEM, DCASE SED TSV, NeMo manifest, Audacity labels, TextGrid long, WebVTT voice tags. Not confirmed from a primary page: EAF minimal structure, SRT, Label Studio audio JSON values, DCASE scene dev CSV.

### Cited Findings
- RTTM and UEM: see section 2 (dscore README, checked). Reader: `score.py` and `validate_rttm.py` in [nryant/dscore](https://github.com/nryant/dscore); pyannote.metrics also loads RTTM (README did not say how; unverified).
- DCASE SED TSV: see section 3 (checked). Reader: sed_eval `load_event_list`, sed_scores_eval `read_ground_truth_events`.
- DCASE scene system output: see section 4 (checked).
- NeMo ASR manifest JSONL: required `audio_filepath`, `text`, `duration`, one JSON object per line; docs page did not document `offset` for ASR manifests (checked). Example from docs: `{"audio_filepath": "/path/to/audio.wav", "text": "the transcription of the utterance", "duration": 23.147}` — [NeMo ASR datasets](https://docs.nvidia.com/nemo-framework/user-guide/latest/nemotoolkit/asr/datasets.html). Label Studio's ASR_MANIFEST export writes `offset` too (checked, Label Studio export guide above), so `offset` is accepted in practice by that exporter; NeMo reader semantics for `offset` not verified from the NeMo page.
- Audacity labels TXT: UTF-8 (or ASCII) tab-delimited, start seconds, end seconds, label; point labels have equal start and end; optional extended lines starting with `\` carry frequency range (checked) — [Audacity manual](https://manual.audacityteam.org/man/importing_and_exporting_labels.html). Example (from the manual): `3.400000	6.100000	region label from 3.4 to 6.1 seconds`
- Praat TextGrid long format: header `File type = "ooTextFile"`, `Object class = "TextGrid"`, then `xmin`, `xmax`, `tiers? <exists>`, `size`, `item []:` with `item [1]:` blocks; IntervalTier has `class`, `name`, `xmin`, `xmax`, `intervals: size = N`, each interval has `xmin`, `xmax`, `text`; intervals must abut with positive duration; a double quote inside text is doubled (checked) — [Praat manual TextGrid file formats](https://www.fon.hum.uva.nl/praat/manual/TextGrid_file_formats.html). Example interval: `intervals [1]:` / `xmin = 0` / `xmax = 0.6` / `text = "hello"`.
- WebVTT: file starts with `WEBVTT` (optional BOM), blank line(s), cues with optional identifier, timings `hh:mm:ss.ttt --> hh:mm:ss.ttt` (hours optional, exactly three fractional digits), optional settings, payload not containing `-->`; voice span `<v Name>text</v>`, closing tag optional when it covers the whole cue; spec is a W3C Candidate Recommendation Draft dated 20 May 2026 (checked) — [W3C WebVTT](https://www.w3.org/TR/webvtt1/). Example line (illustrative): `00:00:01.200 --> 00:00:03.500` then `<v Speaker 1>Hello there.`
- ELAN EAF: XML with root `ANNOTATION_DOCUMENT`, a `TIME_ORDER` of `TIME_SLOT` elements, tiers of `ALIGNABLE_ANNOTATION` (linked to time slots) or reference annotations; annotations on one tier cannot overlap in time; schema EAF 3.0 (Jan 2017), XSD at mpi.nl/tools/elan/EAFv3.0.xsd (unverified; search snippet) — [EAF 3.0 spec PDF](https://www.mpi.nl/tools/elan/EAF_Annotation_Format_3.0_and_ELAN.pdf)
- Label Studio JSON export: each task has `annotations`; each has a `result` array whose items carry `from_name`, `to_name`, `type`, `id`, `value`; `value` is tag-specific (checked) — [Label Studio export](https://labelstud.io/guide/export#JSON). Audio config example uses `<Audio name="audio" value="$url">` with `<Labels>` (checked, [audio_regions template](https://labelstud.io/templates/audio_regions)).

### Inferences
- The one-row-per-segment tabular formats (RTTM, SED TSV, Audacity, NeMo) are flat; tiered formats (TextGrid, EAF) need a tier per speaker or per label type, and TextGrid forces contiguous intervals (gaps filled with empty text), while EAF forbids overlap within a tier, so overlapping speakers need one tier per speaker in both.
- WebVTT/SRT hold text per cue, not word times; use them as caption exports, not as the master store.

### Gaps
- SRT: no source opened; the layout (index, `hh:mm:ss,mmm --> ...`, text) and the speaker convention are unverified, and no standard SRT speaker tag exists in a source I read.
- EAF minimal real example and the exact attributes of `TIME_SLOT` (`TIME_SLOT_ID`, `TIME_VALUE`) and `ALIGNABLE_ANNOTATION` (`ANNOTATION_ID`, `TIME_SLOT_REF1/2`): not read from the spec.
- Label Studio audio region/transcription JSON `value` fields (`start`, `end`, `channel`, `labels`, `text`): not found on the pages opened.
- NIST RTTM spec page, DCASE scene dev metadata CSV, Praat short-text format: not opened.
