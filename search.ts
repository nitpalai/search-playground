/**
 * search.ts — one-shot CLI search
 *
 * Usage:
 *   bun search.ts <query> [--limit N] [--mode hybrid|bm25|fastembed|vector|pgvector] [--vector openai|pgvector|off] [--keyword bm25|fastembed] [--reranker rrf|linear|cross-encoder] [--hyde]
 *
 *  --mode pgvector            shorthand for --vector pgvector
 *  --vector openai|pgvector|off  choose vector backend (overrides --mode)
 *  --keyword bm25|fastembed   choose keyword backend (overrides --mode)
 *  --hyde                     enable HyDE query rewriting (pgvector only)
 *  --reranker cross-encoder   LLM-based reranking after retrieval
 */

import { parseArgs, getFlag } from "./src/lib/cli.ts";
import { C, TYPE_COLOR, typeTag, scoreBar } from "./src/lib/ansi.ts";
import { SearchEngine } from "./src/engine.ts";
import { Bm25Provider } from "./src/providers/keyword/bm25.ts";
import { FastEmbedBm25Provider } from "./src/providers/keyword/fastembed.ts";
import { OpenAIVectorProvider } from "./src/providers/vector/openai.ts";
import { PgVectorProvider } from "./src/providers/vector/pgvector.ts";
import { OpenAIEmbedding } from "./src/embeddings/openai.ts";
import { RRFReranker } from "./src/rerankers/rrf.ts";
import { LinearCombinationReranker } from "./src/rerankers/linear.ts";
import { CrossEncoderReranker } from "./src/rerankers/crossencoder.ts";
import type { SearchProvider } from "./src/providers/base.ts";
import type { RankedResult } from "./src/types.ts";

// ─── Config ───────────────────────────────────────────────────────────────────

const env = process.env;

const { positional, flags } = parseArgs(process.argv.slice(2));
const query = positional.join(" ").trim();
const limit = parseInt(getFlag(flags, "--limit", "10"), 10);
const mode = getFlag(flags, "--mode", "hybrid");

// --keyword bm25|fastembed  overrides --mode for the keyword backend
const keywordFlag = flags.get("--keyword"); // "bm25" | "fastembed" | undefined
const keywordBackend: "bm25" | "fastembed" =
  keywordFlag === "fastembed" || mode === "fastembed"
    ? "fastembed"
    : "bm25";

const rerankerName = getFlag(flags, "--reranker", "rrf");
const hyde = process.argv.includes("--hyde");

// --vector openai|pgvector|off  overrides --mode for the vector backend
const vectorFlag = flags.get("--vector"); // "openai" | "pgvector" | "off" | undefined
const vectorBackend: "openai" | "pgvector" | false =
  vectorFlag === "off"
    ? false
    : vectorFlag === "pgvector" || mode === "pgvector"
      ? "pgvector"
      : vectorFlag === "openai"
        ? "openai"
        : mode === "vector" || mode === "hybrid"
          ? "openai"
          : false;

if (!query) {
  console.error(
    'Usage: bun search.ts "<query>" [--limit N] [--mode hybrid|bm25|fastembed|vector|pgvector] [--vector openai|pgvector|off] [--keyword bm25|fastembed] [--reranker rrf|linear|cross-encoder] [--hyde]',
  );
  process.exit(1);
}

// ─── Wire up providers ────────────────────────────────────────────────────────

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
  rewriteQuery: hyde,
  openaiApiKey: hyde ? env["OPENAI_API_KEY"]! : undefined,
});

const vectorProvider =
  vectorBackend === "pgvector"
    ? pgvector
    : vectorBackend === "openai"
      ? openaiVector
      : null;

const providers = (() => {
  const kw = keywordBackend === "fastembed" ? fastembed : bm25;

  // keyword-only modes
  if (mode === "bm25" || mode === "fastembed") return [kw] as SearchProvider[];
  // vector-only modes
  if (mode === "vector" || mode === "pgvector") {
    return (vectorProvider ? [vectorProvider] : [kw]) as SearchProvider[];
  }
  // hybrid: bm25 + whatever vector backend is active
  const list: SearchProvider[] = [kw];
  if (vectorProvider) list.push(vectorProvider);
  return list;
})();

const reranker =
  rerankerName === "linear"
    ? new LinearCombinationReranker()
    : rerankerName === "cross-encoder"
      ? new CrossEncoderReranker({ apiKey: env["OPENAI_API_KEY"]! })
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
