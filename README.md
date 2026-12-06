# diarine.

**Your voice. Your memories. Your little world.**  
*A little space to be yourself.*

Diarine is a peaceful, multilingual voice-powered digital diary and thoughtful community. Speak naturally in your own language—English, Telugu, Hindi, Urdu, and more—save your reflections privately, track your moods gently, revisit memories in Memory Lane, or intentionally share one small thought as text or a downloadable Thought Card.

---

## Core Features

- **Voice Journaling (`Speak / Write`)**: Live microphone capture with real-time audio waveform, browser Web Speech API transcription in your selected language when not in E2EE mode (without auto-translating to English), editable journal editor, optional private voice-note & photo attachments, server-side Whisper fallback (`/api/transcribe`), and optional on-demand translation (`/api/translate`).
- **Private Diary Lock (Opt-In Client-Side E2EE)**: Optional end-to-end encryption powered by a separate Diary Password (Argon2id via Web Worker) + one-time 256-bit Recovery Key (HKDF-SHA256) + Ed25519 hash-chained key history. Encrypts entry payloads, tags, mood/favorite/pin state, translations, and `"DRNE"`-framed photo/audio blobs (`AES-256-GCM`) locally before upload, revokes `blob:` URLs on lock/unmount, locks automatically after 15 minutes of inactivity or sign-out, and supports explicit migration of legacy `v=0` entries without silent downgrades.
- **Authentication & Privacy**: Email/password registration (display name, unique username check, email, password, confirm password), login, persistent sessions, fail-safe logout with immediate diary lock, forgot-password recovery, and password reset via Supabase Auth.
- **My Diary**: Strictly private entries protected by Supabase Row Level Security (`auth.uid() = user_id`), monthly calendar navigation, search, mood/tag/favorite/pinned filters, inline editing, signed/decrypted private media playback, and DB-first confirmation dialogs before entry and media deletion.
- **Mood Tracker**: Quick check-in, color-coded monthly mood calendar, weekly & monthly distribution summaries, and mood history without diagnostic claims.
- **Little Thoughts Community**: Explicit opt-in sharing (`Private`, `Anonymous`, or `Public`) completely separate from encrypted diary data, 9 reflection categories, anonymized PostgreSQL views (`public_thoughts_feed`, `thought_comments_feed`) so anonymous authors' IDs are never exposed, reactions, comments, reporting, and public profiles (`/u/:username`).
- **Thought Cards**: Transform any thought into a high-DPI `1080x1350` PNG card across 6 paper-inspired templates (`Warm cream paper`, `Vintage journal`, `Soft lavender`, `Handwritten note`, `Midnight thoughts`, `Minimal typography`) with custom typography and attribution.
- **Memory Lane**: Private nostalgic views for *On This Day*, *One Month Ago*, *One Year Ago*, *Random Memory*, *Favorites*, and *Past Pages*.

---

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, React Router, Lucide Icons
- **Client-Side E2EE**: Web Crypto (`AES-256-GCM`, `HKDF-SHA256`), Argon2id (`hash-wasm` in Web Worker), Ed25519 (`@noble/ed25519`)
- **Backend**: Supabase Auth, Supabase PostgreSQL (RLS + anonymized views + atomic E2EE RPCs), Supabase Storage (`diary-media` private bucket including encrypted binary blobs, `avatars` public bucket)
- **Serverless Speech-to-Text & Translation**: Vercel Serverless Functions ([api/transcribe.ts](api/transcribe.ts), [api/translate.ts](api/translate.ts)) supporting Groq (`whisper-large-v3` / `openai/gpt-oss-120b`) with OpenAI failover
- **Deployment & Testing**: Vercel, Vitest, Oxlint

---

## Local Installation & Setup

### 1. Clone and install dependencies

```bash
git clone https://github.com/konaineleo/Diarine.git
cd Diarine
npm install
```

### 2. Configure Supabase

1. Create a Supabase project (or verify an existing one) at [supabase.com](https://supabase.com).
2. Open the **SQL Editor** in your Supabase Dashboard and run all migrations in exact order (`001`–`007`, then `009`; note that **there is no `008_*.sql` SQL migration** — `008` in `tests/migrations/` is only a local PostgreSQL integration test):
   - `supabase/migrations/001_initial_schema.sql` (base schema, RLS, `diary-media` & `avatars` storage buckets)
   - `supabase/migrations/002_username_check.sql` (`is_username_available` RPC)
   - `supabase/migrations/003_pinned_and_voice_recordings.sql` (`is_pinned` column + `voice_recordings` table)
   - `supabase/migrations/004_table_grants.sql` (explicit role table/view/RPC grants)
   - `supabase/migrations/005_entry_translations.sql` (`entry_translations` table & ownership policies)
   - `supabase/migrations/006_e2ee_schema.sql` (E2EE key tables, `v=1` constraints, `application/octet-stream` bucket support, migration & cleanup RPCs)
   - `supabase/migrations/007_e2ee_atomic_key_operations.sql` (`init_user_encryption_keys` & `rotate_password_slot` atomic RPCs)
   - `supabase/migrations/009_revoke_direct_key_table_writes.sql` (revokes direct `PUBLIC`/`anon`/`authenticated` writes on key tables and switches both key RPCs to `SECURITY DEFINER` owned by `diarine_key_manager`; on hosted Supabase verify the `auth` schema/function grants succeed under your SQL Editor role)
3. Verify **Storage** buckets created by migrations:
   - `diary-media` (private, 15 MB limit, media MIME types + `application/octet-stream` for encrypted blobs)
   - `avatars` (public, 5 MB limit)
4. In **Authentication → URL Configuration**:
   - Set **Site URL** to your local or production URL (e.g. `http://localhost:5173` during development or `https://your-app.vercel.app` in production).
   - Add Redirect URLs:
     - `http://localhost:5173/dashboard`
     - `http://localhost:5173/reset-password`
     - `https://your-app.vercel.app/dashboard`
     - `https://your-app.vercel.app/reset-password`

### 3. Environment variables

Copy `.env.example` to `.env` (for Vercel serverless routes in production, set `SUPABASE_URL` and `SUPABASE_ANON_KEY` explicitly or let them fall back to `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`):

```bash
cp .env.example .env
```

Fill in your Supabase public keys:

```env
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_ANON_KEY=your-supabase-anon-key

# Optional server-side STT & Translation (never prefix with VITE_)
GROQ_API_KEY=
OPENAI_API_KEY=

# Optional translation tuning (/api/translate)
GROQ_TRANSLATE_MODEL=openai/gpt-oss-120b
ENABLE_OPENAI_TRANSLATE_FALLBACK=true
```

### 4. Run locally & verify

```bash
npm run dev
```

For full serverless `/api/transcribe` and `/api/translate` support locally, run `npx vercel dev` instead of `npm run dev`.

Useful verification commands:

```bash
npm test       # Unit, E2EE crypto, React lifecycle, and local PostgreSQL 17 migration tests
npm run build  # TypeScript check + Vite production bundle
npm run lint   # Oxlint static checks
```

---

## Speech-to-Text Provider Notes & Limitations

- **Live Browser Transcription**: Uses the browser's `SpeechRecognition` / `webkitSpeechRecognition` API (supported best in Chrome, Edge, and Safari). Firefox and some mobile browsers do not expose `SpeechRecognition`.
- **Fallback Multilingual Transcription**: When `SpeechRecognition` is unavailable, a language is unsupported by the browser, or `Mixed / Auto-detect` is selected, users can still record real audio with `MediaRecorder` and click **Transcribe Recorded Audio (Fallback)**. This calls `/api/transcribe`, which uses `GROQ_API_KEY` or `OPENAI_API_KEY` strictly on the server and transcribes in the original spoken language without translating to English. If neither server key is set, `/api/transcribe` returns HTTP `503` with a clear explanation rather than faking output.
- **Roman Hindi (`hi-Latn`) & Hinglish (`hinglish`, Experimental)**: Selecting either mode skips browser `SpeechRecognition` and automatically sends recorded audio to `/api/transcribe` when recording stops, omitting Whisper's forced `language` parameter and using mode-specific Roman prompts. If Whisper returns Devanagari tokens, an Ohala/Pandey schwa-deletion transliterator converts only the Devanagari spans into natural Roman Hindi while keeping English words, punctuation, and sentence order intact and preserving the raw Whisper transcript internally for debugging. Test with real recordings in your target environment, as script consistency depends on audio clarity and Whisper's language detection.
- **Optional Translation (`/api/translate`)**: Uses Groq (`GROQ_API_KEY`, configurable via `GROQ_TRANSLATE_MODEL`, defaulting to `openai/gpt-oss-120b`) as the primary server-side translator with automatic failover to OpenAI `gpt-4o-mini` (`OPENAI_API_KEY`, toggleable via `ENABLE_OPENAI_TRANSLATE_FALLBACK=true`). Translates English, Hindi, Telugu, Urdu, Roman Hindi (`hi-Latn`), Hinglish (`hinglish`), or auto-detected entries into English, Hindi, Telugu, or Urdu on explicit user click while requiring an authenticated Supabase session (and verifying entry ownership when `entryId` is supplied) and leaving original diary entries untouched.

---

## Deploying to Vercel

1. Push your repository to GitHub.
2. Import the repository in [vercel.com](https://vercel.com).
3. Add the environment variables in **Project Settings → Environment Variables**:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - Optional: `GROQ_API_KEY`, `OPENAI_API_KEY`
   - Optional translation overrides: `GROQ_TRANSLATE_MODEL`, `ENABLE_OPENAI_TRANSLATE_FALLBACK`
4. Deploy. `vercel.json` automatically configures SPA rewrites while keeping `/api/*` routed to serverless functions.
