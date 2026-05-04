/**
 * bench.ts — latency benchmark
 *
 * Runs a query N times and reports min/avg/p50/p95/p99/max latencies.
 *
 * Usage:
 *   bun bench.ts <query> [--runs N] [--mode hybrid|bm25|fastembed|vector] [--reranker rrf|linear]
 */

import { parseArgs, getFlag } from "./src/lib/cli.ts";
import { C, latencyColor } from "./src/lib/ansi.ts";
import { computeStats } from "./src/lib/stats.ts";
import { SearchEngine } from "./src/engine.ts";
import { Bm25Provider } from "./src/providers/keyword/bm25.ts";
import { FastEmbedBm25Provider } from "./src/providers/keyword/fastembed.ts";
import { OpenAIVectorProvider } from "./src/providers/vector/openai.ts";
import { RRFReranker } from "./src/rerankers/rrf.ts";
import { LinearCombinationReranker } from "./src/rerankers/linear.ts";

// ─── Config ───────────────────────────────────────────────────────────────────

const env = process.env;

const { positional, flags } = parseArgs(process.argv.slice(2));
const query = positional.join(" ").trim();
const runs = parseInt(getFlag(flags, "--runs", "5"), 10);
const mode = getFlag(flags, "--mode", "hybrid");
const rerankerName = getFlag(flags, "--reranker", "rrf");

if (!query) {
  console.error(
    'Usage: bun bench.ts "<query>" [--runs N] [--mode hybrid|bm25|vector] [--reranker rrf|linear]',
  );
  process.exit(1);
}

// ─── Wire up engine ───────────────────────────────────────────────────────────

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

const providers =
  mode === "bm25"
    ? [bm25]
    : mode === "fastembed"
      ? [fastembed]
      : mode === "vector"
        ? [openaiVector]
        : [bm25, openaiVector];

const reranker =
  rerankerName === "linear"
    ? new LinearCombinationReranker()
    : new RRFReranker();

const engine = new SearchEngine({ providers, reranker });

// ─── Run ──────────────────────────────────────────────────────────────────────

console.log(
  `\n${C.bold}Search Benchmark${C.reset}  query=${C.bold}"${query}"${C.reset}  mode=${mode}  runs=${runs}  reranker=${reranker.name}\n`,
);

// Warmup (not counted)
process.stdout.write(`${C.dim}Warming up...${C.reset} `);
await engine.search({ text: query, limit: 10 });
console.log("done\n");

const samples: number[] = [];

for (let i = 0; i < runs; i++) {
  process.stdout.write(`Run ${String(i + 1).padStart(2)}/${runs}  `);
  const res = await engine.search({ text: query, limit: 10 });
  const ms = res.totalLatencyMs;
  samples.push(ms);
  const col = latencyColor(ms);
  console.log(`${col}${ms.toFixed(0)}ms${C.reset}`);
}

const s = computeStats(samples);

console.log(`
${C.bold}Results (${runs} runs):${C.reset}
  avg  ${s.avg.toFixed(0)}ms
  min  ${s.min.toFixed(0)}ms
  p50  ${s.p50.toFixed(0)}ms
  p95  ${s.p95.toFixed(0)}ms
  p99  ${s.p99.toFixed(0)}ms
  max  ${s.max.toFixed(0)}ms
`);
