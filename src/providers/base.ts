import type { SearchQuery, ProviderResponse } from "../types.ts";

/**
 * Common interface every search provider must satisfy.
 *
 * Implement this to add a new retrieval strategy (BM25, pgvector, Typesense,
 * Elasticsearch, etc.).  The SearchEngine calls all registered providers in
 * parallel and feeds their ProviderResponses to the configured Reranker.
 */
export interface SearchProvider {
  /** Unique name used for logging, config, and providerScores keys. */
  readonly name: string;

  /**
   * Execute a search and return normalised candidates.
   * Must always resolve (catch internal errors and return empty candidates
   * rather than rejecting) so one failing provider never kills the pipeline.
   */
  search(query: SearchQuery): Promise<ProviderResponse>;
}
