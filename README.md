# Search Playground

Bun CLI for testing the Connect3 hybrid search (BM25 + vector RRF) directly —
no Next.js dev server needed.

Reads config from the Connect3 `.env` file automatically.

## Setup

```bash
cd ~/OneDrive/Documents/search-playground
bun install
```

## Usage

### Interactive search
```bash
bun search.ts "university of melbourne"
bun search.ts "physics club events" --limit 10
bun search.ts "jazz night" --mode bm25      # BM25 only
bun search.ts "jazz night" --mode vector    # vector only
bun search.ts "jazz night" --mode hybrid    # BM25 + vector RRF (default)
```

### Benchmark (run query N times, report p50/p95/p99)
```bash
bun bench.ts "jazz night" --runs 10
bun bench.ts "physics" --runs 20 --mode bm25
```
