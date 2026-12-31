/** Everything a theme decides: the light on the composer, the accents and the picture on the home screen. Layout, words and neutrals are shared. */
export const THEMES = [
  { id: "ember", label: "Ember" },
  { id: "dusk", label: "Dusk" },
] as const;
export type ThemeId = (typeof THEMES)[number]["id"];
/** On screen until the person has chosen. */
export const DEFAULT_THEME: ThemeId = "ember";
export type Mode = "dark" | "light";
export const isThemeId = (value: unknown): value is ThemeId => THEMES.some(({ id }) => id === value);

/** OKLCH: lightness 0 to 1, chroma, hue in degrees. */
export type Tone = readonly [lightness: number, chroma: number, hue: number];

/** Reading text, quieter text, the quietest. Never pure white or black. */
type Neutral = "ink" | "soft" | "muted";
/** Each accent means one kind of thing, in the chat, the lists and the footer alike. */
export type Accent = /** a file or folder */ "path" | /** what you could type: a command, a name in code */ "typed" | /** added, passed */ "good" | /** removed, failed, used up */ "bad" | /** asks for care: running low, waiting, Auto */ "careful" | /** Plan mode */ "plan";
export type Ink = Neutral | Accent;
export type SyntaxToken = "Keyword" | "Function" | "String" | "Number" | "Type";

type Shared = {
  neutrals: Record<Neutral, Tone>;
  /** Text on the one filled button. */
  onPrimary: Tone;
  /** How far each layer stands off the terminal's own background, in lightness, and how light it is at the least. */
  rise: Record<"surface" | "sheet" | "button" | "diff", number>;
  floor: Record<"surface" | "sheet" | "button" | "diff", number>;
  diffChroma: number;
  /** Warmth of the layers on a terminal without a colour of its own. */
  trace: number;
  /** Every accent has this lightness and chroma, so none shouts. The leading one is a little richer. */
  strength: { lightness: number; chroma: number; lead: number };
};

export const SHARED: Record<Mode, Shared> = {
  dark: {
    neutrals: { ink: [0.91, 0.007, 75], soft: [0.81, 0.008, 75], muted: [0.65, 0.009, 75] },
    onPrimary: [0.21, 0.008, 75],
    rise: { surface: 0.066, sheet: 0.104, button: 0.17, diff: 0.1 },
    floor: { surface: 0.205, sheet: 0.245, button: 0.315, diff: 0.25 },
    diffChroma: 0.05,
    trace: 0,
    strength: { lightness: 0.79, chroma: 0.108, lead: 0.142 },
  },
  light: {
    neutrals: { ink: [0.24, 0.01, 75], soft: [0.4, 0.012, 75], muted: [0.54, 0.012, 75] },
    onPrimary: [0.995, 0, 75],
    rise: { surface: -0.028, sheet: -0.046, button: -0.092, diff: -0.05 },
    floor: { surface: 0, sheet: 0, button: 0, diff: 0 },
    diffChroma: 0.035,
    trace: 0.004,
    strength: { lightness: 0.52, chroma: 0.145, lead: 0.16 },
  },
};

type ThemeTokens = {
  /** The light on the composer's upper edge, left to right. It always ends in robin orange, where the bird stands. */
  line: Record<Mode, readonly [Tone, Tone, Tone, Tone, Tone]>;
  /** The accent that is a little richer than the others. */
  lead: Accent;
  hues: Record<Accent, number>;
  syntax: Record<SyntaxToken, number>;
};

export const TOKENS: Record<ThemeId, ThemeTokens> = {
  /** Robin orange to coral to dark, and one breath of blue. */
  ember: {
    line: {
      dark: [[0.44, 0.115, 24], [0.57, 0.165, 27], [0.68, 0.175, 32], [0.76, 0.155, 44], [0.84, 0.12, 60]],
      light: [[0.86, 0.08, 40], [0.78, 0.13, 32], [0.71, 0.17, 30], [0.73, 0.165, 44], [0.78, 0.145, 58]],
    },
    lead: "path",
    hues: { path: 50, typed: 250, good: 150, bad: 22, careful: 88, plan: 345 },
    syntax: { Keyword: 345, Function: 250, String: 88, Number: 50, Type: 68 },
  },
  /** Robin's egg, sky, orchid, rose, robin orange. */
  dusk: {
    line: {
      dark: [[0.8, 0.08, 212], [0.8, 0.115, 264], [0.8, 0.135, 302], [0.8, 0.13, 354], [0.8, 0.125, 52]],
      light: [[0.72, 0.09, 212], [0.7, 0.12, 264], [0.7, 0.145, 302], [0.72, 0.155, 354], [0.77, 0.14, 52]],
    },
    lead: "careful",
    hues: { path: 235, typed: 300, good: 155, bad: 8, careful: 62, plan: 265 },
    syntax: { Keyword: 300, Function: 265, String: 62, Number: 354, Type: 235 },
  },
};
