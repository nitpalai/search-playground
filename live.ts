/**
 * live.ts — interactive TUI search
 *
 * Mimics the instant-search dropdown: 150 ms debounce, 2-char minimum.
 * Shows per-provider latencies and RRF scores inline.
 *
 * Usage:
 *   bun live.ts [--limit N] [--mode hybrid|bm25|vector] [--reranker rrf|linear]
 */

import { parseArgs, getFlag } from "./src/lib/cli.ts";
import {
  C,
  TYPE_COLOR,
  TYPE_ICON,
  typeTag,
  latencyBar,
  latencyColor,
} from "./src/lib/ansi.ts";
import { SearchEngine } from "./src/engine.ts";
import { Bm25Provider } from "./src/providers/keyword/bm25.ts";
import { OpenAIVectorProvider } from "./src/providers/vector/openai.ts";
import { RRFReranker } from "./src/rerankers/rrf.ts";
import { LinearCombinationReranker } from "./src/rerankers/linear.ts";
import type { RankedResult, SearchResponse } from "./src/types.ts";

// ─── Config ───────────────────────────────────────────────────────────────────

const env = process.env;

const { flags } = parseArgs(process.argv.slice(2));
const LIMIT = parseInt(getFlag(flags, "--limit", "5"), 10);
const mode = getFlag(flags, "--mode", "hybrid");
const rerankerName = getFlag(flags, "--reranker", "rrf");

const DEBOUNCE_MS = 150;
const MIN_CHARS = 2;

// ─── Wire up engine ───────────────────────────────────────────────────────────

const bm25 = new Bm25Provider({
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

const providers =
  mode === "bm25"
    ? [bm25]
    : mode === "vector"
      ? [openaiVector]
      : [bm25, openaiVector];

const reranker =
  rerankerName === "linear"
    ? new LinearCombinationReranker()
    : new RRFReranker();

const engine = new SearchEngine({ providers, reranker });

// ─── TUI state ────────────────────────────────────────────────────────────────

type TuiState =
  | { kind: "idle" }
  | { kind: "loading"; query: string; dots: number; elapsedS: number }
  | { kind: "results"; query: string; res: SearchResponse }
  | { kind: "error"; msg: string };

let state: TuiState = { kind: "idle" };
let inputBuffer = "";
let contentLines = 0;
let hasRendered = false;

function render() {
  const cols = process.stdout.columns ?? 80;
  const divider = C.dim + "─".repeat(Math.min(cols, 72)) + C.reset;

  if (hasRendered) {
    process.stdout.write(C.cursorUp(1 + contentLines) + C.clearToEnd);
  }
  hasRendered = true;
  contentLines = 0;

  // ── Prompt line ────────────────────────────────────────────────────────────
  process.stdout.write(
    `  ${C.bgGray} Search ${C.reset} ${C.bold}${inputBuffer}${C.reset}█ \n`,
  );

  // ── Content below prompt ───────────────────────────────────────────────────
  function writeln(line: string) {
    process.stdout.write(line + "\n");
    contentLines++;
  }

  switch (state.kind) {
    case "idle":
      if (inputBuffer.length > 0 && inputBuffer.length < MIN_CHARS) {
        writeln(`  ${C.dim}Keep typing… (min ${MIN_CHARS} chars)${C.reset}`);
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
            `  ${name.padEnd(16)}${latencyBar(ms, maxMs)}  ${latencyColor(ms)}${ms.toFixed(0).padStart(5)}ms${C.reset}`,
          );
        }
        writeln(
          `  ${"total".padEnd(16)}${latencyBar(res.totalLatencyMs, Math.max(res.totalLatencyMs, 1))}  ${latencyColor(res.totalLatencyMs)}${res.totalLatencyMs.toFixed(0).padStart(5)}ms${C.reset}`,
        );
        writeln(
          `  ${C.dim}Debounce: ${DEBOUNCE_MS}ms  Min chars: ${MIN_CHARS}  Limit: ${LIMIT}  Reranker: ${reranker.name}${C.reset}`,
        );
      }
      break;
    }

    case "error":
      writeln(`  ${C.red}Error: ${state.msg}${C.reset}`);
      break;
  }
}

// ─── Loading animation ───────────────────────────────────────────────────────

let loadingInterval: ReturnType<typeof setInterval> | null = null;

function startLoadingAnimation(query: string) {
  const startMs = Date.now();
  let dots = 1;
  state = { kind: "loading", query, dots, elapsedS: 0 };
  render();

  loadingInterval = setInterval(() => {
    dots = (dots % 3) + 1;
    const elapsedS = Math.floor((Date.now() - startMs) / 1000);
    state = { kind: "loading", query, dots, elapsedS };
    render();
  }, 400);
}

function stopLoadingAnimation() {
  if (loadingInterval) {
    clearInterval(loadingInterval);
    loadingInterval = null;
  }
}

// ─── Input + debounce ─────────────────────────────────────────────────────────

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let currentSearchId = 0;

function scheduleSearch(q: string) {
  if (debounceTimer) clearTimeout(debounceTimer);
  stopLoadingAnimation();
  const id = ++currentSearchId;

  if (q.trim().length < MIN_CHARS) {
    state = { kind: "idle" };
    render();
    return;
  }

  // Static dots=0 during debounce wait
  state = { kind: "loading", query: q, dots: 0, elapsedS: 0 };
  render();

  debounceTimer = setTimeout(async () => {
    if (id !== currentSearchId) return;
    startLoadingAnimation(q);
    try {
      const res = await engine.search({ text: q.trim(), limit: LIMIT });
      if (id !== currentSearchId) return;
      stopLoadingAnimation();
      state = { kind: "results", query: q.trim(), res };
      render();
    } catch (e: unknown) {
      if (id !== currentSearchId) return;
      stopLoadingAnimation();
      const msg = e instanceof Error ? e.message : String(e);
      state = { kind: "error", msg };
      render();
    }
  }, DEBOUNCE_MS);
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
    `  ${C.bgBlue}${C.bold}  Connect3 Search Playground  ${C.reset}  ${C.dim}mode=${mode}  Ctrl+C to exit${C.reset}\n`,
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

    // Ctrl+C / Ctrl+D
    if (code === 3 || code === 4) {
      stopLoadingAnimation();
      process.stdout.write(C.showCursor + "\n");
      process.exit(0);
    }

    // ESC sequence — consume and discard the whole thing
    // e.g. cursor position reports like \x1b[34;1R injected by the terminal
    if (code === 27) {
      i++;
      if (i < chunk.length && chunk[i] === "[") {
        i++; // skip '['
        // consume until final byte (0x40–0x7E)
        while (i < chunk.length) {
          const c = chunk.charCodeAt(i++);
          if (c >= 0x40 && c <= 0x7e) break;
        }
      } else if (i < chunk.length && chunk[i] === "O") {
        i += 2; // SS3 + one command byte
      }
      continue;
    }

    // Backspace / Delete
    if (code === 127 || code === 8) {
      if (inputBuffer.length > 0) {
        inputBuffer = inputBuffer.slice(0, -1);
        scheduleSearch(inputBuffer);
      }
      i++;
      continue;
    }

    // Ctrl+U — clear line
    if (code === 21) {
      inputBuffer = "";
      scheduleSearch(inputBuffer);
      i++;
      continue;
    }

    // Ignore other control chars
    if (code < 32) {
      i++;
      continue;
    }

    inputBuffer += chunk[i];
    scheduleSearch(inputBuffer);
    i++;
  }
});
