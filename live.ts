/**
 * live.ts — interactive TUI search
 *
 * Tab    → toggle config screen
 * ↑/↓    → navigate config options (config mode)
 * ←/→    → cycle option values    (config mode)
 * s      → save config and return to search
 * Esc    → discard config changes and return to search
 * Ctrl+C → exit
 */

import * as path from "path";
import {
  loadConfig,
  saveConfig,
  DEFAULT_CONFIG,
  type Config,
} from "./src/lib/config.ts";
import { Logger } from "./src/lib/logger.ts";
import {
  C,
  TYPE_COLOR,
  TYPE_ICON,
  typeTag,
  latencyBar,
} from "./src/lib/ansi.ts";
import { SearchEngine } from "./src/engine.ts";
import { Bm25Provider } from "./src/providers/keyword/bm25.ts";
import { FastEmbedBm25Provider } from "./src/providers/keyword/fastembed.ts";
import { OpenAIVectorProvider } from "./src/providers/vector/openai.ts";
import { PgVectorProvider } from "./src/providers/vector/pgvector.ts";
import { OpenAIEmbedding } from "./src/embeddings/openai.ts";
import { RRFReranker } from "./src/rerankers/rrf.ts";
import { LinearCombinationReranker } from "./src/rerankers/linear.ts";
import type { RankedResult, SearchResponse } from "./src/types.ts";

// ─── Config ───────────────────────────────────────────────────────────────────

const CONFIG_PATH = path.resolve(import.meta.dir, "search-config.json");
let cfg = loadConfig(CONFIG_PATH);

const env = process.env;

// ─── Engine factory (rebuilt when config changes) ─────────────────────────────

function resolvedMode(c: Config) {
  const hasVector = c.providers.vector !== false;
  if (c.providers.bm25 && hasVector) return "hybrid";
  if (hasVector) return "vector";
  return "bm25";
}

function buildEngine(c: Config): SearchEngine {
  const bm25 = new Bm25Provider({
    supabaseUrl: env["NEXT_PUBLIC_SUPABASE_URL"]!,
    supabaseKey: env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_OR_ANON_KEY"]!,
  });

  const fastembed = new FastEmbedBm25Provider({
    supabaseUrl: env["NEXT_PUBLIC_SUPABASE_URL"]!,
    supabaseKey: env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_OR_ANON_KEY"]!,
  });

  const openaiVector = new OpenAIVectorProvider({
    apiKey: env["OPENAI_API_KEY"]!,
    stores: [
      { id: env["OPENAI_USER_VECTOR_STORE_ID"]!, label: "users" },
      { id: env["OPENAI_ORG_VECTOR_STORE_ID"]!, label: "clubs" },
      { id: env["OPENAI_EVENTS_VECTOR_STORE_ID"]!, label: "events" },
      ...(env["OPENAI_UNI_VECTOR_STORE_ID"]
        ? [{ id: env["OPENAI_UNI_VECTOR_STORE_ID"]!, label: "uni" }]
        : []),
    ],
  });

  const pgvector = new PgVectorProvider({
    supabaseUrl: env["NEXT_PUBLIC_SUPABASE_URL"]!,
    supabaseKey: env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_OR_ANON_KEY"]!,
    embeddingProvider: new OpenAIEmbedding({ apiKey: env["OPENAI_API_KEY"]! }),
    rewriteQuery: c.providers.hyde,
    openaiApiKey: c.providers.hyde ? env["OPENAI_API_KEY"]! : undefined,
  });

  const vectorProvider =
    c.providers.vector === "pgvector"
      ? pgvector
      : c.providers.vector === "openai"
        ? openaiVector
        : null;

  // @ts-ignore
  const keywordProvider = c.providers.keyword === "fastembed" ? fastembed : bm25;

  const active = [];
  if (c.providers.bm25) active.push(keywordProvider);
  if (vectorProvider) active.push(vectorProvider);
  if (active.length === 0) active.push(bm25);

  const reranker =
    c.reranker === "linear"
      ? new LinearCombinationReranker()
      : new RRFReranker();
  return new SearchEngine({ providers: active, reranker });
}

let engine = buildEngine(cfg);

const LOG_FILE = path.resolve(import.meta.dir, "search-logs/searches.jsonl");

function getLogger(): Logger | null {
  return cfg.logging.enabled ? new Logger(LOG_FILE) : null;
}

// ─── Config screen option definitions ────────────────────────────────────────

type CycleOption = {
  key: string;
  label: string;
  type: "cycle";
  choices: Array<string | number | boolean>;
  get: (c: Config) => string | number | boolean;
  set: (c: Config, v: string | number | boolean) => Config;
  /** Return true if this option should be dimmed/unselectable */
  disabled?: (c: Config) => boolean;
};
type NumberOption = {
  key: string;
  label: string;
  type: "number";
  step: number;
  min: number;
  max: number;
  get: (c: Config) => number;
  set: (c: Config, v: number) => Config;
  disabled?: (c: Config) => boolean;
};
type SectionHeader = {
  type: "section";
  label: string;
};
type OptionDef = CycleOption | NumberOption | SectionHeader;

const CONFIG_OPTIONS: OptionDef[] = [
  // ── Search modes ──────────────────────────────────────────────────────────
  { type: "section", label: "Search Mode" },
  {
    key: "mode",
    label: "Mode",
    type: "cycle",
    choices: ["hybrid", "bm25", "vector"],
    get: (c) => resolvedMode(c),
    set: (c, v) => ({
      ...c,
      providers: {
        ...c.providers,
        bm25: v === "bm25" || v === "hybrid",
      },
    }),
  },
  {
    key: "providers.keyword",
    label: "Keyword backend",
    type: "cycle",
    choices: ["bm25", "fastembed"],
    // @ts-ignore
    get: (c) => c.providers.keyword ?? "bm25",
    set: (c, v) => ({
      ...c,
      providers: { ...c.providers, keyword: v as "bm25" | "fastembed" },
    }),
    disabled: (c) => resolvedMode(c) === "vector",
  },
  {
    key: "providers.vector",
    label: "Dense backend",
    type: "cycle",
    choices: ["openai", "pgvector"],
    get: (c) => (c.providers.vector === false ? "openai" : c.providers.vector),
    set: (c, v) => ({
      ...c,
      providers: {
        ...c.providers,
        vector: v as "openai" | "pgvector",
      },
    }),
    // only relevant when mode includes vector
    disabled: (c) => resolvedMode(c) === "bm25",
  },
  {
    key: "reranker",
    label: "Reranker",
    type: "cycle",
    choices: ["rrf", "linear"],
    get: (c) => c.reranker,
    set: (c, v) => ({ ...c, reranker: v as Config["reranker"] }),
  },

  // ── PgVector configuration ────────────────────────────────────────────────
  { type: "section", label: "PgVector Options" },
  {
    key: "providers.hyde",
    label: "HyDE query rewrite",
    type: "cycle",
    choices: [false, true],
    get: (c) => c.providers.hyde,
    set: (c, v) => ({
      ...c,
      providers: { ...c.providers, hyde: v as boolean },
    }),
    disabled: (c) =>
      c.providers.vector !== "pgvector" || resolvedMode(c) === "bm25",
  },

  // ── Search settings ───────────────────────────────────────────────────────
  { type: "section", label: "Search Settings" },
  {
    key: "limit",
    label: "Result limit",
    type: "number",
    step: 1,
    min: 1,
    max: 20,
    get: (c) => c.limit,
    set: (c, v) => ({ ...c, limit: v }),
  },
  {
    key: "debounceMs",
    label: "Debounce (ms)",
    type: "number",
    step: 50,
    min: 0,
    max: 1000,
    get: (c) => c.debounceMs,
    set: (c, v) => ({ ...c, debounceMs: v }),
  },
  {
    key: "minChars",
    label: "Min chars",
    type: "number",
    step: 1,
    min: 1,
    max: 5,
    get: (c) => c.minChars,
    set: (c, v) => ({ ...c, minChars: v }),
  },
  {
    key: "latency.green",
    label: "Green under (ms)",
    type: "number",
    step: 50,
    min: 50,
    max: 5000,
    get: (c) => c.latency.greenUnder,
    set: (c, v) => ({ ...c, latency: { ...c.latency, greenUnder: v } }),
  },
  {
    key: "latency.yellow",
    label: "Yellow under (ms)",
    type: "number",
    step: 50,
    min: 100,
    max: 10000,
    get: (c) => c.latency.yellowUnder,
    set: (c, v) => ({ ...c, latency: { ...c.latency, yellowUnder: v } }),
  },
  {
    key: "logging.enabled",
    label: "Search logging",
    type: "cycle",
    choices: [true, false],
    get: (c) => c.logging.enabled,
    set: (c, v) => ({ ...c, logging: { ...c.logging, enabled: v as boolean } }),
  },
];

// ─── TUI state ────────────────────────────────────────────────────────────────

type Screen = "search" | "config";
type TuiState =
  | { kind: "idle" }
  | { kind: "loading"; query: string; dots: number; elapsedS: number }
  | { kind: "results"; query: string; res: SearchResponse }
  | { kind: "error"; msg: string };

let screen: Screen = "search";
let state: TuiState = { kind: "idle" };
let inputBuffer = "";
let contentLines = 0;
let hasRendered = false;

// config screen state
let cfgCursor = 0;
let draftCfg: Config = JSON.parse(JSON.stringify(cfg)) as Config;

function latColor(ms: number): string {
  if (ms < cfg.latency.greenUnder) return C.green;
  if (ms < cfg.latency.yellowUnder) return C.yellow;
  return C.red;
}

// ─── Config cursor helpers ────────────────────────────────────────────────────

/** Indices in CONFIG_OPTIONS that are selectable (not section headers, not disabled) */
function selectableIndices(draft: Config): number[] {
  return CONFIG_OPTIONS.map((o, i) => ({ o, i }))
    .filter(({ o }) => {
      if (o.type === "section") return false;
      if ("disabled" in o && o.disabled?.(draft)) return false;
      return true;
    })
    .map(({ i }) => i);
}

function nextSelectable(from: number, dir: 1 | -1, draft: Config): number {
  const opts = selectableIndices(draft);
  if (opts.length === 0) return from;
  // find closest in direction
  const sorted = dir === 1 ? opts : [...opts].reverse();
  const next = sorted.find((i) => (dir === 1 ? i > from : i < from));
  return next ?? sorted[0]!;
}

// ─── Render ───────────────────────────────────────────────────────────────────

/** Strip ANSI escape codes to get the printable length of a string. */
function visibleLen(s: string): number {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
    .length;
}

function render() {
  const cols = process.stdout.columns ?? 80;
  const divider = C.dim + "─".repeat(Math.min(cols, 72)) + C.reset;

  if (hasRendered) {
    process.stdout.write(C.cursorUp(1 + contentLines) + C.clearToEnd);
  }
  hasRendered = true;
  contentLines = 0;

  function writeln(line: string) {
    process.stdout.write(line + "\n");
    // count embedded newlines + visual wrap rows for each segment
    const segments = line.split("\n");
    for (const seg of segments) {
      contentLines += Math.max(1, Math.ceil(visibleLen(seg) / cols));
    }
  }

  if (screen === "config") {
    process.stdout.write(
      `  ${C.bgGray} Config ${C.reset}  ${C.dim}↑↓ navigate  ←→ change  s=save  Esc=cancel${C.reset}\n`,
    );
    writeln(divider);
    for (let i = 0; i < CONFIG_OPTIONS.length; i++) {
      const opt = CONFIG_OPTIONS[i]!;

      // Section header
      if (opt.type === "section") {
        writeln(
          `\n  ${C.bold}${C.dim}── ${opt.label} ${"─".repeat(Math.max(0, 30 - opt.label.length))}${C.reset}`,
        );
        continue;
      }

      const isDisabled = "disabled" in opt && opt.disabled?.(draftCfg);
      const sel = i === cfgCursor && !isDisabled;

      if (isDisabled) {
        writeln(`     ${C.dim}${opt.label.padEnd(28)}  —${C.reset}`);
        continue;
      }

      const val = opt.get(draftCfg);
      const prefix = sel ? `${C.cyan}${C.bold}▶ ${C.reset}` : "  ";
      const label = sel
        ? `${C.bold}${opt.label.padEnd(28)}${C.reset}`
        : `${opt.label.padEnd(28)}`;
      let valStr: string;
      if (typeof val === "boolean") {
        valStr = val
          ? `${C.green}${C.bold}on${C.reset}`
          : `${C.dim}off${C.reset}`;
      } else {
        valStr = sel
          ? `${C.yellow}${C.bold}${val}${C.reset}`
          : `${C.yellow}${val}${C.reset}`;
      }
      // default hint
      const defKeys = ("key" in opt ? opt.key : "").split(".");
      let defVal: unknown = DEFAULT_CONFIG as unknown;
      for (const k of defKeys) defVal = (defVal as Record<string, unknown>)[k];
      const defMark =
        String(val) !== String(defVal)
          ? `  ${C.dim}(default: ${defVal})${C.reset}`
          : "";
      writeln(`  ${prefix}${label} ${valStr}${defMark}`);
    }
    writeln("\n" + divider);
    writeln(
      `  ${C.dim}Press ${C.reset}${C.green}s${C.reset}${C.dim} to save  |  Esc to cancel${C.reset}`,
    );
  } else {
    // ── Search screen ──
    process.stdout.write(
      `  ${C.bgGray} Search ${C.reset} ${C.bold}${inputBuffer}${C.reset}█   ${C.dim}Tab=config${C.reset}\n`,
    );
    switch (state.kind) {
      case "idle":
        if (inputBuffer.length > 0 && inputBuffer.length < cfg.minChars) {
          writeln(
            `  ${C.dim}Keep typing… (min ${cfg.minChars} chars)${C.reset}`,
          );
        } else {
          writeln(`  ${C.dim}Start typing to search…${C.reset}`);
        }
        break;

      case "loading": {
        const dotStr = ".".repeat(state.dots);
        const timerStr =
          state.elapsedS > 0 ? `  ${C.dim}${state.elapsedS}s${C.reset}` : "";
        writeln(
          `  ${C.dim}Searching for ${C.reset}${C.bold}"${state.query}"${C.reset}${C.dim}${dotStr}${C.reset}${timerStr}`,
        );
        break;
      }

      case "results": {
        const { res } = state;
        if (res.results.length === 0) {
          writeln(
            `  ${C.dim}No results for ${C.reset}${C.bold}"${state.query}"${C.reset}`,
          );
        } else {
          writeln(divider);
          const maxScore = res.results[0]!.finalScore;
          for (let i = 0; i < res.results.length; i++) {
            const r: RankedResult = res.results[i]!;
            const norm = maxScore > 0 ? r.finalScore / maxScore : 0;
            const barFilled = Math.round(norm * 12);
            const col = TYPE_COLOR[r.type] ?? C.white;
            const bar =
              col +
              "█".repeat(barFilled) +
              C.dim +
              "░".repeat(12 - barFilled) +
              C.reset;
            const icon = TYPE_ICON[r.type] ?? "  ";
            const rankTags = Object.entries(r.providerScores)
              .map(([pName, s]) => {
                const short = pName.split(/[-/]/)[0] ?? pName;
                return s
                  ? `${C.cyan}${short}#${s.rank + 1}${C.reset}`
                  : `${C.dim}${short}—${C.reset}`;
              })
              .join("  ");
            writeln(
              `  ${C.dim}${String(i + 1).padStart(2)}.${C.reset} ${icon}  ${typeTag(r.type)} ${C.bold}${r.name}${C.reset}`,
            );
            writeln(
              `       ${bar}  rrf=${C.bold}${r.finalScore.toFixed(5)}${C.reset}  ${rankTags}`,
            );
            if (r.snippet) {
              const snip = r.snippet.replace(/\n/g, " ").slice(0, cols - 8);
              writeln(`       ${C.dim}${snip}${C.reset}`);
            }
          }
          writeln(divider);
          const latencies = Object.entries(res.providerLatencies);
          const maxMs = Math.max(...Object.values(res.providerLatencies), 1);
          writeln(`  ${C.bold}Performance${C.reset}`);
          for (const [name, ms] of latencies) {
            writeln(
              `  ${name.padEnd(16)}${latencyBar(ms, maxMs)}  ${latColor(ms)}${ms.toFixed(0).padStart(5)}ms${C.reset}`,
            );
          }
          writeln(
            `  ${"total".padEnd(16)}${latencyBar(res.totalLatencyMs, Math.max(res.totalLatencyMs, 1))}  ${latColor(res.totalLatencyMs)}${res.totalLatencyMs.toFixed(0).padStart(5)}ms${C.reset}`,
          );
          writeln(
            `  ${C.dim}mode=${resolvedMode(cfg)}  reranker=${cfg.reranker}  limit=${cfg.limit}  log=${cfg.logging.enabled ? "on" : "off"}${C.reset}`,
          );
        }
        break;
      }

      case "error":
        writeln(`  ${C.red}Error: ${state.msg}${C.reset}`);
        break;
    }
  }
}

// ─── Loading animation ────────────────────────────────────────────────────────

let loadingInterval: ReturnType<typeof setInterval> | null = null;

function startLoadingAnimation(query: string) {
  const startMs = Date.now();
  let dots = 1;
  state = { kind: "loading", query, dots, elapsedS: 0 };
  render();
  loadingInterval = setInterval(() => {
    dots = (dots % 3) + 1;
    state = {
      kind: "loading",
      query,
      dots,
      elapsedS: Math.floor((Date.now() - startMs) / 1000),
    };
    render();
  }, 400);
}

function stopLoadingAnimation() {
  if (loadingInterval) {
    clearInterval(loadingInterval);
    loadingInterval = null;
  }
}

// ─── Search scheduling ────────────────────────────────────────────────────────

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let currentSearchId = 0;

function scheduleSearch(q: string) {
  if (debounceTimer) clearTimeout(debounceTimer);
  stopLoadingAnimation();
  const id = ++currentSearchId;

  if (q.trim().length < cfg.minChars) {
    state = { kind: "idle" };
    render();
    return;
  }

  state = { kind: "loading", query: q, dots: 0, elapsedS: 0 };
  render();

  debounceTimer = setTimeout(async () => {
    if (id !== currentSearchId) return;
    startLoadingAnimation(q);
    try {
      const res = await engine.search({ text: q.trim(), limit: cfg.limit });
      if (id !== currentSearchId) return;
      stopLoadingAnimation();
      getLogger()?.log(q.trim(), resolvedMode(cfg), cfg.reranker, res);
      state = { kind: "results", query: q.trim(), res };
      render();
    } catch (e: unknown) {
      if (id !== currentSearchId) return;
      stopLoadingAnimation();
      state = {
        kind: "error",
        msg: e instanceof Error ? e.message : String(e),
      };
      render();
    }
  }, cfg.debounceMs);
}

// ─── Config screen actions ────────────────────────────────────────────────────

function enterConfig() {
  screen = "config";
  draftCfg = JSON.parse(JSON.stringify(cfg)) as Config;
  cfgCursor = selectableIndices(cfg)[0] ?? 0;
  stopLoadingAnimation();
  if (debounceTimer) clearTimeout(debounceTimer);
  render();
}

function exitConfig(save: boolean) {
  if (save) {
    cfg = { ...draftCfg };
    saveConfig(CONFIG_PATH, cfg);
    engine = buildEngine(cfg);
    // Re-trigger search if there's a pending query
    if (inputBuffer.trim().length >= cfg.minChars) scheduleSearch(inputBuffer);
    else state = { kind: "idle" };
  }
  screen = "search";
  render();
}

function cycleOption(opt: OptionDef, dir: 1 | -1) {
  if (opt.type === "section") return;
  if ("disabled" in opt && opt.disabled?.(draftCfg)) return;
  if (opt.type === "cycle") {
    const choices = opt.choices;
    const idx = choices.indexOf(opt.get(draftCfg));
    draftCfg = opt.set(
      draftCfg,
      choices[(idx + dir + choices.length) % choices.length]!,
    );
  } else {
    const cur = opt.get(draftCfg) as number;
    draftCfg = opt.set(
      draftCfg,
      Math.max(opt.min, Math.min(opt.max, cur + dir * opt.step)),
    );
  }
  render();
}

// ─── Resize ───────────────────────────────────────────────────────────────────

function fullRedraw() {
  process.stdout.write("\x1b[2J\x1b[H");
  printHeader();
  hasRendered = false;
  contentLines = 0;
  render();
}

let resizeTimer: ReturnType<typeof setTimeout> | null = null;
process.stdout.on("resize", () => {
  if (resizeTimer) clearTimeout(resizeTimer);
  resizeTimer = setTimeout(fullRedraw, 150);
});

// ─── Startup ──────────────────────────────────────────────────────────────────

process.stdout.write(C.hideCursor);
process.on("exit", () => process.stdout.write(C.showCursor + "\n"));
process.on("SIGINT", () => {
  stopLoadingAnimation();
  process.stdout.write(C.showCursor + "\n");
  process.exit(0);
});

function printHeader() {
  process.stdout.write("\n");
  process.stdout.write(
    `  ${C.bgBlue}${C.bold}  Connect3 Search Playground  ${C.reset}  ${C.dim}mode=${resolvedMode(cfg)}  reranker=${cfg.reranker}  Ctrl+C to exit${C.reset}\n`,
  );
  process.stdout.write("\n");
}

printHeader();
render();

// ─── Raw stdin ────────────────────────────────────────────────────────────────

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.setEncoding("utf8");

process.stdin.on("data", (chunk: string) => {
  let i = 0;
  while (i < chunk.length) {
    const code = chunk.charCodeAt(i);

    if (code === 3 || code === 4) {
      stopLoadingAnimation();
      process.stdout.write(C.showCursor + "\n");
      process.exit(0);
    }

    // ESC / escape sequences
    if (code === 27) {
      i++;
      if (i < chunk.length && chunk[i] === "[") {
        i++;
        let seq = "";
        while (i < chunk.length) {
          const c = chunk.charCodeAt(i);
          seq += chunk[i++];
          if (c >= 0x40 && c <= 0x7e) break;
        }
        if (screen === "config") {
          if (seq === "A") {
            cfgCursor = nextSelectable(cfgCursor, -1, draftCfg);
            render();
          } else if (seq === "B") {
            cfgCursor = nextSelectable(cfgCursor, 1, draftCfg);
            render();
          } else if (seq === "C") cycleOption(CONFIG_OPTIONS[cfgCursor]!, 1);
          else if (seq === "D") cycleOption(CONFIG_OPTIONS[cfgCursor]!, -1);
        }
      } else if (i < chunk.length && chunk[i] === "O") {
        i += 2;
      } else {
        // bare ESC — cancel config
        if (screen === "config") exitConfig(false);
      }
      continue;
    }

    // Tab — toggle config/search
    if (code === 9) {
      screen === "search" ? enterConfig() : exitConfig(false);
      i++;
      continue;
    }

    // Config mode keys
    if (screen === "config") {
      if (code === 115 /* s */ || code === 19 /* Ctrl+S */) {
        exitConfig(true);
      } else if (code === 13 /* Enter */) {
        cycleOption(CONFIG_OPTIONS[cfgCursor]!, 1);
      }
      i++;
      continue;
    }

    // Search mode
    if (code === 127 || code === 8) {
      if (inputBuffer.length > 0) {
        inputBuffer = inputBuffer.slice(0, -1);
        scheduleSearch(inputBuffer);
      }
      i++;
      continue;
    }
    if (code === 21) {
      inputBuffer = "";
      scheduleSearch(inputBuffer);
      i++;
      continue;
    }
    if (code < 32) {
      i++;
      continue;
    }

    inputBuffer += chunk[i];
    scheduleSearch(inputBuffer);
    i++;
  }
});
