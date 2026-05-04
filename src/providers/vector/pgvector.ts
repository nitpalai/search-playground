import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import OpenAI from "openai";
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
  /**
   * HyDE query rewriting: before embedding the query, ask an LLM to generate
   * a short hypothetical document that would match the query.  The hypothetical
   * document is then embedded instead of the raw query text, which typically
   * produces a vector much closer to real stored documents.
   *
   * Requires `openaiApiKey`.  Default: false.
   */
  rewriteQuery?: boolean;
  /** OpenAI API key used for query rewriting.  Required when rewriteQuery is true. */
  openaiApiKey?: string;
  /**
   * Chat model used for HyDE rewriting.
   * Default: "gpt-4o-mini"  (fast and cheap for this task).
   */
  rewriteModel?: string;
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
  private readonly rewriteQuery: boolean;
  private readonly openai: OpenAI | null;
  private readonly rewriteModel: string;

  constructor(config: PgVectorConfig) {
    this.client = createClient(config.supabaseUrl, config.supabaseKey);
    this.embeddingProvider = config.embeddingProvider;
    this.rpcName = config.rpcName ?? "vector_search";
    this.matchThreshold = config.matchThreshold ?? 0.3;
    this.matchCount = config.matchCount ?? 20;
    this.rewriteQuery = config.rewriteQuery ?? false;
    this.rewriteModel = config.rewriteModel ?? "gpt-4o-mini";

    if (this.rewriteQuery) {
      if (!config.openaiApiKey) {
        throw new Error(
          "PgVectorProvider: openaiApiKey is required when rewriteQuery is true",
        );
      }
      this.openai = new OpenAI({ apiKey: config.openaiApiKey });
    } else {
      this.openai = null;
    }

    this.name = `pgvector(${config.embeddingProvider.name})${this.rewriteQuery ? "+hyde" : ""}`;
  }

  /**
   * HyDE — generate a hypothetical document that would answer the query,
   * then embed that instead of the raw query.  The resulting vector sits
   * much closer to real stored documents in embedding space.
   *
   * If the LLM call exceeds 3 s the original query is returned so search
   * latency is never blocked.
   */
  private async hydeRewrite(query: string): Promise<string> {
    const trimmed = query.trim();
    const TIMEOUT_MS = 3000;

    const timeout = new Promise<string>((resolve) =>
      setTimeout(() => resolve(trimmed), TIMEOUT_MS),
    );

    const rewrite = this.openai!.responses.create({
      model: this.rewriteModel,
      instructions: [
        "You are a semantic search assistant for a university social platform.",
        "The search corpus contains student profiles, clubs/organisations, and events.",
        "Your job: given a user's search query, produce ONE short passage (2-4 sentences)",
        "that reads like an ideal matching document from that corpus.",
        "Use concrete nouns — names, roles, club types, event activities.",
        "If the query is a single word, a greeting, a test string, or otherwise too vague",
        "to expand into a meaningful passage, respond with the query verbatim and nothing else.",
        "Never add preamble, commentary, or meta-text.",
      ].join(" "),
      input: trimmed,
      max_output_tokens: 150,
      temperature: 0,
    })
      .then((r) => r.output_text?.trim() || trimmed)
      .catch(() => trimmed);

    return Promise.race([rewrite, timeout]);
  }

  async search({ text, options }: SearchQuery): Promise<ProviderResponse> {
    const t0 = performance.now();

    const queryText = this.rewriteQuery ? await this.hydeRewrite(text) : text;
    const embedding = await this.embeddingProvider.embed(queryText);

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
