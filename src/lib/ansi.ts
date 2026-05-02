// ─── ANSI escape codes ────────────────────────────────────────────────────────

export const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  white: "\x1b[37m",
  bgBlue: "\x1b[44m",
  bgGray: "\x1b[100m",
  clearLine: "\x1b[2K",
  cursorUp: (n: number) => `\x1b[${n}A`,
  clearToEnd: "\x1b[J",
  hideCursor: "\x1b[?25l",
  showCursor: "\x1b[?25h",
} as const;

// ─── Semantic colour maps ─────────────────────────────────────────────────────

export const TYPE_COLOR: Record<string, string> = {
  user: C.cyan,
  organisation: C.magenta,
  events: C.yellow,
  event: C.yellow,
  instagram_post: C.green,
};

export const TYPE_ICON: Record<string, string> = {
  user: "👤",
  organisation: "🏢",
  events: "🎟 ",
  event: "🎟 ",
  instagram_post: "📸",
};

// ─── Rendering helpers ────────────────────────────────────────────────────────

/** Coloured + padded type label. */
export function typeTag(t: string): string {
  const col = TYPE_COLOR[t] ?? C.white;
  const label =
    t === "instagram_post"
      ? "instagram"
      : t === "events" || t === "event"
        ? "event"
        : t;
  return `${col}${C.bold}${label.padEnd(12)}${C.reset}`;
}

/** Filled block bar for a normalised score in [0, 1]. */
export function scoreBar(norm: number, width = 20): string {
  const filled = Math.round(Math.max(0, Math.min(1, norm)) * width);
  return (
    C.green + "█".repeat(filled) + C.dim + "░".repeat(width - filled) + C.reset
  );
}

/** Filled block bar for a latency value relative to a max. */
export function latencyBar(ms: number, maxMs: number, width = 16): string {
  const ratio = maxMs > 0 ? ms / maxMs : 0;
  const filled = Math.round(Math.max(0, Math.min(1, ratio)) * width);
  const col = latencyColor(ms);
  return (
    col + "█".repeat(filled) + C.dim + "░".repeat(width - filled) + C.reset
  );
}

/** ANSI colour for a latency value. */
export function latencyColor(ms: number): string {
  return ms < 400 ? C.green : ms < 1000 ? C.yellow : C.red;
}
