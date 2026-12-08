/**
 * Colour themes modelled on popular VS Code schemes. Each theme gives a background, a foreground,
 * an accent and six section hues; everything else (cards, borders, muted text, the 3D model colour)
 * is derived so all themes stay consistent.
 */
export type Theme = {
  id: string;
  label: string;
  dark: boolean;
  bg: string;
  fg: string;
  accent: string;
  /** Section icon hues: dimensions, wall heights, dividers, lid, rim & printer, walls & corners. */
  tones: [string, string, string, string, string, string];
  error?: string;
  warn?: string;
};

export const THEMES: Theme[] = [
  { id: 'tokyo-night', label: 'Tokyo Night', dark: true, bg: '#1a1b26', fg: '#c0caf5', accent: '#7aa2f7', tones: ['#7aa2f7', '#7dcfff', '#bb9af7', '#ff9e64', '#9ece6a', '#e0af68'], error: '#f7768e', warn: '#e0af68' },
  { id: 'dark-plus', label: 'Dark+ (VS Code default)', dark: true, bg: '#1e1e1e', fg: '#d4d4d4', accent: '#3794ff', tones: ['#569cd6', '#4ec9b0', '#c586c0', '#ce9178', '#b5cea8', '#dcdcaa'], error: '#f48771', warn: '#cca700' },
  { id: 'light-plus', label: 'Light+ (VS Code default)', dark: false, bg: '#ffffff', fg: '#3b3b3b', accent: '#005fb8', tones: ['#005fb8', '#267f99', '#af00db', '#a31515', '#098658', '#795e26'], error: '#e51400', warn: '#bf8803' },
  { id: 'one-dark-pro', label: 'One Dark Pro', dark: true, bg: '#282c34', fg: '#abb2bf', accent: '#61afef', tones: ['#61afef', '#56b6c2', '#c678dd', '#d19a66', '#98c379', '#e5c07b'], error: '#e06c75', warn: '#e5c07b' },
  { id: 'dracula', label: 'Dracula', dark: true, bg: '#282a36', fg: '#f8f8f2', accent: '#bd93f9', tones: ['#bd93f9', '#8be9fd', '#ff79c6', '#ffb86c', '#50fa7b', '#f1fa8c'], error: '#ff5555', warn: '#ffb86c' },
  { id: 'monokai', label: 'Monokai', dark: true, bg: '#272822', fg: '#f8f8f2', accent: '#a6e22e', tones: ['#66d9ef', '#a6e22e', '#ae81ff', '#fd971f', '#e6db74', '#f92672'], error: '#f92672', warn: '#fd971f' },
  { id: 'night-owl', label: 'Night Owl', dark: true, bg: '#011627', fg: '#d6deeb', accent: '#82aaff', tones: ['#82aaff', '#7fdbca', '#c792ea', '#f78c6c', '#addb67', '#ecc48d'], error: '#ef5350', warn: '#ecc48d' },
  { id: 'nord', label: 'Nord', dark: true, bg: '#2e3440', fg: '#d8dee9', accent: '#88c0d0', tones: ['#81a1c1', '#88c0d0', '#b48ead', '#d08770', '#a3be8c', '#ebcb8b'], error: '#bf616a', warn: '#ebcb8b' },
  { id: 'gruvbox-dark', label: 'Gruvbox Dark', dark: true, bg: '#282828', fg: '#ebdbb2', accent: '#fabd2f', tones: ['#83a598', '#8ec07c', '#d3869b', '#fe8019', '#b8bb26', '#fabd2f'], error: '#fb4934', warn: '#fabd2f' },
  { id: 'solarized-dark', label: 'Solarized Dark', dark: true, bg: '#002b36', fg: '#93a1a1', accent: '#268bd2', tones: ['#268bd2', '#2aa198', '#6c71c4', '#cb4b16', '#859900', '#b58900'], error: '#dc322f', warn: '#b58900' },
  { id: 'solarized-light', label: 'Solarized Light', dark: false, bg: '#fdf6e3', fg: '#586e75', accent: '#268bd2', tones: ['#268bd2', '#2aa198', '#6c71c4', '#cb4b16', '#859900', '#b58900'], error: '#dc322f', warn: '#b58900' },
  { id: 'github-dark', label: 'GitHub Dark', dark: true, bg: '#0d1117', fg: '#c9d1d9', accent: '#58a6ff', tones: ['#58a6ff', '#39c5cf', '#bc8cff', '#ffa657', '#7ee787', '#e3b341'], error: '#ff7b72', warn: '#e3b341' },
  { id: 'github-light', label: 'GitHub Light', dark: false, bg: '#ffffff', fg: '#24292f', accent: '#0969da', tones: ['#0969da', '#1b7c83', '#8250df', '#bc4c00', '#1a7f37', '#9a6700'], error: '#cf222e', warn: '#9a6700' },
  { id: 'catppuccin-mocha', label: 'Catppuccin Mocha', dark: true, bg: '#1e1e2e', fg: '#cdd6f4', accent: '#cba6f7', tones: ['#89b4fa', '#89dceb', '#cba6f7', '#fab387', '#a6e3a1', '#f9e2af'], error: '#f38ba8', warn: '#f9e2af' },
  { id: 'palenight', label: 'Material Palenight', dark: true, bg: '#292d3e', fg: '#a6accd', accent: '#82aaff', tones: ['#82aaff', '#89ddff', '#c792ea', '#f78c6c', '#c3e88d', '#ffcb6b'], error: '#ff5370', warn: '#ffcb6b' },
  { id: 'ayu-mirage', label: 'Ayu Mirage', dark: true, bg: '#1f2430', fg: '#cccac2', accent: '#ffcc66', tones: ['#73d0ff', '#95e6cb', '#dfbfff', '#ffad66', '#d5ff80', '#ffd173'], error: '#f28779', warn: '#ffd173' },
  { id: 'synthwave-84', label: "SynthWave '84", dark: true, bg: '#262335', fg: '#e0dff0', accent: '#ff7edb', tones: ['#ff7edb', '#36f9f6', '#b893ce', '#f97e72', '#72f1b8', '#fede5d'], error: '#fe4450', warn: '#fede5d' },
  { id: 'cobalt2', label: 'Cobalt2', dark: true, bg: '#193549', fg: '#e1efff', accent: '#ffc600', tones: ['#0088ff', '#80ffbb', '#9a5feb', '#ff9d00', '#3ad900', '#ffc600'], error: '#ff628c', warn: '#ff9d00' },
  { id: 'shades-of-purple', label: 'Shades of Purple', dark: true, bg: '#2d2b55', fg: '#e6e1ff', accent: '#fad000', tones: ['#9effff', '#a599e9', '#ff628c', '#ff9d00', '#3ad900', '#fad000'], error: '#ec3a37', warn: '#ff9d00' },
  { id: 'rose-pine', label: 'Rosé Pine', dark: true, bg: '#191724', fg: '#e0def4', accent: '#c4a7e7', tones: ['#c4a7e7', '#9ccfd8', '#eb6f92', '#f6c177', '#3e8fb0', '#ebbcba'], error: '#eb6f92', warn: '#f6c177' },
];

export const DEFAULT_THEME_ID = 'tokyo-night';
const STORAGE_KEY = 'boxsmith:theme';

export function findTheme(id: string | null | undefined): Theme {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

const rgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};
const hex = (c: number[]) => '#' + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
/** Blend `a` toward `b` by t (0 = a, 1 = b). */
const mix = (a: string, b: string, t: number) => {
  const x = rgb(a), y = rgb(b);
  return hex(x.map((v, i) => v + (y[i] - v) * t));
};
const luminance = (c: string) => {
  const [r, g, b] = rgb(c).map((v) => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export type ResolvedTheme = {
  vars: Record<string, string>;
  scheme: 'dark' | 'light';
  /** Viewport colours. */
  mat: string;
  model: string;
  lid: string;
  edge: string;
  gridCell: string;
  gridSection: string;
  error: string;
  shadow: number;
};

export function resolveTheme(t: Theme): ResolvedTheme {
  const { bg, fg, accent } = t;
  const k = t.dark ? '#000000' : '#ffffff';
  const model = t.dark ? mix(fg, bg, 0.12) : mix(bg, fg, 0.3);
  const error = t.error ?? (t.dark ? '#f7768e' : '#cf222e');
  const vars: Record<string, string> = {
    '--mat': bg,
    '--ink': t.dark ? mix(bg, k, 0.25) : mix(bg, '#000000', 0.035),
    '--panel': bg,
    '--raised': t.dark ? mix(bg, fg, 0.06) : mix(bg, '#000000', 0.04),
    '--sunk': t.dark ? mix(bg, k, 0.38) : mix(bg, '#000000', 0.06),
    '--line': mix(bg, fg, t.dark ? 0.13 : 0.14),
    '--line-strong': mix(bg, fg, t.dark ? 0.26 : 0.3),
    '--text': fg,
    '--muted': mix(bg, fg, t.dark ? 0.55 : 0.62),
    '--accent': accent,
    '--accent-ink': luminance(accent) > 0.45 ? '#11131c' : '#ffffff',
    '--warn': t.warn ?? '#e0af68',
    '--error': error,
  };
  t.tones.forEach((c, i) => (vars[`--tone-${i}`] = c));
  return {
    vars,
    scheme: t.dark ? 'dark' : 'light',
    mat: bg,
    model,
    lid: mix(model, '#ffffff', t.dark ? 0.22 : 0.3),
    edge: mix(model, '#000000', 0.5),
    gridCell: mix(bg, fg, t.dark ? 0.09 : 0.1),
    gridSection: mix(bg, fg, t.dark ? 0.2 : 0.22),
    error,
    shadow: t.dark ? 0.4 : 0.18,
  };
}

export function applyTheme(id: string) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const r = resolveTheme(findTheme(id));
  const root = document.documentElement;
  for (const [k, v] of Object.entries(r.vars)) root.style.setProperty(k, v);
  root.style.colorScheme = r.scheme;
}

export function storedThemeId(): string {
  try {
    return findTheme(localStorage.getItem(STORAGE_KEY)).id;
  } catch {
    return DEFAULT_THEME_ID;
  }
}

export function storeThemeId(id: string) {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    /* private mode: the theme still applies for this session */
  }
}
