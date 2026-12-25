/**
 * lay's own icons: drawn on a 16 px grid with one line weight, in the colour of the text around them.
 * Each is one path; `o` is a circle in it.
 */
const o = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const box = (x: number, y: number, w: number, h: number) => `M${x} ${y}h${w}v${h}h${-w}z`;

const PATHS = {
  // the icon bar
  system: `${box(1.5, 2.5, 5, 4)}${box(9.5, 2.5, 5, 4)}${box(5.5, 10, 5, 4)}M6.5 4.5h3M12 6.5v1.75H8V10`,
  code: 'M5.5 4L1.5 8l4 4M10.5 4l4 4-4 4M9 2.5l-2 11',
  problems: `${o(8, 8, 6.25)}M8 4.75v4M8 11v.25`,
  security: 'M8 1.5l5.5 2v4c0 3.5-2.25 5.75-5.5 7-3.25-1.25-5.5-3.5-5.5-7v-4zM5.5 8l1.75 1.75L10.75 6.25',
  changes: `${o(4.5, 3.5, 1.75)}${o(4.5, 12.5, 1.75)}${o(11.5, 6, 1.75)}M4.5 5.25v5.5M11.5 7.75c0 2-2.5 2-7 2.5`,
  packs: 'M8 1.5l5.75 3v7L8 14.5l-5.75-3v-7zM2.25 4.5L8 7.5l5.75-3M8 7.5v7M5 3l5.75 3',
  ai: 'M7 2.5l1.35 3.65L12 7.5 8.35 8.85 7 12.5 5.65 8.85 2 7.5l3.65-1.35zM12.5 10.5v4M10.5 12.5h4',
  settings: `M2 4.5h6M12 4.5h2M2 11.5h2M8 11.5h6${o(10, 4.5, 2)}${o(6, 11.5, 2)}`,
  // kinds of part
  function: 'M10.75 2.75C8.5 2 7.75 3 7.5 5l-1 6c-.25 2-1 2.75-3 2.25M4.5 6.75h5.25',
  endpoint: `M1.5 8h6M5.25 5.5L7.75 8l-2.5 2.5M10 3h4.5v10H10`,
  scheduler: `${o(8, 8, 6.25)}M8 4.25V8l2.75 1.75`,
  queue: 'M2 4h12M2 8h12M2 12h7M11.5 10.25L13.5 12l-2 1.75',
  service: `${box(2, 2.5, 12, 4.5)}${box(2, 9, 12, 4.5)}M4.5 4.75h.25M4.5 11.25h.25M7.5 4.75h4M7.5 11.25h4`,
  datastore: 'M2.75 4c0-1.25 2.25-2 5.25-2s5.25.75 5.25 2-2.25 2-5.25 2-5.25-.75-5.25-2zM2.75 4v8c0 1.25 2.25 2 5.25 2s5.25-.75 5.25-2V4M2.75 8c0 1.25 2.25 2 5.25 2s5.25-.75 5.25-2',
  object: `${box(2, 2.5, 12, 11)}M2 6h12M6 6v7.5`,
  external: 'M5 12.5c-2 0-3.5-1.25-3.5-3S2.75 6.75 4.25 6.5C4.5 4.5 6 3 8 3s3.5 1.25 3.9 3c1.5.25 2.6 1.4 2.6 3.1 0 2-1.4 3.4-3.25 3.4z',
  app: `${box(2, 2, 5, 5)}${box(9, 2, 5, 5)}${box(2, 9, 5, 5)}${box(9, 9, 5, 5)}`,
  config: 'M5.5 2.5c-1.5 0-2 .5-2 2v1.75c0 1-.5 1.75-1.5 1.75 1 0 1.5.75 1.5 1.75v1.75c0 1.5.5 2 2 2M10.5 2.5c1.5 0 2 .5 2 2v1.75c0 1 .5 1.75 1.5 1.75-1 0-1.5.75-1.5 1.75v1.75c0 1.5-.5 2-2 2',
  library: `${box(2, 2.5, 3, 11)}${box(6.5, 2.5, 3, 11)}M11 3.25l2.5-.6 1.25 10.35-2.5.5z`,
  screen: `${box(4, 1.5, 8, 13)}M7 12.25h2`,
  layout: `${box(2, 2.5, 12, 11)}M2 5.75h12M6 5.75v7.75`,
  component: 'M8 1.75l2.5 2.5L8 6.75l-2.5-2.5zM8 9.25l2.5 2.5L8 14.25l-2.5-2.5zM4.25 5.5l2.5 2.5-2.5 2.5L1.75 8zM11.75 5.5l2.5 2.5-2.5 2.5L9.25 8z',
  group: 'M2 5V2.5h2.5M11.5 2.5H14V5M14 11v2.5h-2.5M4.5 13.5H2V11M5.5 5.5h5v5h-5z',
  // code
  folder: 'M1.75 13V3.25h4.5L7.75 5h6.5v8z',
  file: 'M3.5 1.75h6l3 3v9.5h-9zM9.5 1.75v3h3',
  class: `${box(2, 3, 5, 4)}M7 5h3.5v6H9M10.5 5H12${o(12.75, 5, 1.25)}${box(4, 9.25, 5, 4)}`,
  type: 'M2.5 3h7M6 3v9M10 8.25h4M12 8.25V13',
  value: `${box(2, 4.5, 12, 7)}M5 8h6`,
  // things to do
  back: 'M13.5 8H3M7 3.75L2.75 8 7 12.25',
  forward: 'M2.5 8H13M9 3.75L13.25 8 9 12.25',
  search: `${o(6.75, 6.75, 4.5)}M10 10l4 4`,
  side: `${box(1.75, 2.5, 12.5, 11)}M6 2.5v11`,
  sideOn: `${box(1.75, 2.5, 12.5, 11)}M6 2.5v11M2.75 3v10M3.75 3v10M4.75 3v10`,
  panel: `${box(1.75, 2.5, 12.5, 11)}M1.75 9.5h12.5`,
  panelOn: `${box(1.75, 2.5, 12.5, 11)}M1.75 9.5h12.5M2.25 10.5h11.5M2.25 11.5h11.5M2.25 12.5h11.5`,
  second: `${box(1.75, 2.5, 12.5, 11)}M10 2.5v11`,
  secondOn: `${box(1.75, 2.5, 12.5, 11)}M10 2.5v11M11.25 3v10M12.25 3v10M13.25 3v10`,
  winMin: 'M3 8.25h10',
  winMax: box(3.5, 3.5, 9, 9),
  winRestore: `${box(3, 5.5, 7.5, 7.5)}M5.5 5.5V3H13v7.5h-2.5`,
  filter: 'M2 4h12M4.5 8h7M6.5 12h3',
  expand: 'M3.5 6.5L8 2l4.5 4.5M3.5 9.5L8 14l4.5-4.5',
  collapse: 'M3.5 2.5L8 7l4.5-4.5M3.5 13.5L8 9l4.5 4.5',
  up: 'M3.5 10L8 5.5l4.5 4.5',
  arrowUp: 'M8 13V3M3.75 7.25L8 3l4.25 4.25',
  arrowDown: 'M8 3v10M3.75 8.75L8 13l4.25-4.25',
  check: 'M3 8.5l3.25 3.25L13 4.5',
  gear: `${o(8, 8, 2)}M7.1 3.49L7.3 1.64L8.7 1.64L8.9 3.49L10.56 4.18L12 3.01L12.99 4L11.82 5.44L12.51 7.1L14.36 7.3L14.36 8.7L12.51 8.9L11.82 10.56L12.99 12L12 12.99L10.56 11.82L8.9 12.51L8.7 14.36L7.3 14.36L7.1 12.51L5.44 11.82L4 12.99L3.01 12L4.18 10.56L3.49 8.9L1.64 8.7L1.64 7.3L3.49 7.1L4.18 5.44L3.01 4L4 3.01L5.44 4.18z`,
  close: 'M4 4l8 8M12 4l-8 8',
  more: `${o(3.5, 8, 0.5)}${o(8, 8, 0.5)}${o(12.5, 8, 0.5)}`,
  open: 'M6.5 3H2.75v10.25H13V9.5M9 2.5h4.5V7M13.25 2.75L7.5 8.5',
  copy: `${box(5.5, 5.5, 8, 8)}M10.5 5.5v-3h-8v8h3`,
  reload: 'M13.25 8a5.25 5.25 0 1 1-1.6-3.75M13.5 2v3h-3',
  fit: 'M2 5.5V2.5h3M11 2.5h3v3M14 10.5v3h-3M5 13.5H2v-3',
  plus: 'M8 3v10M3 8h10',
  minus: 'M3 8h10',
  down: 'M3.5 6L8 10.5 12.5 6',
  right: 'M6 3.5L10.5 8 6 12.5',
  menu: 'M2 4h12M2 8h12M2 12h12',
  // how something is
  error: `${o(8, 8, 6.25)}M5.75 5.75l4.5 4.5M10.25 5.75l-4.5 4.5`,
  warn: 'M8 2l6.5 11.5h-13zM8 6.25V10M8 11.75v.1',
  note: `${o(8, 8, 6.25)}M8 7.25v4M8 4.75V5`,
  keyboard: `${box(1.5, 3.5, 13, 9)}M4 6.25h.25M6.5 6.25h.25M9.25 6.25h.25M11.75 6.25h.25M4 8.25h.25M6.5 8.25h.25M9.25 8.25h.25M11.75 8.25h.25M5 10.5h6`,
  ok: `${o(8, 8, 6.25)}M5 8.25l2 2 4-4.25`,
} as const;

export type IconName = keyof typeof PATHS;

export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export const iconPath = (name: IconName): string => PATHS[name];

/** Never says anything by itself: a button with only an icon has an aria-label of its own. */
export function Icon({ name, size = 16 }: { name: IconName; size?: 16 | 20 }) {
  return (
    <svg class="icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The arrow in front of what can be unfolded. */
export const Turn = ({ open }: { open: boolean }) => (
  <span class="caret" aria-hidden="true">
    <Icon name={open ? 'down' : 'right'} />
  </span>
);
