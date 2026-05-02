import type { Reranker, RerankerInput } from "./base.ts";
import type {
  RankedResult,
  RerankerOutput,
  SearchCandidate,
} from "../types.ts";

export interface LinearConfig {
  /**
   * Weight per provider name.  Weights are used as-is (not normalised), so
   * they should sum to 1.0 for intuitive score magnitudes.
   *
   * Providers not listed here receive equal weight: 1 / numProviders.
   */
  weights?: Record<string, number>;
}

/**
 * Linear combination reranker.
 *
 * Each provider's raw scores are first normalised to [0, 1] by dividing by
 * the provider's maximum score.  The final score for each candidate is then
 * the weighted sum of its normalised scores across providers.
 *
 * Good for when you trust one provider's signal more than another and want
 * explicit control over the blend — e.g. 0.7 BM25 + 0.3 vector.
 */
export class LinearCombinationReranker implements Reranker {
  readonly name = "linear";

  private readonly weights: Record<string, number>;

  constructor(config: LinearConfig = {}) {
    this.weights = config.weights ?? {};
  }

  async rerank({ responses }: RerankerInput): Promise<RerankerOutput> {
    const t0 = performance.now();

    const defaultWeight = responses.length > 0 ? 1 / responses.length : 1;

    // Sort each provider's candidates and normalise scores.
    const normalisedProviders = responses.map((r) => {
      const sorted = [...r.candidates].sort((a, b) => b.score - a.score);
      const maxScore = sorted[0]?.score ?? 1;
      const normScore = (s: number) => (maxScore > 0 ? s / maxScore : 0);

      return {
        providerName: r.providerName,
        weight: this.weights[r.providerName] ?? defaultWeight,
        // Map from id → { rank, raw score, normalised score }
        scoreMap: new Map(
          sorted.map((c, i) => [
            c.id,
            { rank: i, score: c.score, norm: normScore(c.score) },
          ]),
        ),
      };
    });

    // First-seen candidate metadata wins.
    const candidateLookup = new Map<string, SearchCandidate>();
    for (const r of responses) {
      for (const c of r.candidates) {
        if (!candidateLookup.has(c.id)) candidateLookup.set(c.id, c);
      }
    }

    const allIds = new Set(
      responses.flatMap((r) => r.candidates.map((c) => c.id)),
    );

    const results: RankedResult[] = [];

    for (const id of allIds) {
      const candidate = candidateLookup.get(id)!;
      const providerScores: RankedResult["providerScores"] = {};
      let finalScore = 0;

      for (const p of normalisedProviders) {
        const entry = p.scoreMap.get(id);
        if (entry) {
          finalScore += p.weight * entry.norm;
          providerScores[p.providerName] = {
            score: entry.score,
            rank: entry.rank,
          };
        }
      }

      results.push({
        id,
        type: candidate.type,
        name: candidate.name,
        snippet: candidate.snippet,
        finalScore,
        providerScores,
      });
    }

    results.sort((a, b) => b.finalScore - a.finalScore);

    return { results, latencyMs: performance.now() - t0 };
  }
}
