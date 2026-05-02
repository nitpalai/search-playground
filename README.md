# Search Playground

A modular, extensible Bun CLI for benchmarking and comparing search strategies
against a Supabase/Postgres backend. Designed as a sandbox — swap providers,
rerankers and embedding models without touching the entry-point scripts.

Reads config from the Connect3 `.env` file automatically.

---

## Setup

```bash
cd ~/OneDrive/Documents/search-playground
bun install
```

---

## Usage

### Interactive live search (TUI)
```bash
bun live.ts
bun live.ts --limit 8 --mode bm25
bun live.ts --reranker linear
```

### One-shot search
```bash
bun search.ts "university of melbourne"
bun search.ts "physics club" --limit 10
bun search.ts "jazz night" --mode bm25      # keyword only
bun search.ts "jazz night" --mode vector    # vector only
bun search.ts "jazz night" --mode hybrid    # both + reranker (default)
bun search.ts "jazz night" --reranker linear
```

### Benchmark (p50 / p95 / p99 latencies)
```bash
bun bench.ts "jazz night" --runs 10
bun bench.ts "physics" --runs 20 --mode bm25
bun bench.ts "art exhibition" --reranker linear
```

---

## Architecture

```
search-playground/
├── search.ts           # One-shot CLI entry point
├── bench.ts            # Latency benchmark entry point
├── live.ts             # Interactive TUI entry point
│
└── src/
    ├── types.ts        # Shared domain types (SearchQuery, RankedResult, …)
    ├── engine.ts       # SearchEngine — orchestrates providers + reranker
    │
    ├── providers/      # Retrieval strategies
    │   ├── base.ts     # SearchProvider interface
    │   ├── keyword/
    │   │   └── bm25.ts           # Supabase RPC full-text (BM25)
    │   └── vector/
    │       ├── openai.ts         # OpenAI hosted vector stores
    │       └── pgvector.ts       # pgvector in Supabase (needs EmbeddingProvider)
    │
    ├── rerankers/      # Merging & re-ranking strategies
    │   ├── base.ts     # Reranker interface
    │   ├── rrf.ts      # Reciprocal Rank Fusion (default)
    │   └── linear.ts   # Weighted linear combination
    │
    ├── embeddings/     # Embedding model adapters (used by PgVectorProvider)
    │   ├── base.ts     # EmbeddingProvider interface
    │   └── openai.ts   # OpenAI /embeddings (text-embedding-3-small/large)
    │
    └── lib/
        ├── env.ts      # .env file loader
        ├── cli.ts      # CLI argument parser
        ├── stats.ts    # p50/p95/p99 helpers
        └── ansi.ts     # ANSI colours, bars, type-tag helpers
```

---

## Extending

### Add a new keyword provider
1. Create `src/providers/keyword/myProvider.ts`
2. Implement the `SearchProvider` interface (see `src/providers/base.ts`)
3. Pass an instance to `new SearchEngine({ providers: [...] })`

### Add a new vector store / ANN backend
1. Create `src/providers/vector/myBackend.ts`
2. Implement `SearchProvider`
3. For backends that need embeddings, accept an `EmbeddingProvider` in config
   (see `PgVectorProvider` as reference)

### Add a new reranker
1. Create `src/rerankers/myReranker.ts`
2. Implement the `Reranker` interface (see `src/rerankers/base.ts`)
3. Pass an instance to `new SearchEngine({ reranker: ... })`

### Add a new embedding model
1. Create `src/embeddings/myModel.ts`
2. Implement the `EmbeddingProvider` interface (see `src/embeddings/base.ts`)
3. Pass an instance to `PgVectorProvider` (or any other provider that needs it)

---

## pgvector setup

`PgVectorProvider` is already wired — it needs two things:

1. **A Postgres function** in Supabase:
   ```sql
   create or replace function vector_search(
     query_embedding vector,
     match_threshold float,
     match_count int
   )
   returns table (id text, type text, name text, snippet text, similarity float)
   language sql stable as $$
     select id, type, name, snippet,
            1 - (embedding <=> query_embedding) as similarity
     from your_embeddings_table
     where 1 - (embedding <=> query_embedding) > match_threshold
     order by similarity desc
     limit match_count;
   $$;
   ```

2. **An `EmbeddingProvider`** that matches the model used when indexing:
   ```ts
   import { OpenAIEmbedding } from "./src/embeddings/openai.ts";
   import { PgVectorProvider } from "./src/providers/vector/pgvector.ts";

   const pgvector = new PgVectorProvider({
     supabaseUrl: env["NEXT_PUBLIC_SUPABASE_URL"]!,
     supabaseKey: env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_OR_ANON_KEY"]!,
     embeddingProvider: new OpenAIEmbedding({ apiKey: env["OPENAI_API_KEY"]! }),
   });
   ```
