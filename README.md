# search-playground

Search sandbox for Connect3. BM25 + pgvector, live TUI, benchmarking. Picks up the Connect3 `.env` automatically.

## Install

```bash
bun install
```

## Usage

**Live TUI** — type to search, `Tab` to open config, `Ctrl+C` to quit
```bash
bun live
```

**One-shot**
```bash
bun search "jazz night"
bun search "physics club" --mode bm25     # keyword only
bun search "jazz night" --mode vector     # vector only
bun search "jazz night" --vector pgvector # use pgvector instead of openai
bun search "jazz night" --hyde            # HyDE query rewriting
bun search "jazz night" --limit 10
```

**Benchmark**
```bash
bun bench "jazz night" --runs 20
bun bench "physics" --mode bm25 --runs 10
```
