---
name: add-module
description: Use when adding, renaming or removing a plugin/module slot (labeling, data prep, quality, versioning, routing agent, profile/marketplace) in VERI-ETIKETLEME, or when giving a module its real screen.
---

# Add a module slot

1. Read the module table in `CODE_MAP.md`. Pick a kebab-case `id` and its category.
2. Create `src/modules/<id>/index.ts` exporting a `ModuleManifest` (`src/modules/types.ts`). The folder name must equal the id. No screen file: the shell shows the shared placeholder screen.
3. Add one import and one entry to `MODULES` in `src/modules/registry.ts`.
4. A new labeling module also adds its id to the `routing` slots, in the same order as in `MODULES`.
5. Add `module.<id>.title`, `module.<id>.desc` and `module.<id>.slot.<slot>` for every slot to all 7 locales (skill `add-i18n-key`).
6. Add a row to the module table in `CODE_MAP.md`.
7. Verify: `npm test` and `npm run build` pass (the tests enforce steps 2-5).

# Give a module its real screen

1. Write `src/modules/<id>/Screen.tsx`; its default export takes `ScreenProps` (`{ t, lang }`) from `src/screens.ts`. All text goes through `t` with new `screen.<id>.<name>` keys in all 7 locales.
2. Register it with one line in `SCREENS` in `src/screens.ts`: `'<id>': lazy(() => import('./modules/<id>/Screen.tsx')),`. Never import the screen from the manifest: Node tests and `tsconfig.node.json` read manifests and cannot compile `.tsx`.
3. Keep showing the slots that are still empty: render `ModuleHeader` and `PlannedSlots` (with `ready` = the slots the screen implements) from `src/Placeholder.tsx`, as `src/modules/data-prep/Screen.tsx` does.
4. Work that needs files or processes goes to the main process through the bridge (see "Main process and bridge" in `AGENTS.md`).
5. Move the slots it fulfils from the manifest's TODO comment to a "Hazır" line, update `CODE_MAP.md`, verify with `npm test` and `npm run build`.
