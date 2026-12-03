# diarine.

**Your voice. Your memories. Your little world.**  
*A little space to be yourself.*

Diarine is a peaceful, multilingual voice-powered digital diary and thoughtful community. Speak naturally in your own language—English, Telugu, Hindi, Urdu, and more—save your reflections privately, track your moods gently, revisit memories in Memory Lane, or intentionally share one small thought as text or a downloadable Thought Card.

---

## Core Features

- **Voice Journaling (`Speak / Write`)**: Live microphone capture with real-time audio waveform, browser Web Speech API transcription in your selected language (without auto-translating to English), editable journal editor, optional private voice-note & photo attachments, and a server-side Whisper fallback (`/api/transcribe`) for unsupported browsers or mixed-language audio.
- **Authentication & Privacy**: Email/password registration (display name, unique username check, email, password, confirm password), login, persistent sessions, logout, forgot-password recovery, and password reset via Supabase Auth.
- **My Diary**: Strictly private entries protected by Supabase Row Level Security (`auth.uid() = user_id`), monthly calendar navigation, search, mood/tag/favorite filters, inline editing, signed-URL private media playback, and confirmation dialogs before deletion.
- **Mood Tracker**: Quick check-in, color-coded monthly mood calendar, weekly & monthly distribution summaries, and mood history without diagnostic claims.
- **Little Thoughts Community**: Explicit opt-in sharing (`Private`, `Anonymous`, or `Public`), 9 reflection categories, anonymized PostgreSQL views (`public_thoughts_feed`, `thought_comments_feed`) so anonymous authors' IDs are never exposed, reactions, comments, reporting, and public profiles (`/u/:username`).
- **Thought Cards**: Transform any thought into a high-DPI `1080x1350` PNG card across 6 paper-inspired templates (`Warm cream paper`, `Vintage journal`, `Soft lavender`, `Handwritten note`, `Midnight thoughts`, `Minimal typography`) with custom typography and attribution.
- **Memory Lane**: Private nostalgic views for *On This Day*, *One Month Ago*, *One Year Ago*, *Random Memory*, *Favorites*, and *Past Pages*.

---

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, React Router, Lucide Icons
- **Backend**: Supabase Auth, Supabase PostgreSQL (RLS + anonymized views), Supabase Storage (`diary-media` private bucket, `avatars` public bucket)
- **Serverless Speech-to-Text Fallback**: Vercel Serverless Function ([api/transcribe.ts](api/transcribe.ts)) supporting Groq Whisper (`whisper-large-v3`) or OpenAI Whisper (`whisper-1`)
- **Deployment**: Vercel

---

## Local Installation & Setup

### 1. Clone and install dependencies

```bash
git clone https://github.com/konaineleo/Diarine.git
cd Diarine
npm install
```

### 2. Configure Supabase

1. Create a new project at [supabase.com](https://supabase.com).
2. Open the **SQL Editor** in your Supabase Dashboard and run the migrations in order:
   - `supabase/migrations/001_initial_schema.sql`
   - `supabase/migrations/002_username_check.sql`
3. In **Authentication → URL Configuration**:
   - Set **Site URL** to your local or production URL (e.g. `http://localhost:5173` during development or `https://your-app.vercel.app` in production).
   - Add Redirect URLs:
     - `http://localhost:5173/dashboard`
     - `http://localhost:5173/reset-password`
     - `https://your-app.vercel.app/dashboard`
     - `https://your-app.vercel.app/reset-password`

### 3. Environment variables

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Fill in your Supabase public keys:

```env
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_ANON_KEY=your-supabase-anon-key

# Optional server-side fallback STT (never prefix with VITE_)
GROQ_API_KEY=
OPENAI_API_KEY=
```

### 4. Run locally

```bash
npm run dev
```

For full serverless `/api/transcribe` support locally, you can run `npx vercel dev` instead of `npm run dev`.

---

## Speech-to-Text Provider Notes & Limitations

- **Live Browser Transcription**: Uses the browser's `SpeechRecognition` / `webkitSpeechRecognition` API (supported best in Chrome, Edge, and Safari). Firefox and some mobile browsers do not expose `SpeechRecognition`.
- **Fallback Multilingual Transcription**: When `SpeechRecognition` is unavailable, a language is unsupported by the browser, or `Mixed / Auto-detect` is selected, users can still record real audio with `MediaRecorder` and click **Transcribe Recorded Audio (Fallback)**. This calls `/api/transcribe`, which uses `GROQ_API_KEY` or `OPENAI_API_KEY` strictly on the server and transcribes in the original spoken language without translating to English. If neither server key is set, `/api/transcribe` returns HTTP `503` with a clear explanation rather than faking output.

---

## Deploying to Vercel

1. Push your repository to GitHub.
2. Import the repository in [vercel.com](https://vercel.com).
3. Add the environment variables in **Project Settings → Environment Variables**:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - Optional: `GROQ_API_KEY` or `OPENAI_API_KEY`
4. Deploy. `vercel.json` automatically configures SPA rewrites while keeping `/api/*` routed to serverless functions.
