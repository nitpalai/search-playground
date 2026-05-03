import OpenAI from "openai";
import type { Reranker, RerankerInput } from "./base.ts";
import type {
  RankedResult,
  RerankerOutput,
  SearchCandidate,
} from "../types.ts";
import { RRFReranker } from "./rrf.ts";

export interface CrossEncoderConfig {
  apiKey: string;
  /**
   * Chat model used to score relevance.
   * Default: "gpt-4o-mini"  (fast enough for reranking a short list).
   */
  model?: string;
  /**
   * How many candidates (sorted by best raw score) to send to the LLM.
   * Candidates beyond this cap are appended at the bottom in RRF order.
   * Default: 20.
   */
  topK?: number;
  /**
   * Fallback reranker used when the LLM call fails.
   * Default: RRFReranker with default settings.
   */
  fallback?: Reranker;
}

/**
 * Cross-encoder reranker backed by an OpenAI chat model.
 *
 * After all providers return their candidates the reranker:
 *   1. Merges and deduplicates candidates.
 *   2. Picks the top `topK` by best raw score.
 *   3. Sends them in a single chat completion — query + numbered list of
 *      (name, snippet) pairs — and asks the model to return a JSON array of
 *      IDs sorted from most to least relevant.
 *   4. Scores results as  (topK - rank) / topK  so #1 = 1.0, #2 ≈ 0.95, …
 *   5. Falls back to RRF on any error.
 */
export class CrossEncoderReranker implements Reranker {
  readonly name = "cross-encoder";

  private readonly openai: OpenAI;
  private readonly model: string;
  private readonly topK: number;
  private readonly fallback: Reranker;

  constructor(config: CrossEncoderConfig) {
    this.openai = new OpenAI({ apiKey: config.apiKey });
    this.model = config.model ?? "gpt-4o-mini";
    this.topK = config.topK ?? 20;
    this.fallback = config.fallback ?? new RRFReranker();
  }

  async rerank({ query, responses }: RerankerInput): Promise<RerankerOutput> {
    const t0 = performance.now();

    // ── 1. Merge + deduplicate (first-seen metadata wins) ──────────────────

    const candidateLookup = new Map<string, SearchCandidate>();
    const bestScore = new Map<string, number>();

    for (const r of responses) {
      for (const c of r.candidates) {
        if (!candidateLookup.has(c.id)) candidateLookup.set(c.id, c);
        const prev = bestScore.get(c.id) ?? -Infinity;
        if (c.score > prev) bestScore.set(c.id, c.score);
      }
    }

    // ── 2. Sort all candidates by best raw score, take topK ───────────────

    const allIds = [...bestScore.keys()].sort(
      (a, b) => (bestScore.get(b) ?? 0) - (bestScore.get(a) ?? 0),
    );
    const toRank = allIds.slice(0, this.topK);
    const tail = allIds.slice(this.topK); // beyond topK — appended at end

    // ── 3. Ask the LLM to rerank ──────────────────────────────────────────

    let rankedIds: string[];

    try {
      rankedIds = await this.llmRank(query, toRank, candidateLookup);
    } catch (e) {
      console.error(
        `\x1b[33m⚠ CrossEncoder failed, falling back to ${this.fallback.name}:\x1b[0m`,
        e instanceof Error ? e.message : String(e),
      );
      return this.fallback.rerank({ query, responses });
    }

    // Ensure all toRank IDs are present (model may omit or hallucinate some).
    const seen = new Set(rankedIds);
    for (const id of toRank) {
      if (!seen.has(id)) rankedIds.push(id);
    }

    // ── 4. Build per-provider score maps for the breakdown column ─────────

    const providerRankMaps = new Map<
      string,
      Map<string, { score: number; rank: number }>
    >();
    for (const r of responses) {
      const sorted = [...r.candidates].sort((a, b) => b.score - a.score);
      providerRankMaps.set(
        r.providerName,
        new Map(sorted.map((c, i) => [c.id, { score: c.score, rank: i }])),
      );
    }

    // ── 5. Score: (topK - rank) / topK for re-ranked segment ─────────────

    const finalOrder = [...rankedIds, ...tail];
    const results: RankedResult[] = finalOrder.map((id, rank) => {
      const candidate = candidateLookup.get(id)!;
      const providerScores: RankedResult["providerScores"] = {};
      for (const [pName, pMap] of providerRankMaps) {
        providerScores[pName] = pMap.get(id);
      }
      return {
        id,
        type: candidate.type,
        name: candidate.name,
        snippet: candidate.snippet,
        finalScore: Math.max(0, (this.topK - rank) / this.topK),
        providerScores,
      };
    });

    return { results, latencyMs: performance.now() - t0 };
  }

  private async llmRank(
    query: string,
    ids: string[],
    lookup: Map<string, SearchCandidate>,
  ): Promise<string[]> {
    const numbered = ids
      .map((id, i) => {
        const c = lookup.get(id)!;
        const snippet = c.snippet?.slice(0, 120) ?? "";
        return `${i + 1}. [${id}] ${c.name}${snippet ? ` — ${snippet}` : ""}`;
      })
      .join("\n");

    const prompt = `You are a search relevance expert. Given the query and candidates below, return a JSON array of candidate IDs sorted from most relevant to least relevant. Include every ID exactly once. Return ONLY the JSON array, nothing else.

Query: "${query}"

Candidates:
${numbered}`;

    const res = await this.openai.chat.completions.create({
      model: this.model,
      messages: [{ role: "user", content: prompt }],
      temperature: 0,
      response_format: { type: "json_object" },
    });

    const raw = res.choices[0]?.message.content ?? "{}";

    // Model should return {"ranked": [...]} or just [...] — handle both.
    const parsed = JSON.parse(raw) as unknown;
    const arr: unknown = Array.isArray(parsed)
      ? parsed
      : ((parsed as Record<string, unknown>)["ranked"] ??
        Object.values(parsed as object)[0]);

    if (!Array.isArray(arr)) {
      throw new Error(`Unexpected LLM response shape: ${raw.slice(0, 200)}`);
    }

    return (arr as unknown[]).map(String);
  }
}
