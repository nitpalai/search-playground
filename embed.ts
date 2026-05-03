/**
 * embed.ts — Embedding pipeline CLI
 *
 * Usage:
 *   bun embed.ts                             # embed everything
 *   bun embed.ts --entity event              # embed all events
 *   bun embed.ts --entity profile --id <uuid>  # single entity
 *   bun embed.ts --entity instagram_post
 *   bun embed.ts --dry-run                   # print chunks, no API calls
 *   bun embed.ts --batch-size 50             # override batch size
 */

import { runEmbeddingPipeline } from "./src/embed/pipeline.ts";
import { parseArgs } from "./src/lib/cli.ts";

const C = {
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  bgBlue: "\x1b[44m",
};

// ─── Env ──────────────────────────────────────────────────────────────────────

const supabaseUrl = process.env["NEXT_PUBLIC_SUPABASE_URL"];
const supabaseKey =
  process.env["SUPABASE_SECRET_KEY"] ??
  process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_OR_ANON_KEY"];
const openaiApiKey = process.env["OPENAI_API_KEY"];

if (!supabaseUrl || !supabaseKey || !openaiApiKey) {
  console.error(`${C.red}✗ Missing required env vars:${C.reset}`);
  if (!supabaseUrl) console.error("  NEXT_PUBLIC_SUPABASE_URL");
  if (!supabaseKey) console.error("  SUPABASE_SECRET_KEY");
  if (!openaiApiKey) console.error("  OPENAI_API_KEY");
  process.exit(1);
}

// ─── Args ─────────────────────────────────────────────────────────────────────

const { flags, positional: _positional } = parseArgs(process.argv.slice(2));
const entityArg = flags.get("entity") as
  | "profile"
  | "event"
  | "instagram_post"
  | undefined;
const idArg = flags.get("id");
const batchSizeArg = flags.get("batch-size");
const dryRun = process.argv.includes("--dry-run");

const validTypes = ["profile", "event", "instagram_post"] as const;
if (
  entityArg &&
  !validTypes.includes(entityArg as (typeof validTypes)[number])
) {
  console.error(
    `${C.red}✗ --entity must be one of: ${validTypes.join(", ")}${C.reset}`,
  );
  process.exit(1);
}

// ─── Header ───────────────────────────────────────────────────────────────────

console.log(
  `\n  ${C.bgBlue}${C.bold}  Connect3 Embedding Pipeline  ${C.reset}\n`,
);
console.log(`  ${C.dim}model:${C.reset} text-embedding-3-small (1536d)`);
console.log(`  ${C.dim}entity:${C.reset} ${entityArg ?? "all"}`);
if (idArg) console.log(`  ${C.dim}id:${C.reset} ${idArg}`);
if (dryRun)
  console.log(
    `  ${C.yellow}dry-run mode — no API calls or DB writes${C.reset}`,
  );
console.log();

// ─── Run ──────────────────────────────────────────────────────────────────────

const result = await runEmbeddingPipeline({
  supabaseUrl,
  supabaseKey,
  openaiApiKey,
  entityType: entityArg,
  entityId: idArg,
  dryRun,
  batchSize: batchSizeArg ? parseInt(batchSizeArg, 10) : undefined,
});

// ─── Summary ──────────────────────────────────────────────────────────────────

const elapsed = (result.elapsedMs / 1000).toFixed(1);

console.log(`\n  ${C.bold}Done in ${elapsed}s${C.reset}`);
console.log(`  ${C.dim}chunks total:${C.reset}    ${result.chunksTotal}`);
if (!dryRun) {
  console.log(`  ${C.dim}chunks embedded:${C.reset} ${result.chunksEmbedded}`);
  console.log(`  ${C.dim}rows upserted:${C.reset}   ${result.upserted}`);
}
if (result.errors.length > 0) {
  console.log(`\n  ${C.red}${result.errors.length} error(s):${C.reset}`);
  for (const e of result.errors) console.log(`  ${C.dim}✗ ${e}${C.reset}`);
  process.exit(1);
}
console.log();
