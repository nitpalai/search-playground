// ─── Core domain types for the search playground ────────────────────────────

/** Input to any search operation. */
export interface SearchQuery {
  text: string;
  limit: number;
  options?: Record<string, unknown>;
}

/**
 * A single candidate returned by a search provider.
 * All providers normalise their raw output into this shape.
 */
export interface SearchCandidate {
  id: string;
  /** Normalised type: "user" | "organisation" | "events" | "instagram_post" | etc. */
  type: string;
  name: string;
  snippet: string;
  /** Provider-specific raw relevance score (higher = better). */
  score: number;
  metadata?: Record<string, unknown>;
}

/** What a search provider returns alongside its raw candidates. */
export interface ProviderResponse {
  providerName: string;
  candidates: SearchCandidate[];
  latencyMs: number;
}

/** A result after all providers have been merged and re-ranked. */
export interface RankedResult {
  id: string;
  type: string;
  name: string;
  snippet: string;
  /** Final combined score produced by the reranker. */
  finalScore: number;
  /** Per-provider breakdown — undefined means the provider had no hit for this id. */
  providerScores: Record<string, { score: number; rank: number } | undefined>;
}

/** What the reranker produces. */
export interface RerankerOutput {
  results: RankedResult[];
  latencyMs: number;
}

/** Top-level response from SearchEngine.search(). */
export interface SearchResponse {
  query: string;
  results: RankedResult[];
  /** Latency reported by each provider (ms). */
  providerLatencies: Record<string, number>;
  rerankerLatencyMs: number;
  totalLatencyMs: number;
}
