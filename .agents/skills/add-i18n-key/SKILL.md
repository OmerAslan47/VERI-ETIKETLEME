---
name: add-i18n-key
description: Use when adding or changing any user-visible text in VERI-ETIKETLEME (7 languages, Arabic RTL).
---

# Add or change UI text

1. Add the key to `src/i18n/locales/tr.ts` first, then to `en`, `zh`, `ru`, `hi`, `de`, `ar`. Never leave a language empty. List translations you are unsure of under ASSUMPTIONS for the user to review.
2. Key names: `app.*`, `nav.*`, `lang.*`, `theme.*`, `placeholder.*`, `category.<category>`, `module.<id>.title`, `module.<id>.desc`, `module.<id>.slot.<slot>`. The `module.*` names belong to the registry (the test rejects any other `module.*` key), so a real screen uses `screen.<id>.<name>`.
3. Use it through `t('key')`; for module keys use `moduleKey(id, part)` from `src/i18n/index.ts`. Never inline text in a component.
4. Layout must survive text 2x longer than English: no fixed widths on text, logical CSS properties only (Arabic is RTL).
5. Verify: `npm run build` (a missing or extra key in any locale fails the build) and `npm test` (category and module keys must match the registry exactly).
