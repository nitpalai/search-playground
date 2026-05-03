import * as fs from "fs";
import * as path from "path";

export interface Config {
  // Search
  mode: "hybrid" | "bm25" | "vector";
  reranker: "rrf" | "linear";
  limit: number;
  debounceMs: number;
  minChars: number;

  // Providers
  providers: {
    bm25: boolean;
    /** OpenAI hosted vector stores */
    openaiVector: boolean;
    /**
     * Self-hosted pgvector via Supabase RPC.
     * "openai" | "pgvector" | false
     *   openai   — use OpenAI hosted stores (same as openaiVector toggle but unified)
     *   pgvector — use self-hosted pgvector with optional HyDE
     *   false    — disable vector search entirely
     */
    vector: "openai" | "pgvector" | false;
    /** Enable HyDE query rewriting on the pgvector path */
    hyde: boolean;
  };

  // Latency colour breakpoints (ms)
  latency: {
    greenUnder: number;
    yellowUnder: number;
  };

  // Logging
  logging: {
    enabled: boolean;
  };
}

export const DEFAULT_CONFIG: Config = {
  mode: "hybrid",
  reranker: "rrf",
  limit: 5,
  debounceMs: 150,
  minChars: 2,
  providers: {
    bm25: true,
    openaiVector: true,
    vector: "openai",
    hyde: false,
  },
  latency: {
    greenUnder: 400,
    yellowUnder: 1000,
  },
  logging: {
    enabled: false,
  },
};

export function loadConfig(filePath: string): Config {
  if (!fs.existsSync(filePath)) {
    saveConfig(filePath, DEFAULT_CONFIG);
    return { ...DEFAULT_CONFIG };
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<Config>;
    return deepMerge(
      DEFAULT_CONFIG as unknown as Record<string, unknown>,
      parsed as Record<string, unknown>,
    ) as unknown as Config;
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(filePath: string, cfg: Config): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
}

function deepMerge(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const result = { ...base };
  for (const key of Object.keys(override)) {
    const bVal = base[key];
    const oVal = override[key];
    if (
      oVal !== null &&
      typeof oVal === "object" &&
      !Array.isArray(oVal) &&
      typeof bVal === "object" &&
      bVal !== null
    ) {
      result[key] = deepMerge(
        bVal as Record<string, unknown>,
        oVal as Record<string, unknown>,
      );
    } else if (oVal !== undefined) {
      result[key] = oVal;
    }
  }
  return result;
}
