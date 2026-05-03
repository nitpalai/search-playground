-- ─────────────────────────────────────────────────────────────────────────────
-- search_embeddings: central vector store for all Connect3 entity chunks
-- ─────────────────────────────────────────────────────────────────────────────

-- Enable pgvector (idempotent)
create extension if not exists vector;

-- ─── Main embeddings table ────────────────────────────────────────────────────

create table if not exists search_embeddings (
  id            uuid        primary key default gen_random_uuid(),

  -- Source entity
  entity_type   text        not null,  -- 'profile' | 'event' | 'instagram_post'
  entity_id     uuid        not null,

  -- Chunk identity
  chunk_type    text        not null,  -- see per-entity values below:
                                       -- profile:  'bio'
                                       -- event:    'overview' | 'venue' | 'tickets' | 'hosts' | 'section'
                                       -- instagram: 'post'
  chunk_index   int         not null default 0,  -- for multi-value chunk_types (e.g. multiple sections)

  -- Display fields (returned by the search RPC without additional joins)
  title         text        not null,  -- entity display name, e.g. event name or profile name

  -- The raw text that was embedded — shown as the search snippet
  chunk_text    text        not null,

  -- The vector (1536-d for text-embedding-3-small; 3072-d for text-embedding-3-large)
  embedding     vector(1536),

  -- Optional extra metadata (e.g. event_id for a section chunk, media_type for IG post)
  metadata      jsonb       not null default '{}',

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  -- Ensures clean upserts — one chunk per (entity, chunk_type, position)
  unique (entity_id, chunk_type, chunk_index)
);

-- ─── Indexes ──────────────────────────────────────────────────────────────────

-- ANN index for cosine similarity (requires at least ~1 row to build effectively)
-- lists = ceil(sqrt(expected_row_count)) — start with 100, re-index as data grows
create index if not exists search_embeddings_embedding_idx
  on search_embeddings
  using ivfflat (embedding vector_cosine_ops)
  with (lists = 100);

-- Fast entity lookups (re-indexing a single entity)
create index if not exists search_embeddings_entity_idx
  on search_embeddings (entity_type, entity_id);

-- ─── updated_at trigger ───────────────────────────────────────────────────────

create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists search_embeddings_updated_at on search_embeddings;
create trigger search_embeddings_updated_at
  before update on search_embeddings
  for each row execute function set_updated_at();

-- ─── Search RPC ───────────────────────────────────────────────────────────────
-- Replaces (or co-exists with) any existing vector_search function.
-- Returns the shape expected by PgVectorProvider:
--   id text, type text, name text, snippet text, similarity float

create or replace function vector_search(
  query_embedding vector(1536),
  match_threshold float  default 0.3,
  match_count     int    default 20
)
returns table (
  id         text,
  type       text,
  name       text,
  snippet    text,
  similarity float
)
language sql stable
as $$
  select
    entity_id::text                        as id,
    entity_type                            as type,
    title                                  as name,
    chunk_text                             as snippet,
    1 - (embedding <=> query_embedding)    as similarity
  from  search_embeddings
  where embedding is not null
    and 1 - (embedding <=> query_embedding) > match_threshold
  order by embedding <=> query_embedding
  limit match_count;
$$;

-- ─── Optional: filtered search by entity type ─────────────────────────────────

create or replace function vector_search_filtered(
  query_embedding vector(1536),
  filter_entity_type text     default null,
  match_threshold    float    default 0.3,
  match_count        int      default 20
)
returns table (
  id         text,
  type       text,
  name       text,
  snippet    text,
  similarity float
)
language sql stable
as $$
  select
    entity_id::text                        as id,
    entity_type                            as type,
    title                                  as name,
    chunk_text                             as snippet,
    1 - (embedding <=> query_embedding)    as similarity
  from  search_embeddings
  where embedding is not null
    and (filter_entity_type is null or entity_type = filter_entity_type)
    and 1 - (embedding <=> query_embedding) > match_threshold
  order by embedding <=> query_embedding
  limit match_count;
$$;
