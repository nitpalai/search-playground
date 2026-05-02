/**
 * Connect3 Search Playground — search.ts
 *
 * Usage:
 *   bun search.ts <query> [--limit N] [--mode hybrid|bm25|vector]
 *
 * Reads env from ../connect3/connect3/.env automatically.
 */

import { createClient } from "@supabase/supabase-js";
import OpenAI from "openai";
import * as fs from "fs";
import * as path from "path";

// ---------------------------------------------------------------------------
// Load env from the Connect3 project
// ---------------------------------------------------------------------------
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

const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_OR_ANON_KEY;
const OPENAI_API_KEY = env.OPENAI_API_KEY;
const VECTOR_STORES = [
  { id: env.OPENAI_USER_VECTOR_STORE_ID, label: "users" },
  { id: env.OPENAI_ORG_VECTOR_STORE_ID, label: "clubs" },
  { id: env.OPENAI_EVENTS_VECTOR_STORE_ID, label: "events" },
  ...(env.OPENAI_UNI_VECTOR_STORE_ID
    ? [{ id: env.OPENAI_UNI_VECTOR_STORE_ID, label: "uni" }]
    : []),
];

const RRF_K = 60;

// ---------------------------------------------------------------------------
// Parse CLI args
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
const limit = parseInt(getFlag("--limit", "10"), 10);
const mode = getFlag("--mode", "hybrid") as "hybrid" | "bm25" | "vector";

if (!query) {
  console.error(
    'Usage: bun search.ts "<query>" [--limit N] [--mode hybrid|bm25|vector]',
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const openai = new OpenAI({ apiKey: OPENAI_API_KEY });

// ---------------------------------------------------------------------------
// BM25 search
// ---------------------------------------------------------------------------
interface Bm25Row {
  id: string;
  result_type: string;
  name: string;
  snippet: string;
  avatar_url: string | null;
  sub_label: string | null;
  score: number;
}

async function bm25Search(
  q: string,
  resultLimit: number,
): Promise<{ rows: Bm25Row[]; ms: number }> {
  const t0 = performance.now();
  const { data, error } = await supabase.rpc("instant_search_bm25", {
    query_text: q,
    result_limit: resultLimit,
  });
  const ms = performance.now() - t0;
  if (error) {
    console.error("\x1b[31m✗ BM25 error:\x1b[0m", error.message);
    return { rows: [], ms };
  }
  return { rows: (data as Bm25Row[]) ?? [], ms };
}

// ---------------------------------------------------------------------------
// Vector search
// ---------------------------------------------------------------------------
interface VectorRow {
  id: string;
  type: string;
  score: number;
  label: string;
  content: string;
}

async function vectorSearch(
  q: string,
): Promise<{ rows: VectorRow[]; ms: number }> {
  const t0 = performance.now();
  const results = await Promise.all(
    VECTOR_STORES.map(async (store) => {
      try {
        const res = await openai.vectorStores.search(store.id, {
          query: q,
          max_num_results: 20,
          rewrite_query: true,
          ranking_options: { score_threshold: 0.3 },
        });
        return res.data
          .map((r): VectorRow | null => {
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
          .filter((x): x is VectorRow => x !== null);
      } catch (e: any) {
        console.error(
          `\x1b[31m✗ Vector error (${store.label}):\x1b[0m`,
          e.message,
        );
        return [];
      }
    }),
  );
  const ms = performance.now() - t0;
  return { rows: results.flat(), ms };
}

// ---------------------------------------------------------------------------
// RRF merge
// ---------------------------------------------------------------------------
interface MergedResult {
  id: string;
  type: string;
  name: string;
  snippet: string;
  rrfScore: number;
  bm25Score?: number;
  vectorScore?: number;
  bm25Rank?: number;
  vectorRank?: number;
}

function rrfMerge(
  bm25Rows: Bm25Row[],
  vectorRows: VectorRow[],
): MergedResult[] {
  const deduped = new Map<string, VectorRow>();
  for (const r of vectorRows) {
    const ex = deduped.get(r.id);
    if (!ex || r.score > ex.score) deduped.set(r.id, r);
  }
  const vectorRanked = [...deduped.values()].sort((a, b) => b.score - a.score);
  const bm25RankMap = new Map(bm25Rows.map((r, i) => [r.id, i]));
  const vectorRankMap = new Map(vectorRanked.map((r, i) => [r.id, i]));

  const allIds = new Set([
    ...bm25Rows.map((r) => r.id),
    ...vectorRanked.map((r) => r.id),
  ]);
  const merged: MergedResult[] = [];

  for (const id of allIds) {
    const bm25Rank = bm25RankMap.get(id);
    const vectorRank = vectorRankMap.get(id);
    const rrfScore =
      (bm25Rank !== undefined ? 1 / (RRF_K + bm25Rank) : 0) +
      (vectorRank !== undefined ? 1 / (RRF_K + vectorRank) : 0);

    const bm25Entry = bm25Rank !== undefined ? bm25Rows[bm25Rank] : undefined;
    const vecEntry = deduped.get(id);

    const rawType = vecEntry?.type ?? bm25Entry?.result_type ?? "unknown";
    const type = rawType === "event" ? "events" : rawType;

    merged.push({
      id,
      type,
      name: bm25Entry?.name ?? vecEntry?.content?.slice(0, 60) ?? id,
      snippet: bm25Entry?.snippet ?? vecEntry?.content?.slice(0, 120) ?? "",
      rrfScore,
      bm25Score: bm25Entry?.score,
      vectorScore: vecEntry?.score,
      bm25Rank,
      vectorRank,
    });
  }

  return merged.sort((a, b) => b.rrfScore - a.rrfScore);
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------
const TYPE_COLOR: Record<string, string> = {
  user: "\x1b[36m", // cyan
  organisation: "\x1b[35m", // magenta
  events: "\x1b[33m", // yellow
  event: "\x1b[33m",
  instagram_post: "\x1b[32m", // green
};
const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";

function typeTag(t: string): string {
  const col = TYPE_COLOR[t] ?? "\x1b[37m";
  return `${col}[${t.padEnd(14)}]${RESET}`;
}

function bar(score: number, width = 20): string {
  const filled = Math.round(score * width);
  return (
    "\x1b[32m" +
    "█".repeat(filled) +
    "\x1b[2m" +
    "░".repeat(width - filled) +
    RESET
  );
}

function printBm25Results(rows: Bm25Row[], topN: number) {
  console.log(`\n${BOLD}── BM25 results (top ${topN}) ──${RESET}`);
  const maxScore = rows[0]?.score ?? 1;
  rows.slice(0, topN).forEach((r, i) => {
    const norm = maxScore > 0 ? r.score / maxScore : 0;
    console.log(
      `  ${String(i + 1).padStart(2)}. ${typeTag(r.result_type)} ${BOLD}${r.name}${RESET}`,
    );
    console.log(
      `      ${bar(norm)} score=${r.score.toFixed(4)}  id=${DIM}${r.id}${RESET}`,
    );
    if (r.snippet) {
      console.log(`      ${DIM}${r.snippet.slice(0, 100)}${RESET}`);
    }
  });
}

function printVectorResults(rows: VectorRow[], topN: number) {
  const deduped = new Map<string, VectorRow>();
  for (const r of rows) {
    const ex = deduped.get(r.id);
    if (!ex || r.score > ex.score) deduped.set(r.id, r);
  }
  const ranked = [...deduped.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, topN);

  console.log(`\n${BOLD}── Vector results (top ${topN}) ──${RESET}`);
  ranked.forEach((r, i) => {
    console.log(
      `  ${String(i + 1).padStart(2)}. ${typeTag(r.type)} ${BOLD}${r.label}${RESET}  score=${r.score.toFixed(4)}  id=${DIM}${r.id}${RESET}`,
    );
    console.log(`      ${DIM}${r.content.slice(0, 100)}${RESET}`);
  });
}

function printHybridResults(merged: MergedResult[], topN: number) {
  const maxScore = merged[0]?.rrfScore ?? 1;
  console.log(`\n${BOLD}── Hybrid RRF results (top ${topN}) ──${RESET}`);
  merged.slice(0, topN).forEach((r, i) => {
    const norm = maxScore > 0 ? r.rrfScore / maxScore : 0;
    const bm25Info =
      r.bm25Rank !== undefined
        ? `bm25=#${r.bm25Rank + 1}(${r.bm25Score?.toFixed(4)})`
        : "bm25=—";
    const vecInfo =
      r.vectorRank !== undefined
        ? `vec=#${r.vectorRank + 1}(${r.vectorScore?.toFixed(4)})`
        : "vec=—";
    console.log(
      `  ${String(i + 1).padStart(2)}. ${typeTag(r.type)} ${BOLD}${r.name}${RESET}`,
    );
    console.log(
      `      ${bar(norm)} rrf=${r.rrfScore.toFixed(5)}  ${DIM}${bm25Info}  ${vecInfo}  id=${r.id}${RESET}`,
    );
    if (r.snippet) {
      console.log(`      ${DIM}${r.snippet.slice(0, 100)}${RESET}`);
    }
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
console.log(
  `\n${BOLD}Search Playground${RESET}  query=${BOLD}"${query}"${RESET}  mode=${mode}  limit=${limit}`,
);
console.log(`${DIM}Supabase: ${SUPABASE_URL}${RESET}\n`);

const bm25Limit = mode === "vector" ? 0 : limit * 4;
const totalT0 = performance.now();

if (mode === "bm25") {
  const { rows, ms } = await bm25Search(query, limit);
  printBm25Results(rows, limit);
  console.log(`\n${DIM}BM25: ${ms.toFixed(0)}ms${RESET}\n`);
} else if (mode === "vector") {
  const { rows, ms } = await vectorSearch(query);
  printVectorResults(rows, limit);
  console.log(`\n${DIM}Vector: ${ms.toFixed(0)}ms${RESET}\n`);
} else {
  // hybrid
  const [bm25Result, vectorResult] = await Promise.all([
    bm25Search(query, bm25Limit),
    vectorSearch(query),
  ]);

  const merged = rrfMerge(bm25Result.rows, vectorResult.rows);

  printBm25Results(bm25Result.rows, 5);
  printVectorResults(vectorResult.rows, 5);
  printHybridResults(merged, limit);

  const totalMs = performance.now() - totalT0;
  console.log(
    `\n${DIM}BM25: ${bm25Result.ms.toFixed(0)}ms  Vector: ${vectorResult.ms.toFixed(0)}ms  Total: ${totalMs.toFixed(0)}ms${RESET}\n`,
  );
}
