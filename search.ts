/**
 * search.ts — one-shot CLI search
 *
 * Usage:
 *   bun search.ts <query> [--limit N] [--mode hybrid|bm25|vector] [--reranker rrf|linear]
 *
 * Reads env from ../connect3/connect3/.env automatically.
 */

import * as path from "path";
import { loadEnv } from "./src/lib/env.ts";
import { parseArgs, getFlag } from "./src/lib/cli.ts";
import { C, TYPE_COLOR, typeTag, scoreBar } from "./src/lib/ansi.ts";
import { SearchEngine } from "./src/engine.ts";
import { Bm25Provider } from "./src/providers/keyword/bm25.ts";
import { OpenAIVectorProvider } from "./src/providers/vector/openai.ts";
import { RRFReranker } from "./src/rerankers/rrf.ts";
import { LinearCombinationReranker } from "./src/rerankers/linear.ts";
import type { RankedResult } from "./src/types.ts";

// ─── Config ───────────────────────────────────────────────────────────────────

const ENV_PATH = path.resolve(import.meta.dir, "../connect3/connect3/.env");
const env = loadEnv(ENV_PATH);

const { positional, flags } = parseArgs(process.argv.slice(2));
const query = positional.join(" ").trim();
const limit = parseInt(getFlag(flags, "--limit", "10"), 10);
const mode = getFlag(flags, "--mode", "hybrid");
const rerankerName = getFlag(flags, "--reranker", "rrf");

if (!query) {
  console.error(
    'Usage: bun search.ts "<query>" [--limit N] [--mode hybrid|bm25|vector] [--reranker rrf|linear]',
  );
  process.exit(1);
}

// ─── Wire up providers ────────────────────────────────────────────────────────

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

// ─── Run ──────────────────────────────────────────────────────────────────────

console.log(
  `\n${C.bold}Search Playground${C.reset}  query=${C.bold}"${query}"${C.reset}  mode=${mode}  limit=${limit}  reranker=${reranker.name}`,
);
console.log(`${C.dim}Supabase: ${env["NEXT_PUBLIC_SUPABASE_URL"]}${C.reset}\n`);

const response = await engine.search({ text: query, limit });

// ─── Render ───────────────────────────────────────────────────────────────────

for (const [name, ms] of Object.entries(response.providerLatencies)) {
  console.log(`  ${C.dim}${name}: ${ms.toFixed(0)}ms${C.reset}`);
}

const maxScore = response.results[0]?.finalScore ?? 1;

console.log(
  `\n${C.bold}── Results (top ${response.results.length}) ──${C.reset}`,
);

response.results.forEach((r: RankedResult, i: number) => {
  const norm = maxScore > 0 ? r.finalScore / maxScore : 0;
  const col = TYPE_COLOR[r.type] ?? C.white;
  const providerInfo = Object.entries(r.providerScores)
    .map(([pName, s]) =>
      s ? `${pName}=#${s.rank + 1}(${s.score.toFixed(4)})` : `${pName}=—`,
    )
    .join("  ");

  console.log(
    `  ${String(i + 1).padStart(2)}. ${typeTag(r.type)} ${col}${C.bold}${r.name}${C.reset}`,
  );
  console.log(
    `      ${scoreBar(norm)} final=${r.finalScore.toFixed(5)}  ${C.dim}${providerInfo}  id=${r.id}${C.reset}`,
  );
  if (r.snippet) {
    console.log(`      ${C.dim}${r.snippet.slice(0, 100)}${C.reset}`);
  }
});

console.log(
  `\n${C.dim}Total: ${response.totalLatencyMs.toFixed(0)}ms  Reranker: ${response.rerankerLatencyMs.toFixed(1)}ms${C.reset}\n`,
);
