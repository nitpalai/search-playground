/**
 * Interface every embedding provider must satisfy.
 *
 * Implement this to swap the embedding model used by PgVectorProvider
 * (or any other provider that needs dense vector representations).
 *
 * Examples:
 *   - OpenAIEmbedding  (text-embedding-3-small / large)
 *   - OllamaEmbedding  (local models via Ollama)
 *   - TransformersEmbedding  (local HF models via @xenova/transformers)
 */
export interface EmbeddingProvider {
  /** Human-readable name, included in provider logs and PgVectorProvider.name. */
  readonly name: string;
  /** Output vector dimensionality. */
  readonly dimensions: number;

  /** Embed a single string. */
  embed(text: string): Promise<number[]>;
  /** Embed multiple strings in one API call where possible (batch-optimised). */
  embedBatch(texts: string[]): Promise<number[][]>;
}
