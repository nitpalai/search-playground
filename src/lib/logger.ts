import * as fs from "fs";
import * as path from "path";
import type { SearchResponse } from "../types.ts";

export interface LogEntry {
  timestamp: string;
  query: string;
  mode: string;
  reranker: string;
  results: Array<{
    rank: number;
    id: string;
    type: string;
    name: string;
    finalScore: number;
    providerScores: Record<string, { rank: number; score: number } | null>;
  }>;
  performance: {
    providers: Record<string, number>;
    rerankerMs: number;
    totalMs: number;
  };
}

export class Logger {
  private filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  log(
    query: string,
    mode: string,
    reranker: string,
    res: SearchResponse,
  ): void {
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      query,
      mode,
      reranker,
      results: res.results.map((r, i) => ({
        rank: i + 1,
        id: r.id,
        type: r.type,
        name: r.name,
        finalScore: r.finalScore,
        providerScores: r.providerScores as Record<
          string,
          { rank: number; score: number } | null
        >,
      })),
      performance: {
        providers: res.providerLatencies,
        rerankerMs: res.rerankerLatencyMs,
        totalMs: res.totalLatencyMs,
      },
    };
    fs.appendFileSync(this.filePath, JSON.stringify(entry) + "\n", "utf8");
  }
}
