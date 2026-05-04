import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { SearchProvider } from "../base.ts";
import type { SearchQuery, ProviderResponse } from "../../types.ts";

export interface FastEmbedBm25Config {
  supabaseUrl: string;

  supabaseKey: string;
  /** Name of the Supabase RPC function. Default: "fastembed_bm25_search". */
  rpcName?: string;
  /**
   * fetch `limit × candidateMultiplier` rows from Postgres (capped at 20).
   * Default: 4.
   */
  candidateMultiplier?: number;
}

interface Bm25Row {
  id: string;
  result_type: string;
  name: string;
  snippet: string;
  avatar_url: string | null;
  sub_label: string | null;
  score: number;
}

/**
 * Alternative keyword search provider using FastEmbed-optimized BM25.
 * This typically refers to a sparse-vector or optimized full-text search implementation
 * called via a Supabase RPC.
 */
export class FastEmbedBm25Provider implements SearchProvider {
  readonly name = "fastembed-bm25";

  private readonly client: SupabaseClient;
  private readonly rpcName: string;
  private readonly candidateMultiplier: number;

  constructor(config: FastEmbedBm25Config) {
    this.client = createClient(config.supabaseUrl, config.supabaseKey);
    this.rpcName = config.rpcName ?? "fastembed_bm25_search";
    this.candidateMultiplier = config.candidateMultiplier ?? 4;
  }

  async search({ text, limit }: SearchQuery): Promise<ProviderResponse> {
    const t0 = performance.now();
    const resultLimit = Math.min(limit * this.candidateMultiplier, 20);

    const { data, error } = await this.client.rpc(this.rpcName, {
      query_text: text,
      result_limit: resultLimit,
    });

    const latencyMs = performance.now() - t0;

    if (error) {
      console.error(`\x1b[31m✗ FastEmbed BM25 error:\x1b[0m`, error.message);
      return { providerName: this.name, candidates: [], latencyMs };
    }

    const rows = (data as Bm25Row[]) ?? [];

    return {
      providerName: this.name,
      latencyMs,
      candidates: rows.map((r) => ({
        id: r.id,
        type: r.result_type === "event" ? "events" : r.result_type,
        name: r.name,
        snippet: r.snippet ?? "",
        score: r.score,
        metadata: {
          avatarUrl: r.avatar_url,
          subLabel: r.sub_label,
        },
      })),
    };
  }
}
