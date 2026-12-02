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
  brush: 'M18.5 3.5l2 2L11 15l-3 1 1-3 9.5-9.5zM8 16c-2 0-3.5 1.3-4 3 1.8.5 4.2.5 5.5-.8.8-.8 1-2-.2-2.2',
  eraser: 'M15.5 5.5l4 4-8.5 8.5H6.5l-3-3 12-9.5zM9.5 11.5l4 4M11 18h9',
  fill: 'M19 11l-8-8-8.5 8.5 8 8L19 11zM5 11h12M19 15s2 2.2 2 3.5a2 2 0 1 1-4 0c0-1.3 2-3.5 2-3.5z',
  maskPolygon: 'M12 3l8 6-3 11H7L4 9zM8 10l8 0M7 14l10 0',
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
  brushSize: 'M6 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4zM16 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10z',
  opacity: 'M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16zM12 4v16M12 8h5M12 12h7M12 16h5',
  brushCircle: 'M12 6a6 6 0 1 0 0 12a6 6 0 1 0 0-12z',
  brushSquare: 'M6 6h12v12H6z',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z',
  eyeOff: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6zM3 3l18 18',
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
