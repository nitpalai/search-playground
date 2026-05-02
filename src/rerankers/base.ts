import type { ProviderResponse, RerankerOutput } from "../types.ts";

export interface RerankerInput {
  query: string;
  responses: ProviderResponse[];
}

/**
 * Interface every reranker must satisfy.
 *
 * Implement this to add a new merging/ranking strategy (RRF, linear
 * combination, cross-encoder, LLM-based, etc.).
 */
export interface Reranker {
  /** Unique name used for logging and CLI flags. */
  readonly name: string;

  /**
   * Merge and re-rank candidates from all providers.
   * Async to allow implementations that call external re-ranking APIs.
   */
  rerank(input: RerankerInput): Promise<RerankerOutput>;
}
