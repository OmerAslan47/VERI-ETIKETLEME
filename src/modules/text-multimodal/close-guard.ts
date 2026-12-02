// Shared beforeunload coordinator for text-multimodal editors (NER + TimeSeries).
// Ensures pending edits in BOTH editors are saved before closing the window, without racing close() calls.
// If any save fails (state.save === 'error'), its hasDirty() returns false on the second close attempt so the user can still quit.

export interface CloseGuard {
  hasDirty: () => boolean;
  saveNow: () => Promise<boolean>;
}

const guards = new Set<CloseGuard>();
let attached = false;

export function registerCloseGuard(guard: CloseGuard) {
  guards.add(guard);
  if (!attached && typeof addEventListener === 'function') {
    attached = true;
    addEventListener('beforeunload', (e) => {
      const dirty = [...guards].filter((g) => g.hasDirty());
      if (dirty.length === 0) return;
      e.preventDefault();
      e.returnValue = false;
      void Promise.all(dirty.map((g) => g.saveNow())).then((results) => {
        if (results.every(Boolean)) close();
      });
    });
  }
}
