export type InputMode = 'voice' | 'text';

export type ThoughtVisibility = 'anonymous' | 'public';

export type ThoughtCategory =
  | 'Life'
  | 'Friendship'
  | 'Love'
  | 'Growth'
  | 'Memories'
  | 'Dreams'
  | 'Random Thoughts'
  | 'Poetry'
  | 'Gratitude';

export type ReactionType = 'heart' | 'warmth' | 'resonance';

export interface Profile {
  id: string;
  username: string;
  display_name: string | null;
  bio: string;
  avatar_url: string | null;
  preferred_language: string;
  is_public: boolean;
  created_at: string;
  updated_at: string;
}

export interface PublicProfile {
  id: string;
  username: string;
  display_name: string | null;
  bio: string;
  avatar_url: string | null;
  preferred_language: string;
  created_at: string;
}

export interface Mood {
  id: string;
  slug: string;
  label: string;
  color_hex: string;
  accent_hex: string;
  description: string;
  sort_order: number;
}

export interface Tag {
  id: string;
  user_id: string;
  name: string;
  created_at: string;
}

export interface DiaryEntry {
  id: string;
  user_id: string;
  title: string | null;
  content: string;
  spoken_language: string;
  input_mode: InputMode;
  mood_id: string | null;
  entry_date: string;
  is_favorite: boolean;
  photo_paths: string[];
  audio_path: string | null;
  audio_duration_seconds: number | null;
  created_at: string;
  updated_at: string;
  mood?: Mood | null;
  tags?: Tag[];
}

export interface PublicThoughtFeedItem {
  id: string;
  content: string;
  category: ThoughtCategory;
  visibility: ThoughtVisibility;
  language: string;
  created_at: string;
  author_username: string | null;
  author_display_name: string | null;
  author_avatar_url: string | null;
  author_profile_public: boolean;
  is_owner: boolean;
  reaction_count: number;
  comment_count: number;
  has_reacted: boolean;
}

export interface ThoughtCommentFeedItem {
  id: string;
  thought_id: string;
  content: string;
  is_anonymous: boolean;
  created_at: string;
  author_username: string | null;
  author_avatar_url: string | null;
  is_owner: boolean;
}
