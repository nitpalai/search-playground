import OpenAI from "openai";
import type { SearchProvider } from "../base.ts";
import type { SearchQuery, ProviderResponse } from "../../types.ts";

export interface VectorStoreRef {
  id: string;
  label: string;
}

export interface OpenAIVectorConfig {
  apiKey: string;
  stores: VectorStoreRef[];
  maxNumResults?: number;
  scoreThreshold?: number;
  rewriteQuery?: boolean;
}

/**
 * Vector search backed by OpenAI's hosted vector stores.
 * Fans out to all configured stores in parallel and merges results.
 */
export class OpenAIVectorProvider implements SearchProvider {
  readonly name = "openai-vector";

  private readonly client: OpenAI;
  private readonly stores: VectorStoreRef[];
  private readonly maxNumResults: number;
  private readonly scoreThreshold: number;
  private readonly rewriteQuery: boolean;

  constructor(config: OpenAIVectorConfig) {
    this.client = new OpenAI({ apiKey: config.apiKey });
    this.stores = config.stores;
    this.maxNumResults = config.maxNumResults ?? 20;
    this.scoreThreshold = config.scoreThreshold ?? 0.3;
    this.rewriteQuery = config.rewriteQuery ?? true;
  }

  async search({ text }: SearchQuery): Promise<ProviderResponse> {
    const t0 = performance.now();

    const perStore = await Promise.all(
      this.stores.map(async (store) => {
        try {
          const res = await this.client.vectorStores.search(store.id, {
            query: text,
            max_num_results: this.maxNumResults,
            rewrite_query: this.rewriteQuery,
            ranking_options: { score_threshold: this.scoreThreshold },
          });

          return res.data
            .map((r) => {
              if (!r.attributes) return null;
              const rawType = r.attributes["type"] as string | undefined;
              const type = !rawType || rawType === "event" ? "events" : rawType;
              return {
                id: r.attributes["id"] as string,
                type,
                name:
                  (r.attributes["name"] as string | undefined) ??
                  r.content
                    .map((c) => c.text)
                    .join(" ")
                    .slice(0, 60),
                snippet: r.content
                  .map((c) => c.text)
                  .join(" ")
                  .slice(0, 120),
                score: r.score,
                metadata: { store: store.label },
              };
            })
            .filter((x): x is NonNullable<typeof x> => x !== null);
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          console.error(
            `\x1b[31m✗ OpenAI vector error (${store.label}):\x1b[0m`,
            msg,
          );
          return [];
        }
      }),
    );

    return {
      providerName: this.name,
      latencyMs: performance.now() - t0,
      candidates: perStore.flat(),
    };
  }
}
