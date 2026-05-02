/**
 * live.ts — interactive TUI search
 *
 * Mimics the instant-search dropdown: 150 ms debounce, 2-char minimum.
 * Shows per-provider latencies and RRF scores inline.
 *
 * Usage:
 *   bun live.ts [--limit N] [--mode hybrid|bm25|vector] [--reranker rrf|linear]
 */

import * as path from "path";
import { loadEnv } from "./src/lib/env.ts";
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

const ENV_PATH = path.resolve(import.meta.dir, "../connect3/connect3/.env");
const env = loadEnv(ENV_PATH);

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

let renderedLines = 0;

function clearRendered() {
  if (renderedLines > 0) {
    process.stdout.write(C.cursorUp(renderedLines) + C.clearToEnd);
    renderedLines = 0;
  }
}

function writeln(line: string) {
  process.stdout.write(line + "\n");
  renderedLines++;
}

const cols = process.stdout.columns ?? 80;
const divider = C.dim + "─".repeat(Math.min(cols, 72)) + C.reset;

function renderIdle(q: string) {
  clearRendered();
  if (q.length > 0 && q.length < MIN_CHARS) {
    writeln(`  ${C.dim}Keep typing… (min ${MIN_CHARS} chars)${C.reset}`);
  } else {
    writeln(`  ${C.dim}Start typing to search…${C.reset}`);
  }
}

function renderLoading(q: string) {
  clearRendered();
  writeln(
    `  ${C.dim}⟳  Searching for ${C.reset}${C.bold}"${q}"${C.reset}${C.dim}…${C.reset}`,
  );
}

function renderResults(q: string, res: SearchResponse) {
  clearRendered();

  if (res.results.length === 0) {
    writeln(`  ${C.dim}No results for ${C.reset}${C.bold}"${q}"${C.reset}`);
  } else {
    writeln(divider);
    const maxRrf = res.results[0]!.finalScore;

    for (let i = 0; i < res.results.length; i++) {
      const r: RankedResult = res.results[i]!;
      const norm = maxRrf > 0 ? r.finalScore / maxRrf : 0;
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
  }

  // ── Performance panel ─────────────────────────────────────────────────────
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

// ─── Input + debounce loop ───────────────────────────────────────────────────

process.stdout.write(C.hideCursor);
process.on("exit", () => process.stdout.write(C.showCursor + "\n"));
process.on("SIGINT", () => {
  process.stdout.write(C.showCursor + "\n");
  process.exit(0);
});

let inputBuffer = "";
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let currentSearchId = 0;

function redrawPrompt() {
  process.stdout.write(
    `\x1b[2K\r  ${C.bgGray} Search ${C.reset} ${C.bold}${inputBuffer}${C.reset}█ `,
  );
}

function scheduleSearch(q: string) {
  if (debounceTimer) clearTimeout(debounceTimer);
  const id = ++currentSearchId;

  if (q.trim().length < MIN_CHARS) {
    renderIdle(q);
    redrawPrompt();
    return;
  }

  renderLoading(q);
  redrawPrompt();

  debounceTimer = setTimeout(async () => {
    if (id !== currentSearchId) return;
    try {
      const res = await engine.search({ text: q.trim(), limit: LIMIT });
      if (id !== currentSearchId) return;
      renderResults(q.trim(), res);
    } catch (e: unknown) {
      if (id !== currentSearchId) return;
      clearRendered();
      const msg = e instanceof Error ? e.message : String(e);
      writeln(`  ${C.red}Error: ${msg}${C.reset}`);
    }
    redrawPrompt();
  }, DEBOUNCE_MS);
}

// ─── Header ───────────────────────────────────────────────────────────────────

console.log();
console.log(
  `  ${C.bgBlue}${C.bold}  Connect3 Search Playground  ${C.reset}  ${C.dim}mode=${mode}  Ctrl+C to exit${C.reset}`,
);
console.log();

redrawPrompt();

// ─── Raw stdin ────────────────────────────────────────────────────────────────

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.setEncoding("utf8");

process.stdin.on("data", (chunk: string) => {
  for (const ch of chunk) {
    const code = ch.charCodeAt(0);
    if (code === 3 || code === 4) {
      process.stdout.write(C.showCursor + "\n");
      process.exit(0);
    }
    if (code === 127 || code === 8) {
      if (inputBuffer.length > 0) {
        inputBuffer = inputBuffer.slice(0, -1);
        scheduleSearch(inputBuffer);
        redrawPrompt();
      }
      continue;
    }
    if (code === 21) {
      inputBuffer = "";
      scheduleSearch(inputBuffer);
      redrawPrompt();
      continue;
    }
    if (code < 32 || code === 27) continue;
    inputBuffer += ch;
    scheduleSearch(inputBuffer);
    redrawPrompt();
  }
});
