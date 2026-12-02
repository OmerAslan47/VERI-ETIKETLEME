// Line icons of the 2D editor's tool strip (24 × 24, drawn in the text color). `flip` icons point along the
// reading direction and are mirrored in right-to-left languages (styles.css).
const PATHS = {
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  save: 'M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 3v5h7V3M7 21v-7h10v7',
  polygon: 'M12 3l8 6-3 11H7L4 9z',
  rectangle: 'M4 6h16v12H4z',
  rotation: 'M9 4l11.5 6.6-4.6 8L4.4 12z',
  point: 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6zM12 3v6M12 15v6M3 12h6M15 12h6',
  select: 'M6 3l12 9-5.5 1L10 19z',
  editLabel: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  duplicate: 'M9 9h11v11H9zM15 9V4H4v11h5',
  delete: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  zoomIn: 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13zM20 20l-4.8-4.8M10.5 7.5v6M7.5 10.5h6',
  zoomOut: 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13zM20 20l-4.8-4.8M7.5 10.5h6',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  fitWidth: 'M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4',
  original: 'M6 8l2-2v12M16 8l2-2v12M12 10v.01M12 14v.01',
  texts: 'M3 4h8l10 10-7 7L4 11zM7.5 7.5v.01',
} as const;

export type IconName = keyof typeof PATHS;
const FLIP: readonly IconName[] = ['prev', 'next', 'undo', 'redo'];

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className={FLIP.includes(name) ? 'icon flip' : 'icon'} viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
