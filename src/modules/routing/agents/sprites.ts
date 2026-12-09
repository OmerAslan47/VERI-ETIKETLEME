// Pixel art of the five routing agents (16×16 grids). Designed for this app; every grid is original.
// Keys: '.' empty, B body, L body light, D body dark (both derived from the body color), the rest fixed colors.

export const AGENT_IDS = ['image-2d', 'audio', 'pointcloud-3d', 'video', 'text-multimodal'] as const;
export type AgentId = (typeof AGENT_IDS)[number];
export const MOODS = ['neutral', 'happy', 'excited', 'sad', 'angry', 'surprised', 'sleepy'] as const;
export type Mood = (typeof MOODS)[number];
export const SIZE = 16;

export const FIXED_COLORS: Record<string, string> = {'K': '#1b1f24', 'W': '#ffffff', 'G': '#4b5563', 'g': '#9ca3af', 'C': '#7dd3fc', 'R': '#ef4444', 'Y': '#facc15', 'P': '#f9a8d4', 'T': '#60a5fa', 'O': '#fb923c', 'S': '#e5e7eb'};

export const BODIES = {
  round: [
    '................',
    '................',
    '................',
    '.....BBBBBB.....',
    '...BBBBBBBBBB...',
    '..BLLBBBBBBBBB..',
    '..BLBBBBBBBBBB..',
    '.BBBBBBBBBBBBBB.',
    '.BBBBBBBBBBBBBB.',
    'BBBBBBBBBBBBBBBB',
    'BBBBBBBBBBBBBBBB',
    '.BBBBBBBBBBBBBB.',
    '..BBBBBBBBBBBBD.',
    '...DDDDDDDDDDD..',
    '................',
    '................',
  ],
  box: [
    '................',
    '................',
    '................',
    '..LLLLLLLLLLLL..',
    '..LLLLLLLLLLLD..',
    '..BBBBBBBBBBDD..',
    '..BBBBBBBBBBDD..',
    '..BBBBBBBBBBDD..',
    '..BBBBBBBBBBDD..',
    'BBBBBBBBBBBBDDBB',
    'BBBBBBBBBBBBDDBB',
    '..BBBBBBBBBBDD..',
    '..BBBBBBBBBBDD..',
    '..DDDDDDDDDDDD..',
    '................',
    '................',
  ],
} as const;

/** Leg rows 14–15: 0 standing, 1 stride (walk/run alternates 0 and 1), 2 tucked (in the air). */
export const LEGS: readonly (readonly [string, string])[] = [
  ['....DD....DD....', '....DD....DD....'],
  ['...DD......DD...', '..DD........DD..'],
  ['....DD....DD....', '................'],
];

/** Left-eye glyphs (3×3 at x 3–5, rows 7–9); the right eye is the mirror image at x 10–12. */
export const EYES: Record<string, readonly string[]> = {
  normal: ['.KW', '.KK', '...'],
  blink: ['...', '.KK', '...'],
  happy: ['.K.', 'K.K', '...'],
  sad: ['...', '.KK', '.KK'],
  angry: ['K..', '.KK', '.KK'],
  surprised: ['KKK', 'KWK', 'KKK'],
  sleepy: ['...', '...', 'KKK'],
};
/** Mouth glyphs (4×2 at x 6–9, rows 10–11). */
export const MOUTHS: Record<string, readonly string[]> = {
  none: ['....', '....'],
  smile: ['K..K', '.KK.'],
  frown: ['.KK.', 'K..K'],
  flat: ['....', 'KKKK'],
  open: ['.KK.', '.KK.'],
  grin: ['KKKK', '.KK.'],
};
/** Face per mood: [eyes, mouth]; 'blink' is used briefly in any calm mood. */
export const FACES: Record<Mood | 'blink', readonly [string, string]> = {
  neutral: ['normal', 'none'],
  happy: ['happy', 'smile'],
  excited: ['happy', 'grin'],
  sad: ['sad', 'frown'],
  angry: ['angry', 'flat'],
  surprised: ['surprised', 'open'],
  sleepy: ['sleepy', 'none'],
  blink: ['blink', 'none'],
};

/** Accessory drawn over the body, from the top-left corner; turning it off leaves the plain body. */
export const ACCESSORIES: Record<AgentId, readonly string[]> = {
  'image-2d': [
    '......GGGG......',
    '....GGGGGGRG....',
    '....GgCCGGGG....',
    '....GGCCGGGG....',
  ],
  'audio': [
    '................',
    '.....GGGGGG.....',
    '....G......G....',
    '...G........G...',
    '..G..........G..',
    '.GG..........GG.',
    '.GP..........PG.',
    '.GP..........PG.',
    '.GG..........GG.',
  ],
  'pointcloud-3d': [
    '.......RR.......',
    '.......RR.......',
    '.......GG.......',
  ],
  'video': [
    '...KKWWKKWWKK...',
    '...KWWKKWWKKW...',
    '...KKKKKKKKKK...',
  ],
  'text-multimodal': [
    '.....KKKKKK.....',
    '..KKKKKKKKKKKK..',
    '....KKKKKKKK.Y..',
    '.............Y..',
    '.............YY.',
  ],
};

/** Default look: body shape and color (the color can be changed by the user). */
export const LOOKS: Record<AgentId, { body: keyof typeof BODIES; color: string }> = {
  'image-2d': { body: 'round', color: '#34c178' },
  'audio': { body: 'round', color: '#9b6cf6' },
  'pointcloud-3d': { body: 'box', color: '#3d8bfd' },
  'video': { body: 'round', color: '#ff6b5b' },
  'text-multimodal': { body: 'round', color: '#f6b23c' },
};

/** Emote icons shown above an agent's head (keys use FIXED_COLORS). */
export const EMOTES = {
  heart: [
    '.RR.RR.',
    'RRRRRRR',
    'RRRRRRR',
    '.RRRRR.',
    '..RRR..',
    '...R...',
  ],
  anger: [
    '.R.R.',
    'RR.RR',
    '.....',
    'RR.RR',
    '.R.R.',
  ],
  bang: [
    'KK',
    'KK',
    'KK',
    'KK',
    '..',
    'KK',
  ],
  question: [
    '.KKK.',
    'K...K',
    '...K.',
    '..K..',
    '.....',
    '..K..',
  ],
  sparkle: [
    '..Y..',
    '..Y..',
    'YYWYY',
    '..Y..',
    '..Y..',
  ],
  zzz: [
    'KKKK...',
    '..K....',
    '.K..KKK',
    'KKKK.K.',
    '....KKK',
  ],
  note: [
    '..KK.',
    '..K.K',
    '..K..',
    'KKK..',
    'KKK..',
  ],
  bulb: [
    '.YYY.',
    'YYYYY',
    'YYWYY',
    '.YYY.',
    '.GGG.',
    '..G..',
  ],
  sweat: [
    '..T',
    '.TT',
    'TTT',
    'TTT',
    '.T.',
  ],
  dots: [
    '.KKKKKKK.',
    'KWWWWWWWK',
    'KWKWKWKWK',
    'KWWWWWWWK',
    '.KKKWKKK.',
    '....K....',
  ],
} as const;
export type Emote = keyof typeof EMOTES;
