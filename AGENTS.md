# Project rules: VERI-ETIKETLEME (data-labeling plugin shell)

For Claude Code and Antigravity (agy). Where these conflict with global rules, these win.

Stack: Electron + Vite + React + TypeScript desktop app (Windows). Python appears only later, in local worker scripts (ffmpeg, dedup). `CODE_MAP.md` holds the manifest schema, the category list and the i18n key names.

## Orientation
- Read `CODE_MAP.md` first. Open only the files it points to. Never scan the whole repo.
- A change that adds, moves or renames a file, module, registry entry or i18n key updates `CODE_MAP.md` in the same change.

## Work order and two-stage verification
- Every task runs: Goal (amaç) → Research (araştırma) → Method (yöntem) → Plan → Test.
- Stage 1: the agent that did the work proves it with a real command (build, test, run) and reports the output.
- Stage 2: the other agent checks it independently (Claude re-runs and reads agy's diff; agy audits Claude's changes). agy's `STATUS: DONE` means stage 1 passed; the task is done only after stage 2. A claim nobody could reproduce is reported as not verified.

## Current phase: shell only
- Build only the shell: layout, module registry, i18n, navigation. Do not implement labeling engines, data algorithms, marketplace logic or routing rules unless the brief names them.
- Do only the step in the brief. No extra features, speculative abstractions or unrequested dependencies.

## Honest stubs (overrides the global "no TODO stubs" rule, for module slots only)
- A module slot may be empty, and must say so: its screen shows a "not implemented yet" state; the code spot is marked `// TODO: İleride eklenecek` (`# TODO: İleride eklenecek` in Python).
- Never fake a result: no hardcoded `true`, success flags, sample data or scores shown as real. An unimplemented function throws `new Error('not implemented: <id>')`, or is not written yet.
- Shell code (registry, i18n, navigation, language switch) is real, working and verified. No stubs there.

## i18n: tr, en, zh, ru, hi, de, ar
- No user-visible string inside components. `src/i18n/locales/tr.ts` is the source; every other locale is typed against it, so a missing key fails the build.
- `ar` is RTL (`<html dir="rtl" lang="ar">`). Use CSS logical properties (`margin-inline-start`, `padding-inline`, `inset-inline-start`, `text-align: start`), never left/right.
- Text may run 2x longer than English: let it wrap, no fixed widths on text.

## Lean code
- Smallest working solution. Prefer a manifest entry over a new component. Modules use the shared placeholder screen until they get real code.

## Repo skills
- `.agents/skills/add-module/`: add, rename or remove a module slot.
- `.agents/skills/add-i18n-key/`: add or change user-visible text.
