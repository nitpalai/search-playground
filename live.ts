/**
 * Connect3 Search Playground — live.ts
 *
 * Interactive TUI that mimics the instant search dropdown behaviour:
 *   • 150ms debounce (same as useInstantSearch hook)
 *   • Min 2 chars to fire (same as hook)
 *   • Shows BM25, vector, and RRF timings inline
 *
 * Usage:
 *   bun live.ts
 *   bun live.ts --limit 8
 */

import { createClient } from "@supabase/supabase-js";
import OpenAI from "openai";
import * as fs from "fs";
import * as path from "path";

// ─── Env ────────────────────────────────────────────────────────────────────

const ENV_PATH = path.resolve(import.meta.dir, "../connect3/connect3/.env");

function loadEnv(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) {
    console.error(`\x1b[31m✗ .env not found at ${filePath}\x1b[0m`);
    process.exit(1);
  }
  const env: Record<string, string> = {};
  for (const line of fs.readFileSync(filePath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed
      .slice(eqIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    env[key] = val;
  }
  return env;
}

const env = loadEnv(ENV_PATH);
const supabase = createClient(
  env.NEXT_PUBLIC_SUPABASE_URL,
  env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_OR_ANON_KEY,
);
const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY });
const VECTOR_STORES = [
  { id: env.OPENAI_USER_VECTOR_STORE_ID, label: "users" },
  { id: env.OPENAI_ORG_VECTOR_STORE_ID, label: "clubs" },
  { id: env.OPENAI_EVENTS_VECTOR_STORE_ID, label: "events" },
  ...(env.OPENAI_UNI_VECTOR_STORE_ID
    ? [{ id: env.OPENAI_UNI_VECTOR_STORE_ID, label: "uni" }]
    : []),
];
const DEBOUNCE_MS = 150; // mirrors useInstantSearch
const MIN_CHARS = 2; // mirrors useInstantSearch
const RRF_K = 60;

// ─── CLI args ────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
function getFlag(flag: string, def: string) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : def;
}
const LIMIT = parseInt(getFlag("--limit", "5"), 10);

// ─── Types ───────────────────────────────────────────────────────────────────

interface Bm25Row {
  id: string;
  result_type: string;
  name: string;
  snippet: string;
  score: number;
}

interface VectorHit {
  id: string;
  type: string;
  score: number;
  label: string;
  content: string;
}

interface MergedResult {
  id: string;
  type: string;
  name: string;
  snippet: string;
  rrfScore: number;
  bm25Rank?: number;
  bm25Score?: number;
  vectorRank?: number;
  vectorScore?: number;
}

interface PerfInfo {
  bm25Ms: number;
  vectorMs: number;
  totalMs: number;
  bm25Count: number;
  vectorCount: number;
  mergedCount: number;
}

// ─── Search ──────────────────────────────────────────────────────────────────

async function runSearch(
  q: string,
): Promise<{ results: MergedResult[]; perf: PerfInfo }> {
  const t0 = performance.now();

  const bm25Limit = LIMIT * 4 > 20 ? 20 : LIMIT * 4;

  const [bm25Res, vectorRes] = await Promise.all([
    (async () => {
      const t = performance.now();
      const { data } = await supabase.rpc("instant_search_bm25", {
        query_text: q,
        result_limit: bm25Limit,
      });
      return { rows: (data as Bm25Row[]) ?? [], ms: performance.now() - t };
    })(),
    (async () => {
      const t = performance.now();
      const hits = await Promise.all(
        VECTOR_STORES.map(async (store): Promise<VectorHit[]> => {
          try {
            const res = await openai.vectorStores.search(store.id, {
              query: q,
              max_num_results: 20,
              rewrite_query: true,
              ranking_options: { score_threshold: 0.3 },
            });
            return res.data
              .map((r): VectorHit | null => {
                if (!r.attributes) return null;
                return {
                  id: r.attributes.id as string,
                  type: r.attributes.type as string,
                  score: r.score,
                  label: store.label,
                  content: r.content
                    .map((c) => c.text)
                    .join(" ")
                    .slice(0, 120),
                };
              })
              .filter((x): x is VectorHit => x !== null);
          } catch {
            return [];
          }
        }),
      );
      return { rows: hits.flat(), ms: performance.now() - t };
    })(),
  ]);

  // RRF merge
  const vectorDeduped = new Map<string, VectorHit>();
  for (const r of vectorRes.rows) {
    const ex = vectorDeduped.get(r.id);
    if (!ex || r.score > ex.score) vectorDeduped.set(r.id, r);
  }
  const vectorRanked = [...vectorDeduped.values()].sort(
    (a, b) => b.score - a.score,
  );
  const bm25RankMap = new Map(bm25Res.rows.map((r, i) => [r.id, i]));
  const vectorRankMap = new Map(vectorRanked.map((r, i) => [r.id, i]));
  const allIds = new Set([
    ...bm25Res.rows.map((r) => r.id),
    ...vectorRanked.map((r) => r.id),
  ]);

  const merged: MergedResult[] = [];
  for (const id of allIds) {
    const br = bm25RankMap.get(id);
    const vr = vectorRankMap.get(id);
    const rrfScore =
      (br !== undefined ? 1 / (RRF_K + br) : 0) +
      (vr !== undefined ? 1 / (RRF_K + vr) : 0);
    const bm25Entry = br !== undefined ? bm25Res.rows[br] : undefined;
    const vecEntry = vectorDeduped.get(id);
    const rawType = vecEntry?.type ?? bm25Entry?.result_type ?? "unknown";
    merged.push({
      id,
      type: rawType === "event" ? "events" : rawType,
      name: bm25Entry?.name ?? vecEntry?.content?.slice(0, 60) ?? id,
      snippet: bm25Entry?.snippet ?? vecEntry?.content?.slice(0, 120) ?? "",
      rrfScore,
      bm25Rank: br,
      bm25Score: bm25Entry?.score,
      vectorRank: vr,
      vectorScore: vecEntry?.score,
    });
  }
  merged.sort((a, b) => b.rrfScore - a.rrfScore);

  return {
    results: merged.slice(0, LIMIT),
    perf: {
      bm25Ms: bm25Res.ms,
      vectorMs: vectorRes.ms,
      totalMs: performance.now() - t0,
      bm25Count: bm25Res.rows.length,
      vectorCount: vectorRes.rows.length,
      mergedCount: merged.length,
    },
  };
}

// ─── ANSI helpers ─────────────────────────────────────────────────────────────

const C = {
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
  cursorDown: (n: number) => `\x1b[${n}B`,
  clearToEnd: "\x1b[J",
  hideCursor: "\x1b[?25l",
  showCursor: "\x1b[?25h",
  saveCursor: "\x1b7",
  restoreCursor: "\x1b8",
};

const TYPE_COLOR: Record<string, string> = {
  user: C.cyan,
  organisation: C.magenta,
  events: C.yellow,
  event: C.yellow,
  instagram_post: C.green,
};

const TYPE_ICON: Record<string, string> = {
  user: "👤",
  organisation: "🏢",
  events: "🎟 ",
  event: "🎟 ",
  instagram_post: "📸",
};

function typeTag(t: string): string {
  const col = TYPE_COLOR[t] ?? C.white;
  const label =
    t === "instagram_post"
      ? "instagram"
      : t === "events" || t === "event"
        ? "event"
        : t;
  return `${col}${C.bold}${label.padEnd(12)}${C.reset}`;
}

function perfBar(ms: number, maxMs: number, width = 16): string {
  const filled = Math.round((ms / maxMs) * width);
  const col = ms < 400 ? C.green : ms < 1000 ? C.yellow : C.red;
  return (
    col + "█".repeat(filled) + C.dim + "░".repeat(width - filled) + C.reset
  );
}

// ─── TUI state ────────────────────────────────────────────────────────────────

let renderedLines = 0; // how many lines we drew last frame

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

function renderIdle(query: string) {
  clearRendered();
  if (query.length > 0 && query.length < MIN_CHARS) {
    writeln(`  ${C.dim}Keep typing… (min ${MIN_CHARS} chars)${C.reset}`);
  } else if (query.length === 0) {
    writeln(`  ${C.dim}Start typing to search…${C.reset}`);
  }
}

function renderLoading(query: string) {
  clearRendered();
  writeln(
    `  ${C.dim}⟳  Searching for ${C.reset}${C.bold}"${query}"${C.reset}${C.dim}…${C.reset}`,
  );
}

function renderResults(query: string, results: MergedResult[], perf: PerfInfo) {
  clearRendered();

  if (results.length === 0) {
    writeln(`  ${C.dim}No results for ${C.reset}${C.bold}"${query}"${C.reset}`);
  } else {
    writeln(divider);
    const maxRrf = results[0].rrfScore;
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const norm = maxRrf > 0 ? r.rrfScore / maxRrf : 0;
      const barFilled = Math.round(norm * 12);
      const col = TYPE_COLOR[r.type] ?? C.white;
      const bar =
        col +
        "█".repeat(barFilled) +
        C.dim +
        "░".repeat(12 - barFilled) +
        C.reset;
      const icon = TYPE_ICON[r.type] ?? "  ";
      const bm25Tag =
        r.bm25Rank !== undefined
          ? `${C.cyan}b#${r.bm25Rank + 1}${C.reset}`
          : `${C.dim}b—${C.reset}`;
      const vecTag =
        r.vectorRank !== undefined
          ? `${C.magenta}v#${r.vectorRank + 1}${C.reset}`
          : `${C.dim}v—${C.reset}`;

      writeln(
        `  ${C.dim}${String(i + 1).padStart(2)}.${C.reset} ${icon}  ${typeTag(r.type)} ${C.bold}${r.name}${C.reset}`,
      );
      writeln(
        `       ${bar}  rrf=${C.bold}${r.rrfScore.toFixed(5)}${C.reset}  ${bm25Tag}  ${vecTag}`,
      );
      if (r.snippet) {
        const snip = r.snippet.replace(/\n/g, " ").slice(0, cols - 8);
        writeln(`       ${C.dim}${snip}${C.reset}`);
      }
    }
    writeln(divider);
  }

  // ── Performance panel ──────────────────────────────────────────────────
  const maxMs = Math.max(perf.bm25Ms, perf.vectorMs, 1);
  writeln(`  ${C.bold}Performance${C.reset}`);
  writeln(
    `  BM25    ${perfBar(perf.bm25Ms, maxMs)}  ${latencyColour(perf.bm25Ms)}${perf.bm25Ms.toFixed(0).padStart(5)}ms${C.reset}  ${C.dim}(${perf.bm25Count} candidates)${C.reset}`,
  );
  writeln(
    `  Vector  ${perfBar(perf.vectorMs, maxMs)}  ${latencyColour(perf.vectorMs)}${perf.vectorMs.toFixed(0).padStart(5)}ms${C.reset}  ${C.dim}(${perf.vectorCount} hits, ${VECTOR_STORES.length} stores)${C.reset}`,
  );
  writeln(
    `  Total   ${perfBar(perf.totalMs, Math.max(perf.totalMs, 1))}  ${latencyColour(perf.totalMs)}${perf.totalMs.toFixed(0).padStart(5)}ms${C.reset}  ${C.dim}(merged ${perf.mergedCount} → top ${results.length})${C.reset}`,
  );
  writeln(
    `  ${C.dim}Debounce: ${DEBOUNCE_MS}ms  Min chars: ${MIN_CHARS}  Limit: ${LIMIT}  RRF k=${RRF_K}${C.reset}`,
  );
}

function latencyColour(ms: number): string {
  return ms < 400 ? C.green : ms < 1000 ? C.yellow : C.red;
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
let currentSearchId = 0; // used to cancel stale results

function redrawPrompt() {
  // Always rewrite the prompt line in place
  process.stdout.write(
    `\x1b[2K\r  ${C.bgGray} Search ${C.reset} ${C.bold}${inputBuffer}${C.reset}█ `,
  );
}

function scheduleSearch(query: string) {
  if (debounceTimer) clearTimeout(debounceTimer);

  // Bump immediately so any in-flight search is invalidated right now
  const id = ++currentSearchId;

  if (query.trim().length < MIN_CHARS) {
    renderIdle(query);
    redrawPrompt();
    return;
  }

  renderLoading(query);
  redrawPrompt();

  debounceTimer = setTimeout(async () => {
    if (id !== currentSearchId) return; // another keystroke came in during debounce
    try {
      const { results, perf } = await runSearch(query.trim());
      if (id !== currentSearchId) return; // another keystroke came in during fetch
      renderResults(query.trim(), results, perf);
    } catch (e: any) {
      if (id !== currentSearchId) return;
      clearRendered();
      writeln(`  ${C.red}Error: ${e.message}${C.reset}`);
    }
    redrawPrompt();
  }, DEBOUNCE_MS);
}

// Header
console.log();
console.log(
  `  ${C.bgBlue}${C.bold}  Connect3 Search Playground  ${C.reset}  ${C.dim}Ctrl+C to exit  --limit ${LIMIT}${C.reset}`,
);
console.log();

redrawPrompt();

// Raw stdin mode
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
}
process.stdin.resume();
process.stdin.setEncoding("utf8");

process.stdin.on("data", (chunk: string) => {
  for (const ch of chunk) {
    const code = ch.charCodeAt(0);

    // Ctrl+C / Ctrl+D
    if (code === 3 || code === 4) {
      process.stdout.write(C.showCursor + "\n");
      process.exit(0);
    }

    // Backspace / Delete
    if (code === 127 || code === 8) {
      if (inputBuffer.length > 0) {
        inputBuffer = inputBuffer.slice(0, -1);
        scheduleSearch(inputBuffer);
        redrawPrompt();
      }
      continue;
    }

    // Ctrl+U — clear line
    if (code === 21) {
      inputBuffer = "";
      scheduleSearch(inputBuffer);
      redrawPrompt();
      continue;
    }

    // Ignore non-printable / escape sequences
    if (code < 32 || code === 27) continue;

    inputBuffer += ch;
    scheduleSearch(inputBuffer);
    redrawPrompt();
  }
});
