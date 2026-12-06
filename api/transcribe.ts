// Vercel Serverless Function: Multilingual Speech-to-Text Fallback
// Preserves the original spoken language (does NOT translate to English).
// Primary: Groq whisper-large-v3 -> Failover: OpenAI whisper-1 on transient errors.
// Security: Requires authenticated Supabase user JWT and ignores client-supplied user IDs.

import { transliterateDevanagariToRomanHindi } from './hindiTransliteration.ts';
import {
  verifySupabaseJwtAuth,
  type AuthorizeRequestFn,
} from './supabaseAuth.ts';

interface TranscribeRequestBody {
  audioBase64?: string;
  mimeType?: string;
  language?: string;
}

export type SpeechTranscriptionMode = 'standard' | 'roman-hindi' | 'hinglish';

export interface TranscribeResult {
  status: number;
  body: {
    configured?: boolean;
    text?: string;
    rawText?: string;
    scriptConverted?: boolean;
    scriptWarning?: string;
    provider?: 'groq-whisper' | 'openai-whisper';
    error?: string;
  };
}

interface ProviderAttemptResult {
  ok: boolean;
  text?: string;
  provider: 'groq-whisper' | 'openai-whisper';
  status: number;
  retryable: boolean;
  timedOut: boolean;
}

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_CHAT_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const OPENAI_ENDPOINT = 'https://api.openai.com/v1/audio/transcriptions';
const GROQ_STT_STANDARD_MODEL = 'whisper-large-v3-turbo';
const GROQ_STT_HINGLISH_MODEL = 'whisper-large-v3';
const GROQ_HINGLISH_NORMALIZE_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_TIMEOUT_MS = 20_000;
const NORMALIZE_TIMEOUT_MS = 8_000;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const ROMAN_HINDI_PROMPT =
  'Roman Hindi diary transcript in Latin script only (no Devanagari or Urdu script, do not translate): Aaj mera din bahut achha tha. Subah se kaafi khush hoon aur ghar par aaram kar raha hoon.';
const HINGLISH_PROMPT =
  'Roman Hinglish diary transcript in Latin script only (no Devanagari or Urdu script; keep English words in normal English spelling; do not translate): Yaar aaj traffic kaafi heavy tha, phir bhi friend ke saath lunch achha raha. Abhi thoda tired hoon, evening mein walk par jaaunga.';

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '12mb',
    },
  },
};

export function getSpeechTranscriptionMode(
  bcp47?: string,
): SpeechTranscriptionMode {
  const normalized = bcp47?.trim().toLowerCase();
  if (normalized === 'hi-latn') return 'roman-hindi';
  if (normalized === 'hinglish') return 'hinglish';
  return 'standard';
}

export function isHinglishLanguage(bcp47?: string): boolean {
  return getSpeechTranscriptionMode(bcp47) === 'hinglish';
}

export function getBaseLanguageCode(bcp47?: string): string | undefined {
  if (!bcp47) return undefined;
  const normalized = bcp47.trim().toLowerCase();
  if (
    !normalized ||
    normalized === 'auto' ||
    normalized === 'mixed' ||
    normalized === 'hi-latn' ||
    normalized === 'hinglish'
  ) {
    return undefined;
  }
  const base = normalized.split('-')[0]?.trim();
  return base && base.length >= 2 ? base : undefined;
}

const NON_LATIN_SCRIPT_REGEX = /[\u0900-\u097F\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;

async function normalizeHinglishScriptWithGroq(params: {
  rawText: string;
  mode: SpeechTranscriptionMode;
  groqKey?: string;
  model: string;
  fetchImpl: typeof fetch;
}): Promise<string | null> {
  if (!params.groqKey || !params.rawText.trim()) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NORMALIZE_TIMEOUT_MS);

  try {
    const modeLabel =
      params.mode === 'roman-hindi'
        ? 'natural conversational Roman Hindi (Latin script only)'
        : 'natural Roman-script Hinglish (Latin script only)';

    const resp = await params.fetchImpl(GROQ_CHAT_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.groqKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        temperature: 0,
        max_tokens: 1024,
        reasoning_effort: 'low',
        messages: [
          {
            role: 'system',
            content: [
              `Convert the voice transcript into ${modeLabel}.`,
              'Rules:',
              '(1) Transliterate Devanagari or Perso-Arabic/Urdu Hindi words into natural conversational Roman Hindi (e.g., mein, hai, tha, bahut, deewana, shaam).',
              '(2) Spoken Hinglish mixes common English nouns into Hindi sentences, and speech-to-text often writes those English words phonetically in Devanagari or Urdu. Check every noun phonetically and restore English words to their standard English dictionary spelling.',
              '(3) NEVER translate Hindi sentences into English; keep exact Hindi wording, names, and punctuation.',
              'Return ONLY the converted transcript with zero commentary or quotes.',
            ].join('\n'),
          },
          { role: 'user', content: params.rawText },
        ],
      }),
      signal: controller.signal,
    });

    if (!resp.ok) return null;
    const payload = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const cleaned = payload?.choices?.[0]?.message?.content?.trim();
    if (!cleaned || NON_LATIN_SCRIPT_REGEX.test(cleaned)) {
      return null;
    }
    return cleaned;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function finalizeTranscriptOutput(
  rawText: string,
  mode: SpeechTranscriptionMode,
  options?: {
    groqKey?: string;
    normalizeModel?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<{
  text: string;
  rawText: string;
  scriptConverted: boolean;
  scriptWarning?: string;
}> {
  if (mode === 'standard') {
    return {
      text: rawText,
      rawText,
      scriptConverted: false,
    };
  }

  // If Whisper outputs Devanagari or Urdu script in Roman Hindi / Hinglish mode,
  // normalize with Groq fast Romanizer first so English loanwords (e.g. cockroach, park, office)
  // are restored cleanly instead of phonetic misspellings, falling back to deterministic
  // Devanagari transliteration if the chat pass fails or is unavailable.
  if (
    NON_LATIN_SCRIPT_REGEX.test(rawText) &&
    options?.groqKey &&
    options.fetchImpl
  ) {
    const normalized = await normalizeHinglishScriptWithGroq({
      rawText,
      mode,
      groqKey: options.groqKey,
      model: options.normalizeModel || GROQ_HINGLISH_NORMALIZE_MODEL,
      fetchImpl: options.fetchImpl,
    });
    if (normalized) {
      return {
        text: normalized,
        rawText,
        scriptConverted: true,
      };
    }
  }

  const transliterated = transliterateDevanagariToRomanHindi(rawText);
  return {
    text: transliterated.text,
    rawText,
    scriptConverted: transliterated.hadDevanagari,
    scriptWarning: transliterated.warning,
  };
}

export function getExtensionFromMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  return 'webm';
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 408 || (status >= 500 && status < 600);
}

function formatUserFriendlyError(status: number, timedOut: boolean): string {
  if (timedOut) {
    return 'Speech-to-text timed out. Please try a shorter recording or try again.';
  }
  if (status === 413) {
    return 'Audio recording is too large. Please keep voice notes under 10MB.';
  }
  if (status === 400 || status === 415 || status === 422) {
    return 'This audio recording could not be processed. Please try recording again.';
  }
  if (status === 429) {
    return 'Speech-to-text service is busy right now. Please wait a moment and try again.';
  }
  if (status >= 500 || status === 0) {
    return 'Speech-to-text service is temporarily unavailable. Please try again shortly.';
  }
  return 'Unable to transcribe audio right now. Please try again.';
}

function buildProviderFormData(
  buffer: Buffer,
  mimeType: string,
  model: string,
  isoLang?: string,
  prompt?: string,
): FormData {
  const ext = getExtensionFromMime(mimeType);
  const blob = new Blob([new Uint8Array(buffer)], { type: mimeType });
  const formData = new FormData();
  formData.append('file', blob, `recording.${ext}`);
  formData.append('model', model);
  formData.append('temperature', '0');
  if (isoLang) {
    formData.append('language', isoLang);
  }
  if (prompt) {
    formData.append('prompt', prompt);
  }
  return formData;
}

async function attemptProvider(params: {
  provider: 'groq-whisper' | 'openai-whisper';
  endpoint: string;
  model: string;
  apiKey: string;
  buffer: Buffer;
  mimeType: string;
  isoLang?: string;
  prompt?: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<ProviderAttemptResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const body = buildProviderFormData(
      params.buffer,
      params.mimeType,
      params.model,
      params.isoLang,
      params.prompt,
    );

    const upstream = await params.fetchImpl(params.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
      },
      body,
      signal: controller.signal,
    });

    if (!upstream.ok) {
      return {
        ok: false,
        provider: params.provider,
        status: upstream.status,
        retryable: isRetryableHttpStatus(upstream.status),
        timedOut: false,
      };
    }

    const data = (await upstream.json()) as { text?: string };
    return {
      ok: true,
      text: typeof data.text === 'string' ? data.text : '',
      provider: params.provider,
      status: 200,
      retryable: false,
      timedOut: false,
    };
  } catch (err) {
    const aborted =
      controller.signal.aborted ||
      (err instanceof Error &&
        (err.name === 'AbortError' || err.name === 'TimeoutError'));

    return {
      ok: false,
      provider: params.provider,
      status: aborted ? 504 : 502,
      retryable: true,
      timedOut: aborted,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function executeTranscriptionWithFailover(params: {
  buffer: Buffer;
  mimeType: string;
  language?: string;
  groqKey?: string;
  openAiKey?: string;
  groqStandardModel?: string;
  groqHinglishModel?: string;
  groqNormalizeModel?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<TranscribeResult> {
  const groqKey = params.groqKey?.trim();
  const openAiKey = params.openAiKey?.trim();

  if (!groqKey && !openAiKey) {
    return {
      status: 503,
      body: {
        configured: false,
        error:
          'Server fallback transcription is not configured. Set GROQ_API_KEY or OPENAI_API_KEY in environment variables.',
      },
    };
  }

  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const mode = getSpeechTranscriptionMode(params.language);
  const isoLang = getBaseLanguageCode(params.language);
  const prompt =
    mode === 'roman-hindi'
      ? ROMAN_HINDI_PROMPT
      : mode === 'hinglish'
        ? HINGLISH_PROMPT
        : undefined;

  const groqModel =
    mode === 'standard'
      ? params.groqStandardModel?.trim() || GROQ_STT_STANDARD_MODEL
      : params.groqHinglishModel?.trim() || GROQ_STT_HINGLISH_MODEL;
  const groqNormalizeModel =
    params.groqNormalizeModel?.trim() || GROQ_HINGLISH_NORMALIZE_MODEL;

  if (groqKey) {
    const primary = await attemptProvider({
      provider: 'groq-whisper',
      endpoint: GROQ_ENDPOINT,
      model: groqModel,
      apiKey: groqKey,
      buffer: params.buffer,
      mimeType: params.mimeType,
      isoLang,
      prompt,
      fetchImpl,
      timeoutMs,
    });

    if (primary.ok) {
      const finalized = await finalizeTranscriptOutput(primary.text ?? '', mode, {
        groqKey,
        normalizeModel: groqNormalizeModel,
        fetchImpl,
      });
      return {
        status: 200,
        body: {
          configured: true,
          text: finalized.text,
          rawText: finalized.rawText,
          scriptConverted: finalized.scriptConverted,
          ...(finalized.scriptWarning
            ? { scriptWarning: finalized.scriptWarning }
            : {}),
          provider: 'groq-whisper',
        },
      };
    }

    if (!primary.retryable || !openAiKey) {
      return {
        status: primary.status,
        body: {
          configured: true,
          error: formatUserFriendlyError(primary.status, primary.timedOut),
        },
      };
    }

    // Failover to OpenAI whisper-1 on retryable Groq failures
    const fallback = await attemptProvider({
      provider: 'openai-whisper',
      endpoint: OPENAI_ENDPOINT,
      model: 'whisper-1',
      apiKey: openAiKey,
      buffer: params.buffer,
      mimeType: params.mimeType,
      isoLang,
      prompt,
      fetchImpl,
      timeoutMs,
    });

    if (fallback.ok) {
      const finalized = await finalizeTranscriptOutput(
        fallback.text ?? '',
        mode,
        {
          groqKey,
          normalizeModel: groqNormalizeModel,
          fetchImpl,
        },
      );
      return {
        status: 200,
        body: {
          configured: true,
          text: finalized.text,
          rawText: finalized.rawText,
          scriptConverted: finalized.scriptConverted,
          ...(finalized.scriptWarning
            ? { scriptWarning: finalized.scriptWarning }
            : {}),
          provider: 'openai-whisper',
        },
      };
    }

    return {
      status: fallback.status,
      body: {
        configured: true,
        error: formatUserFriendlyError(fallback.status, fallback.timedOut),
      },
    };
  }

  // OpenAI-only configuration
  const directOpenAi = await attemptProvider({
    provider: 'openai-whisper',
    endpoint: OPENAI_ENDPOINT,
    model: 'whisper-1',
    apiKey: openAiKey!,
    buffer: params.buffer,
    mimeType: params.mimeType,
    isoLang,
    prompt,
    fetchImpl,
    timeoutMs,
  });

  if (directOpenAi.ok) {
    const finalized = await finalizeTranscriptOutput(
      directOpenAi.text ?? '',
      mode,
    );
    return {
      status: 200,
      body: {
        configured: true,
        text: finalized.text,
        rawText: finalized.rawText,
        scriptConverted: finalized.scriptConverted,
        ...(finalized.scriptWarning
          ? { scriptWarning: finalized.scriptWarning }
          : {}),
        provider: 'openai-whisper',
      },
    };
  }

  return {
    status: directOpenAi.status,
    body: {
      configured: true,
      error: formatUserFriendlyError(directOpenAi.status, directOpenAi.timedOut),
    },
  };
}

export async function verifySupabaseTranscriptionAuth(params: {
  authorizationHeader?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  fetchImpl?: typeof fetch;
}) {
  return verifySupabaseJwtAuth({
    authorizationHeader: params.authorizationHeader,
    supabaseUrl: params.supabaseUrl,
    supabaseAnonKey: params.supabaseAnonKey,
    missingTokenMessage: 'Please sign in to transcribe your voice note.',
    fetchImpl: params.fetchImpl,
  });
}

export async function handleTranscribeRequest(params: {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
  env?: Record<string, string | undefined>;
  authorizeFn?: AuthorizeRequestFn;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<TranscribeResult & { allowHeader?: string }> {
  if (params.method !== 'POST') {
    return {
      status: 405,
      allowHeader: 'POST',
      body: { error: 'Method not allowed' },
    };
  }

  const rawAuthHeader =
    params.headers?.authorization ?? params.headers?.Authorization;
  const authorizationHeader = Array.isArray(rawAuthHeader)
    ? rawAuthHeader[0]
    : rawAuthHeader;

  const env = params.env ?? process.env;
  const authorize =
    params.authorizeFn ??
    ((authParams) =>
      verifySupabaseTranscriptionAuth({
        authorizationHeader: authParams.authorizationHeader,
        supabaseUrl: env.SUPABASE_URL || env.VITE_SUPABASE_URL,
        supabaseAnonKey: env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY,
        fetchImpl: params.fetchImpl,
      }));

  const authResult = await authorize({ authorizationHeader });
  if (!authResult.ok) {
    return {
      status: authResult.status,
      body: {
        error: authResult.error || 'Authentication required.',
      },
    };
  }

  const groqKey = env.GROQ_API_KEY;
  const openAiKey = env.OPENAI_API_KEY;

  if (!groqKey?.trim() && !openAiKey?.trim()) {
    return {
      status: 503,
      body: {
        configured: false,
        error:
          'Server fallback transcription is not configured. Set GROQ_API_KEY or OPENAI_API_KEY in environment variables.',
      },
    };
  }

  const rawBody = params.body;
  if (!rawBody || typeof rawBody !== 'object') {
    return {
      status: 400,
      body: { error: 'Invalid transcription request payload.' },
    };
  }

  const {
    audioBase64,
    mimeType = 'audio/webm',
    language,
  } = rawBody as TranscribeRequestBody;

  if (
    !audioBase64 ||
    typeof audioBase64 !== 'string' ||
    typeof mimeType !== 'string' ||
    (language !== undefined && typeof language !== 'string')
  ) {
    return {
      status: 400,
      body: { error: 'Missing audioBase64 payload.' },
    };
  }

  try {
    const cleanBase64 = audioBase64.includes(',')
      ? audioBase64.split(',')[1]
      : audioBase64;
    const buffer = Buffer.from(cleanBase64, 'base64');

    if (buffer.byteLength === 0 || buffer.byteLength > MAX_AUDIO_BYTES) {
      return {
        status: 400,
        body: {
          error: 'Audio payload must be between 1B and 10MB.',
        },
      };
    }

    return executeTranscriptionWithFailover({
      buffer,
      mimeType,
      language,
      groqKey,
      openAiKey,
      groqStandardModel: env.GROQ_STT_MODEL,
      groqHinglishModel: env.GROQ_HINGLISH_MODEL,
      groqNormalizeModel: env.GROQ_HINGLISH_NORMALIZE_MODEL,
      fetchImpl: params.fetchImpl,
      timeoutMs: params.timeoutMs,
    });
  } catch {
    return {
      status: 500,
      body: {
        configured: true,
        error: 'Unable to transcribe audio right now. Please try again.',
      },
    };
  }
}

export default async function handler(
  req: {
    method?: string;
    headers?: Record<string, string | string[] | undefined>;
    body?: TranscribeRequestBody;
  },
  res: {
    status: (code: number) => { json: (data: unknown) => void };
    setHeader: (name: string, value: string) => void;
  },
) {
  const result = await handleTranscribeRequest({
    method: req.method,
    headers: req.headers,
    body: req.body,
    env: process.env,
  });

  if (result.allowHeader) {
    res.setHeader('Allow', result.allowHeader);
  }

  return res.status(result.status).json(result.body);
}
