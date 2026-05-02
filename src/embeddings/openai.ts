import OpenAI from "openai";
import type { EmbeddingProvider } from "./base.ts";

export interface OpenAIEmbeddingConfig {
  apiKey: string;
  /**
   * Model to use.  "text-embedding-3-small" is fast and cheap;
   * "text-embedding-3-large" is more capable.
   * Default: "text-embedding-3-small"
   */
  model?: string;
  /**
   * Reduced dimension output (supported by v3 models).
   * Omit to use the model's native dimensionality.
   */
  dimensions?: number;
}

const NATIVE_DIMS: Record<string, number> = {
  "text-embedding-3-small": 1536,
  "text-embedding-3-large": 3072,
  "text-embedding-ada-002": 1536,
};

/**
 * Embedding provider backed by OpenAI's /embeddings endpoint.
 *
 * Used by PgVectorProvider to vectorise queries before pgvector similarity
 * search.  The same model must have been used when indexing the documents.
 */
export class OpenAIEmbedding implements EmbeddingProvider {
  readonly name: string;
  readonly dimensions: number;

  private readonly client: OpenAI;
  private readonly model: string;
  private readonly requestedDimensions: number | undefined;

  constructor(config: OpenAIEmbeddingConfig) {
    this.client = new OpenAI({ apiKey: config.apiKey });
    this.model = config.model ?? "text-embedding-3-small";
    this.requestedDimensions = config.dimensions;
    this.dimensions = config.dimensions ?? NATIVE_DIMS[this.model] ?? 1536;
    this.name = `openai/${this.model}`;
  }

  async embed(text: string): Promise<number[]> {
    const res = await this.client.embeddings.create({
      model: this.model,
      input: text,
      ...(this.requestedDimensions
        ? { dimensions: this.requestedDimensions }
        : {}),
    });
    return res.data[0]!.embedding;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    const res = await this.client.embeddings.create({
      model: this.model,
      input: texts,
      ...(this.requestedDimensions
        ? { dimensions: this.requestedDimensions }
        : {}),
    });
    return res.data.map((d) => d.embedding);
  }
}
