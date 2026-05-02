/**
 * Connect3 Search Playground — bench.ts
 *
 * Runs a query N times and reports p50 / p95 / p99 latencies.
 *
 * Usage:
 *   bun bench.ts <query> [--runs N] [--mode hybrid|bm25|vector]
 */

import { createClient } from "@supabase/supabase-js";
import OpenAI from "openai";
import * as fs from "fs";
import * as path from "path";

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
];

// ---------------------------------------------------------------------------
// Parse args
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);

function getFlag(flag: string, defaultVal: string): string {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : defaultVal;
}

const queryParts: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith("--")) {
    i++;
    continue;
  }
  queryParts.push(args[i]);
}
const query = queryParts.join(" ").trim();
const runs = parseInt(getFlag("--runs", "5"), 10);
const mode = getFlag("--mode", "hybrid") as "hybrid" | "bm25" | "vector";

if (!query) {
  console.error(
    'Usage: bun bench.ts "<query>" [--runs N] [--mode hybrid|bm25|vector]',
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Runners
// ---------------------------------------------------------------------------
async function runBm25(): Promise<number> {
  const t0 = performance.now();
  await supabase.rpc("instant_search_bm25", {
    query_text: query,
    result_limit: 20,
  });
  return performance.now() - t0;
}

async function runVector(): Promise<number> {
  const t0 = performance.now();
  await Promise.all(
    VECTOR_STORES.map((s) =>
      openai.vectorStores
        .search(s.id, { query, max_num_results: 20, rewrite_query: true })
        .catch(() => null),
    ),
  );
  return performance.now() - t0;
}

async function runHybrid(): Promise<number> {
  const t0 = performance.now();
  await Promise.all([runBm25(), runVector()]);
  return performance.now() - t0;
}

// ---------------------------------------------------------------------------
// Stats helpers
// ---------------------------------------------------------------------------
function percentile(sorted: number[], p: number): number {
  const idx = Math.min(
    Math.ceil((p / 100) * sorted.length) - 1,
    sorted.length - 1,
  );
  return sorted[Math.max(0, idx)];
}

function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    min: sorted[0],
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1],
    avg: samples.reduce((a, b) => a + b, 0) / samples.length,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";

console.log(
  `\n${BOLD}Search Benchmark${RESET}  query=${BOLD}"${query}"${RESET}  mode=${mode}  runs=${runs}\n`,
);

const runner =
  mode === "bm25" ? runBm25 : mode === "vector" ? runVector : runHybrid;

// Warmup run (not counted)
process.stdout.write(`${DIM}Warming up...${RESET} `);
await runner();
console.log("done\n");

const samples: number[] = [];
for (let i = 0; i < runs; i++) {
  process.stdout.write(`Run ${String(i + 1).padStart(2)}/${runs}  `);
  const ms = await runner();
  samples.push(ms);
  const col = ms < 500 ? GREEN : ms < 1500 ? YELLOW : RED;
  console.log(`${col}${ms.toFixed(0)}ms${RESET}`);
}

const s = stats(samples);
console.log(`
${BOLD}Results (${runs} runs):${RESET}
  avg  ${s.avg.toFixed(0)}ms
  min  ${s.min.toFixed(0)}ms
  p50  ${s.p50.toFixed(0)}ms
  p95  ${s.p95.toFixed(0)}ms
  p99  ${s.p99.toFixed(0)}ms
  max  ${s.max.toFixed(0)}ms
`);
