import type { Reranker, RerankerInput } from "./base.ts";
import type {
  RankedResult,
  RerankerOutput,
  SearchCandidate,
} from "../types.ts";

export interface RRFConfig {
  /**
   * Rank constant — higher values dampen the influence of very-top-ranked
   * results and give more weight to the long tail.
   * Default: 60  (standard literature value).
   */
  k?: number;
}

/**
 * Reciprocal Rank Fusion.
 *
 * Each provider's candidates are sorted by descending score.  For every
 * candidate the RRF score is the sum of  1 / (k + rank)  across providers
 * that returned it.  Candidates seen by more providers score higher.
 *
 * Reference: Cormack et al., "Reciprocal Rank Fusion outperforms Condorcet
 * and individual Rank Learning Methods", SIGIR 2009.
 */
export class RRFReranker implements Reranker {
  readonly name = "rrf";

  private readonly k: number;

  constructor(config: RRFConfig = {}) {
    this.k = config.k ?? 60;
  }

  async rerank({ responses }: RerankerInput): Promise<RerankerOutput> {
    const t0 = performance.now();

    // Deduplicate within each provider by keeping highest-scoring candidate.
    const deduped = responses.map((r) => {
      const seen = new Map<string, SearchCandidate>();
      for (const c of r.candidates) {
        const existing = seen.get(c.id);
        if (!existing || c.score > existing.score) seen.set(c.id, c);
      }
      const ranked = [...seen.values()].sort((a, b) => b.score - a.score);
      return { providerName: r.providerName, ranked };
    });

    // Build O(1) rank lookups per provider.
    const rankMaps = new Map(
      deduped.map((d) => [
        d.providerName,
        new Map(d.ranked.map((c, i) => [c.id, i])),
      ]),
    );

    // First-seen candidate metadata wins (used for name/snippet/type).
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

      for (const d of deduped) {
        const rank = rankMaps.get(d.providerName)?.get(id);
        if (rank !== undefined) {
          finalScore += 1 / (this.k + rank);
          providerScores[d.providerName] = {
            score: d.ranked[rank]!.score,
            rank,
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
