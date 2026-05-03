import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { OpenAIEmbedding } from "../embeddings/openai.ts";
import type { Chunk } from "./types.ts";
import { chunkProfile } from "./chunkers/profile.ts";
import { chunkEvent, type EventBundle } from "./chunkers/event.ts";
import { chunkInstagramPost } from "./chunkers/instagram.ts";
import type {
  ProfileRow,
  EventRow,
  EventVenueRow,
  EventTicketTierRow,
  EventSectionRow,
  EventHostRow,
  InstagramPostRow,
} from "./types.ts";

// ─── Embedding model ──────────────────────────────────────────────────────────

const EMBED_MODEL = "text-embedding-3-small";
const EMBED_DIMS = 1536;
const BATCH_SIZE = 100; // OpenAI max is 2048 but keep batches small for stability

// ─── Pipeline ─────────────────────────────────────────────────────────────────

export interface PipelineOptions {
  supabaseUrl: string;
  supabaseKey: string;
  openaiApiKey: string;
  /** Re-embed a specific entity UUID instead of fetching all. */
  entityId?: string;
  /** Restrict to a single entity type.  Defaults to all three. */
  entityType?: "profile" | "event" | "instagram_post";
  /** Print chunks but skip embedding + upsert. */
  dryRun?: boolean;
  /** Batch size for embedding API calls.  Default: 100. */
  batchSize?: number;
}

export interface PipelineResult {
  chunksTotal: number;
  chunksEmbedded: number;
  upserted: number;
  errors: string[];
  elapsedMs: number;
}

export async function runEmbeddingPipeline(
  opts: PipelineOptions,
): Promise<PipelineResult> {
  const t0 = performance.now();
  const errors: string[] = [];

  const db = createClient(opts.supabaseUrl, opts.supabaseKey);
  const embedder = new OpenAIEmbedding({
    apiKey: opts.openaiApiKey,
    model: EMBED_MODEL,
    dimensions: EMBED_DIMS,
  });

  const batchSize = opts.batchSize ?? BATCH_SIZE;
  const types: Array<"profile" | "event" | "instagram_post"> = opts.entityType
    ? [opts.entityType]
    : ["profile", "event", "instagram_post"];

  let allChunks: Chunk[] = [];

  for (const type of types) {
    try {
      const chunks = await fetchAndChunk(db, type, opts.entityId);
      allChunks = allChunks.concat(chunks);
    } catch (e) {
      errors.push(
        `Fetch ${type}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  if (opts.dryRun) {
    printDryRun(allChunks);
    return {
      chunksTotal: allChunks.length,
      chunksEmbedded: 0,
      upserted: 0,
      errors,
      elapsedMs: performance.now() - t0,
    };
  }

  // ── Embed in batches ──────────────────────────────────────────────────────

  let upserted = 0;
  let chunksEmbedded = 0;

  for (let i = 0; i < allChunks.length; i += batchSize) {
    const batch = allChunks.slice(i, i + batchSize);
    const texts = batch.map((c) => c.text);

    let embeddings: number[][];
    try {
      embeddings = await embedBatch(embedder, texts);
    } catch (e) {
      errors.push(
        `Embed batch ${i}–${i + batch.length - 1}: ${e instanceof Error ? e.message : String(e)}`,
      );
      continue;
    }

    chunksEmbedded += batch.length;

    // ── Upsert batch ────────────────────────────────────────────────────────
    const rows = batch.map((chunk, j) => ({
      entity_type: chunk.entityType,
      entity_id: chunk.entityId,
      chunk_type: chunk.chunkType,
      chunk_index: chunk.chunkIndex,
      title: chunk.title,
      chunk_text: chunk.text,
      embedding: `[${embeddings[j]!.join(",")}]`,
      metadata: chunk.metadata ?? {},
    }));

    const { error, count } = await db.from("search_embeddings").upsert(rows, {
      onConflict: "entity_id,chunk_type,chunk_index",
      count: "exact",
    });

    if (error) {
      errors.push(`Upsert batch ${i}: ${error.message}`);
    } else {
      upserted += count ?? rows.length;
    }

    const progress = Math.round(((i + batch.length) / allChunks.length) * 100);
    process.stdout.write(
      `\r  ${progress}%  embedded ${chunksEmbedded}/${allChunks.length} chunks…`,
    );
  }

  process.stdout.write("\n");

  return {
    chunksTotal: allChunks.length,
    chunksEmbedded,
    upserted,
    errors,
    elapsedMs: performance.now() - t0,
  };
}

// ─── Fetch + chunk per entity type ───────────────────────────────────────────

async function fetchAndChunk(
  db: SupabaseClient,
  type: "profile" | "event" | "instagram_post",
  entityId?: string,
): Promise<Chunk[]> {
  switch (type) {
    case "profile":
      return fetchProfiles(db, entityId);
    case "event":
      return fetchEvents(db, entityId);
    case "instagram_post":
      return fetchInstagramPosts(db, entityId);
  }
}

async function fetchProfiles(
  db: SupabaseClient,
  id?: string,
): Promise<Chunk[]> {
  let q = db.from("profiles").select("*");
  if (id) q = q.eq("id", id);
  const { data, error } = await q;
  if (error) throw new Error(error.message);

  return (data as ProfileRow[]).flatMap((row) => chunkProfile(row));
}

async function fetchEvents(db: SupabaseClient, id?: string): Promise<Chunk[]> {
  let eq = db.from("events").select("*");
  if (id) eq = eq.eq("id", id);
  const { data: events, error } = await eq;
  if (error) throw new Error(error.message);

  const chunks: Chunk[] = [];

  for (const event of events as EventRow[]) {
    // Fetch all related rows in parallel
    const [venues, tiers, sections, hosts] = await Promise.all([
      db
        .from("event_venues")
        .select("*")
        .eq("event_id", event.id)
        .then((r) => (r.data ?? []) as EventVenueRow[]),
      db
        .from("event_ticket_tiers")
        .select("*")
        .eq("event_id", event.id)
        .then((r) => (r.data ?? []) as EventTicketTierRow[]),
      db
        .from("event_sections")
        .select("*")
        .eq("event_id", event.id)
        .order("display_order")
        .then((r) => (r.data ?? []) as EventSectionRow[]),
      db
        .from("event_hosts")
        .select("*")
        .eq("event_id", event.id)
        .then((r) => (r.data ?? []) as EventHostRow[]),
    ]);

    const bundle: EventBundle = {
      event,
      venues,
      ticketTiers: tiers,
      sections,
      hosts,
    };
    chunks.push(...chunkEvent(bundle));
  }

  return chunks;
}

async function fetchInstagramPosts(
  db: SupabaseClient,
  id?: string,
): Promise<Chunk[]> {
  // Build slug → display name map via instagram_club_fetches → profiles
  const { data: fetches } = await db
    .from("instagram_club_fetches")
    .select("instagram_slug, profiles(full_name, username)");

  const slugToName = new Map<string, string>();
  for (const f of (fetches ?? []) as Array<{
    instagram_slug: string;
    profiles: { full_name?: string; username?: string } | null;
  }>) {
    const name = f.profiles?.full_name ?? f.profiles?.username;
    if (name) slugToName.set(f.instagram_slug, name);
  }

  let q = db
    .from("instagram_posts")
    .select(
      "id, posted_by, caption, timestamp, location, images, collaborators",
    );
  if (id) q = q.eq("id", id);
  const { data, error } = await q;
  if (error) throw new Error(error.message);

  return (data as InstagramPostRow[]).flatMap((row) => {
    const ownerName = row.posted_by ? slugToName.get(row.posted_by) : undefined;
    return chunkInstagramPost(row, ownerName);
  });
}

// ─── Batch embedding helper ───────────────────────────────────────────────────

async function embedBatch(
  embedder: OpenAIEmbedding,
  texts: string[],
): Promise<number[][]> {
  // OpenAI embeddings.create accepts an array directly
  return Promise.all(texts.map((t) => embedder.embed(t)));
}

// ─── Dry-run printer ─────────────────────────────────────────────────────────

function printDryRun(chunks: Chunk[]): void {
  const C = {
    dim: "\x1b[2m",
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    cyan: "\x1b[36m",
  };
  console.log(`\n${C.bold}Dry run — ${chunks.length} chunks${C.reset}\n`);

  for (const c of chunks) {
    console.log(
      `${C.cyan}[${c.entityType}]${C.reset} ${C.bold}${c.title}${C.reset}  ` +
        `${C.dim}${c.chunkType}[${c.chunkIndex}]${C.reset}`,
    );
    // Print first 3 lines of the chunk text
    const preview = c.text.split("\n").slice(0, 3).join(" ↩ ");
    console.log(`  ${C.dim}${preview}${C.reset}\n`);
  }
}
