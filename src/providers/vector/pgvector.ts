import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { SearchProvider } from "../base.ts";
import type { SearchQuery, ProviderResponse } from "../../types.ts";
import type { EmbeddingProvider } from "../../embeddings/base.ts";

export interface PgVectorConfig {
  supabaseUrl: string;
  supabaseKey: string;
  /** Embedding model used to vectorise the query before similarity search. */
  embeddingProvider: EmbeddingProvider;
  /**
   * Name of the Supabase RPC function that accepts a query_embedding vector.
   * Expected signature:
   *   vector_search(query_embedding vector, match_threshold float, match_count int)
   *   returns table(id text, type text, name text, snippet text, similarity float)
   * Default: "vector_search"
   */
  rpcName?: string;
  matchThreshold?: number;
  matchCount?: number;
}

interface VectorRow {
  id: string;
  type: string;
  name: string;
  snippet: string;
  similarity: number;
}

/**
 * Vector similarity search using pgvector stored in Supabase/Postgres.
 *
 * The query is first converted to an embedding via the configured
 * EmbeddingProvider, then the embedding is passed to a Postgres RPC that
 * performs a nearest-neighbour search using the `<=>` cosine distance
 * operator on a stored `vector` column.
 *
 * Swap out the EmbeddingProvider (OpenAI, local model, etc.) independently
 * of this retrieval strategy.
 */
export class PgVectorProvider implements SearchProvider {
  readonly name: string;

  private readonly client: SupabaseClient;
  private readonly embeddingProvider: EmbeddingProvider;
  private readonly rpcName: string;
  private readonly matchThreshold: number;
  private readonly matchCount: number;

  constructor(config: PgVectorConfig) {
    this.client = createClient(config.supabaseUrl, config.supabaseKey);
    this.embeddingProvider = config.embeddingProvider;
    this.rpcName = config.rpcName ?? "vector_search";
    this.matchThreshold = config.matchThreshold ?? 0.3;
    this.matchCount = config.matchCount ?? 20;
    this.name = `pgvector(${config.embeddingProvider.name})`;
  }

  async search({ text }: SearchQuery): Promise<ProviderResponse> {
    const t0 = performance.now();

    const embedding = await this.embeddingProvider.embed(text);

    const { data, error } = await this.client.rpc(this.rpcName, {
      query_embedding: embedding,
      match_threshold: this.matchThreshold,
      match_count: this.matchCount,
    });

    const latencyMs = performance.now() - t0;

    if (error) {
      console.error(`\x1b[31m✗ PgVector error:\x1b[0m`, error.message);
      return { providerName: this.name, candidates: [], latencyMs };
    }

    const rows = (data as VectorRow[]) ?? [];

    return {
      providerName: this.name,
      latencyMs,
      candidates: rows.map((r) => ({
        id: r.id,
        type: r.type === "event" ? "events" : r.type,
        name: r.name,
        snippet: r.snippet ?? "",
        score: r.similarity,
      })),
    };
  }
}
