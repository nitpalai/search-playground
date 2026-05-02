import type { SearchQuery, SearchResponse, ProviderResponse } from "./types.ts";
import type { SearchProvider } from "./providers/base.ts";
import type { Reranker } from "./rerankers/base.ts";

export interface SearchEngineConfig {
  /**
   * One or more retrieval providers.  All providers are queried in parallel.
   * Results are merged by the reranker.
   */
  providers: SearchProvider[];
  /** Strategy used to merge and rank multi-provider results. */
  reranker: Reranker;
}

/**
 * Orchestrates the full search pipeline:
 *   1. Fan out to all configured providers in parallel.
 *   2. Feed all ProviderResponses to the Reranker.
 *   3. Return a unified SearchResponse with per-provider latencies.
 *
 * To add a new retrieval strategy: implement SearchProvider and pass it here.
 * To change ranking:              implement Reranker and pass it here.
 */
export class SearchEngine {
  private readonly providers: SearchProvider[];
  private readonly reranker: Reranker;

  constructor(config: SearchEngineConfig) {
    if (config.providers.length === 0) {
      throw new Error("SearchEngine requires at least one provider.");
    }
    this.providers = config.providers;
    this.reranker = config.reranker;
  }

  async search(query: SearchQuery): Promise<SearchResponse> {
    const t0 = performance.now();

    const responses: ProviderResponse[] = await Promise.all(
      this.providers.map((p) => p.search(query)),
    );

    const providerLatencies = Object.fromEntries(
      responses.map((r) => [r.providerName, r.latencyMs]),
    );

    const rerankerOut = await this.reranker.rerank({
      query: query.text,
      responses,
    });

    return {
      query: query.text,
      results: rerankerOut.results.slice(0, query.limit),
      providerLatencies,
      rerankerLatencyMs: rerankerOut.latencyMs,
      totalLatencyMs: performance.now() - t0,
    };
  }
}
