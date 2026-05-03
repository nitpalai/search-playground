// ─── Shared types for the embedding pipeline ─────────────────────────────────

/**
 * A single piece of text ready to be embedded and stored.
 * Produced by entity chunkers, consumed by the pipeline.
 */
export interface Chunk {
  entityType: "profile" | "event" | "instagram_post";
  entityId: string;
  /** Discriminates what part of the entity this chunk represents. */
  chunkType: string;
  /**
   * Zero-based position for chunk_types that can appear multiple times
   * (e.g. individual event sections).  Single-chunk types always use 0.
   */
  chunkIndex: number;
  /** Display name shown in search results (entity title). */
  title: string;
  /** The raw markdown text to embed. */
  text: string;
  /** Extra data stored alongside the chunk (not embedded). */
  metadata?: Record<string, unknown>;
}

// ─── Raw Supabase row shapes ─────────────────────────────────────────────────
// These mirror the actual DB columns.  Add/remove fields as the schema evolves.

export interface ProfileRow {
  id: string;
  full_name: string | null;
  username: string | null;
  bio: string | null;
  avatar_url: string | null;
  /** 'user' | 'club' | 'organisation' */
  profile_type: string | null;
  university: string | null;
  location: string | null;
  /** Array of skill/interest tags */
  tags: string[] | null;
  /** e.g. "Technology", "Sports", "Arts" */
  category: string | null;
  website: string | null;
}

export interface EventRow {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  tags: string[] | null;
  start_date: string | null;
  end_date: string | null;
  status: string | null;
  is_online: boolean | null;
  /** FK to profiles */
  organiser_id: string | null;
}

export interface EventVenueRow {
  id: string;
  event_id: string;
  name: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  postcode: string | null;
  online_link: string | null;
  instructions: string | null;
}

export interface EventTicketTierRow {
  id: string;
  event_id: string;
  name: string;
  description: string | null;
  price: number | null;
  currency: string | null;
  /** 'general' | 'member' | 'timed' | 'earlybird' | 'vip' */
  tier_type: string | null;
  capacity: number | null;
  is_free: boolean | null;
}

export interface EventSectionRow {
  id: string;
  event_id: string;
  /**
   * 'faq' | 'panelists' | 'companies' | 'speakers' | 'sponsors' |
   * 'schedule' | 'about' | 'requirements' | 'team' | custom strings
   */
  section_type: string;
  title: string | null;
  /** JSON content — shape varies by section_type */
  content: unknown;
  display_order: number | null;
}

export interface EventHostRow {
  id: string;
  event_id: string;
  /** FK to profiles */
  profile_id: string | null;
  name: string | null;
  bio: string | null;
  role: string | null;
  avatar_url: string | null;
}

export interface InstagramPostRow {
  /** Instagram shortcode e.g. "DVHv-JEkpH2" — NOT a UUID */
  id: string;
  /** Instagram slug of the posting account e.g. "enactusunimelb" */
  posted_by: string | null;
  caption: string | null;
  /** Unix timestamp in seconds */
  timestamp: number | null;
  location: string | null;
  images: string[] | null;
  collaborators: string[] | null;
}
