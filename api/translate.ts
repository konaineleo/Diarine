// Vercel Serverless Function: Diary Entry Translation
// Primary: Groq Chat Completions (configurable via GROQ_TRANSLATE_MODEL, default openai/gpt-oss-120b)
// Failover: OpenAI gpt-4o-mini on transient Groq failures (configurable via ENABLE_OPENAI_TRANSLATE_FALLBACK, enabled by default)
// Security: Requires authenticated Supabase user JWT and verifies diary_entries ownership when entryId is supplied.

import {
  extractBearerToken,
  verifySupabaseJwtAuth,
  type AuthVerificationResult,
  type AuthorizeRequestFn,
} from './supabaseAuth.ts';

const ALLOWED_TARGET_LANGUAGES = ['en', 'hi', 'te', 'ur'] as const;
type AllowedTarget = (typeof ALLOWED_TARGET_LANGUAGES)[number];

interface TranslateRequestBody {
  text?: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  entryId?: string;
}

export interface TranslateResult {
  status: number;
  body: {
    configured?: boolean;
    translatedText?: string;
    detectedSourceLanguage?: string;
    modelUsed?: string;
    provider?: 'groq-translate' | 'openai-translate';
    error?: string;
  };
}

export type AuthorizeTranslationFn = AuthorizeRequestFn;
export { extractBearerToken, type AuthVerificationResult };

interface ProviderTranslateAttempt {
  ok: boolean;
  provider: 'groq-translate' | 'openai-translate';
  model: string;
  status: number;
  retryable: boolean;
  timedOut: boolean;
  translatedText?: string;
  detectedSourceLanguage?: string;
}

const GROQ_CHAT_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const OPENAI_CHAT_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
export const DEFAULT_GROQ_TRANSLATE_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_TEXT_LENGTH = 5000;
export const DEFAULT_OPENAI_TRANSLATE_MODEL = 'gpt-4o-mini';

const TARGET_LANGUAGE_LABELS: Record<
  AllowedTarget,
  { name: string; scriptInstruction: string }
> = {
  en: {
    name: 'English',
    scriptInstruction: 'Write natural English in standard Latin script.',
  },
  hi: {
    name: 'Hindi',
    scriptInstruction: 'Write natural Hindi in Devanagari script.',
  },
  te: {
    name: 'Telugu',
    scriptInstruction: 'Write natural Telugu in standard Telugu script.',
  },
  ur: {
    name: 'Urdu',
    scriptInstruction: 'Write natural Urdu in standard Perso-Arabic Urdu script.',
  },
};

export function isAllowedTargetLanguage(code?: string): code is AllowedTarget {
  return Boolean(
    code &&
      (ALLOWED_TARGET_LANGUAGES as readonly string[]).includes(
        code.trim().toLowerCase(),
      ),
  );
}

export function parseBooleanEnv(value?: string, defaultValue = true): boolean {
  if (value === undefined || value.trim() === '') return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  return defaultValue;
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 408 || (status >= 500 && status < 600);
}

export function resolveSourceLanguageContext(sourceLanguage?: string): {
  mode: 'auto' | 'roman-hindi' | 'hinglish' | 'explicit';
  hintLabel: string;
  baseCode?: string;
} {
  if (!sourceLanguage) {
    return { mode: 'auto', hintLabel: 'auto-detect' };
  }
  const normalized = sourceLanguage.trim().toLowerCase();
  if (!normalized || normalized === 'auto' || normalized === 'mixed') {
    return { mode: 'auto', hintLabel: 'auto-detect' };
  }
  if (normalized === 'hi-latn') {
    return {
      mode: 'roman-hindi',
      hintLabel: 'Roman Hindi (spoken Hindi written in Latin script)',
      baseCode: 'hi-Latn',
    };
  }
  if (normalized === 'hinglish') {
    return {
      mode: 'hinglish',
      hintLabel: 'Hinglish (mixed Roman/Devanagari Hindi and English)',
      baseCode: 'hinglish',
    };
  }
  const base = normalized.split('-')[0]?.trim();
  const baseMap: Record<string, string> = {
    en: 'English',
    hi: 'Hindi',
    te: 'Telugu',
    ur: 'Urdu',
  };
  if (base && baseMap[base]) {
    return {
      mode: 'explicit',
      hintLabel: baseMap[base],
      baseCode: base,
    };
  }
  return { mode: 'auto', hintLabel: 'auto-detect' };
}

function buildTranslationPrompts(params: {
  text: string;
  target: AllowedTarget;
  sourceLanguage?: string;
}): { systemPrompt: string; userPrompt: string } {
  const targetMeta = TARGET_LANGUAGE_LABELS[params.target];
  const sourceCtx = resolveSourceLanguageContext(params.sourceLanguage);

  const sourceGuidance =
    sourceCtx.mode === 'auto'
      ? 'Automatically detect the source language (the entry may be English, Hindi, Telugu, Urdu, Roman Hindi, Hinglish, or mixed-language text).'
      : sourceCtx.mode === 'roman-hindi'
        ? 'The source text is Hindi written phonetically in Roman/Latin script (Roman Hindi). Interpret the spoken Hindi meaning accurately without dropping nuances.'
        : sourceCtx.mode === 'hinglish'
          ? 'The source text is Hinglish (natural Hindi-English code-switching using Roman Hindi and/or Devanagari alongside English). Interpret both languages together smoothly.'
          : `The declared source language is ${sourceCtx.hintLabel}. If the text actually mixes languages, automatically handle any mixed segments faithfully.`;

  const systemPrompt = [
    `You are Diarine's private diary translation engine.`,
    `Translate the user's diary entry faithfully into ${targetMeta.name}. ${targetMeta.scriptInstruction}`,
    sourceGuidance,
    `Strict rules:`,
    `1. Preserve the author's exact meaning, emotional tone, first-person voice, paragraph breaks, and line breaks.`,
    `2. Do NOT summarize, censor, advise, answer questions inside the diary entry, or add commentary.`,
    `3. Output ONLY valid JSON matching: {"translatedText":"...","detectedSourceLanguage":"..."} where detectedSourceLanguage is a short code like "en", "hi", "te", "ur", "hi-Latn", or "hinglish".`,
  ].join('\n');

  const userPrompt = `Translate the following diary text into ${targetMeta.name}:\n\n${params.text}`;

  return { systemPrompt, userPrompt };
}

export function parseTranslationJsonOutput(rawContent: string): {
  translatedText?: string;
  detectedSourceLanguage?: string;
} | null {
  const trimmed = rawContent.trim();
  if (!trimmed) return null;

  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const parsed = JSON.parse(unfenced) as {
      translatedText?: unknown;
      detectedSourceLanguage?: unknown;
    };
    if (
      parsed &&
      typeof parsed.translatedText === 'string' &&
      parsed.translatedText.trim().length > 0
    ) {
      return {
        translatedText: parsed.translatedText.trim(),
        detectedSourceLanguage:
          typeof parsed.detectedSourceLanguage === 'string' &&
          parsed.detectedSourceLanguage.trim().length > 0
            ? parsed.detectedSourceLanguage.trim()
            : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function formatUserFriendlyError(status: number, timedOut: boolean): string {
  if (timedOut) {
    return 'Translation timed out. Please try again.';
  }
  if (status === 429) {
    return 'Translation service is busy right now. Please wait a moment and try again.';
  }
  if (status === 401 || status === 403 || status === 404) {
    return 'Translation service could not be authorized or the configured model is unavailable.';
  }
  if (status === 400 || status === 413 || status === 422) {
    return 'This diary entry could not be translated. Please shorten it slightly or try again.';
  }
  if (status >= 500 || status === 0) {
    return 'Translation service is temporarily unavailable. Please try again shortly.';
  }
  return 'Unable to translate this entry right now. Please try again.';
}

async function attemptChatTranslation(params: {
  provider: 'groq-translate' | 'openai-translate';
  endpoint: string;
  model: string;
  apiKey: string;
  systemPrompt: string;
  userPrompt: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<ProviderTranslateAttempt> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const upstream = await params.fetchImpl(params.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        temperature: 0,
        max_tokens: 4096,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: params.systemPrompt },
          { role: 'user', content: params.userPrompt },
        ],
      }),
      signal: controller.signal,
    });

    if (!upstream.ok) {
      return {
        ok: false,
        provider: params.provider,
        model: params.model,
        status: upstream.status,
        retryable: isRetryableHttpStatus(upstream.status),
        timedOut: false,
      };
    }

    const payload = (await upstream.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
        };
      }>;
    };

    const rawContent = payload?.choices?.[0]?.message?.content;
    if (typeof rawContent !== 'string') {
      return {
        ok: false,
        provider: params.provider,
        model: params.model,
        status: 502,
        retryable: true,
        timedOut: false,
      };
    }

    const parsed = parseTranslationJsonOutput(rawContent);
    if (!parsed?.translatedText) {
      return {
        ok: false,
        provider: params.provider,
        model: params.model,
        status: 502,
        retryable: true,
        timedOut: false,
      };
    }

    return {
      ok: true,
      provider: params.provider,
      model: params.model,
      status: 200,
      retryable: false,
      timedOut: false,
      translatedText: parsed.translatedText,
      detectedSourceLanguage: parsed.detectedSourceLanguage,
    };
  } catch (err) {
    const aborted =
      controller.signal.aborted ||
      (err instanceof Error &&
        (err.name === 'AbortError' || err.name === 'TimeoutError'));

    return {
      ok: false,
      provider: params.provider,
      model: params.model,
      status: aborted ? 504 : 502,
      retryable: true,
      timedOut: aborted,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function executeTranslation(params: {
  text: string;
  targetLanguage: string;
  sourceLanguage?: string;
  groqApiKey?: string;
  groqModel?: string;
  openAiApiKey?: string;
  openAiModel?: string;
  enableOpenAiFallback?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<TranslateResult> {
  const groqKey = params.groqApiKey?.trim();
  const openAiKey = params.openAiApiKey?.trim();
  const allowOpenAiFallback = params.enableOpenAiFallback ?? true;

  if (!groqKey && !(allowOpenAiFallback && openAiKey)) {
    return {
      status: 503,
      body: {
        configured: false,
        error:
          'Server translation is not configured. Set GROQ_API_KEY (or OPENAI_API_KEY with fallback enabled) in environment variables.',
      },
    };
  }

  const trimmedText = params.text.trim();
  if (!trimmedText) {
    return {
      status: 400,
      body: { configured: true, error: 'Text to translate cannot be empty.' },
    };
  }
  if (trimmedText.length > MAX_TEXT_LENGTH) {
    return {
      status: 400,
      body: {
        configured: true,
        error: `Text must be ${MAX_TEXT_LENGTH} characters or fewer.`,
      },
    };
  }

  const normalizedTarget = params.targetLanguage.trim().toLowerCase();
  if (!isAllowedTargetLanguage(normalizedTarget)) {
    return {
      status: 400,
      body: {
        configured: true,
        error:
          'Unsupported target language. Choose English, Hindi, Telugu, or Urdu.',
      },
    };
  }

  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const groqModel = params.groqModel?.trim() || DEFAULT_GROQ_TRANSLATE_MODEL;
  const openAiModel =
    params.openAiModel?.trim() || DEFAULT_OPENAI_TRANSLATE_MODEL;
  const { systemPrompt, userPrompt } = buildTranslationPrompts({
    text: trimmedText,
    target: normalizedTarget,
    sourceLanguage: params.sourceLanguage,
  });

  if (groqKey) {
    const primary = await attemptChatTranslation({
      provider: 'groq-translate',
      endpoint: GROQ_CHAT_ENDPOINT,
      model: groqModel,
      apiKey: groqKey,
      systemPrompt,
      userPrompt,
      fetchImpl,
      timeoutMs,
    });

    if (primary.ok && primary.translatedText) {
      return {
        status: 200,
        body: {
          configured: true,
          translatedText: primary.translatedText,
          detectedSourceLanguage: primary.detectedSourceLanguage,
          modelUsed: primary.model,
          provider: 'groq-translate',
        },
      };
    }

    if (!primary.retryable || !allowOpenAiFallback || !openAiKey) {
      return {
        status: primary.status,
        body: {
          configured: true,
          error: formatUserFriendlyError(primary.status, primary.timedOut),
        },
      };
    }

    // Fail over to OpenAI gpt-4o-mini on retryable Groq failures (429, 408, 5xx, timeout, network)
    const fallback = await attemptChatTranslation({
      provider: 'openai-translate',
      endpoint: OPENAI_CHAT_ENDPOINT,
      model: openAiModel,
      apiKey: openAiKey,
      systemPrompt,
      userPrompt,
      fetchImpl,
      timeoutMs,
    });

    if (fallback.ok && fallback.translatedText) {
      return {
        status: 200,
        body: {
          configured: true,
          translatedText: fallback.translatedText,
          detectedSourceLanguage: fallback.detectedSourceLanguage,
          modelUsed: fallback.model,
          provider: 'openai-translate',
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

  // OpenAI-only path (when GROQ_API_KEY is absent and OpenAI fallback is enabled)
  const directOpenAi = await attemptChatTranslation({
    provider: 'openai-translate',
    endpoint: OPENAI_CHAT_ENDPOINT,
    model: openAiModel,
    apiKey: openAiKey!,
    systemPrompt,
    userPrompt,
    fetchImpl,
    timeoutMs,
  });

  if (directOpenAi.ok && directOpenAi.translatedText) {
    return {
      status: 200,
      body: {
        configured: true,
        translatedText: directOpenAi.translatedText,
        detectedSourceLanguage: directOpenAi.detectedSourceLanguage,
        modelUsed: directOpenAi.model,
        provider: 'openai-translate',
      },
    };
  }

  return {
    status: directOpenAi.status,
    body: {
      configured: true,
      error: formatUserFriendlyError(
        directOpenAi.status,
        directOpenAi.timedOut,
      ),
    },
  };
}

export async function verifySupabaseTranslationAuth(params: {
  authorizationHeader?: string;
  entryId?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<AuthVerificationResult> {
  return verifySupabaseJwtAuth({
    authorizationHeader: params.authorizationHeader,
    entryId: params.entryId,
    supabaseUrl: params.supabaseUrl,
    supabaseAnonKey: params.supabaseAnonKey,
    missingTokenMessage: 'Please sign in to translate your diary entry.',
    permissionDeniedMessage:
      'You do not have permission to translate this diary entry.',
    fetchImpl: params.fetchImpl,
  });
}

export async function handleTranslateRequest(params: {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
  env?: Record<string, string | undefined>;
  authorizeFn?: AuthorizeTranslationFn;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<TranslateResult & { allowHeader?: string }> {
  if (params.method !== 'POST') {
    return {
      status: 405,
      allowHeader: 'POST',
      body: { error: 'Method not allowed' },
    };
  }

  const rawBody = params.body;
  if (!rawBody || typeof rawBody !== 'object') {
    return {
      status: 400,
      body: { configured: true, error: 'Invalid translation request payload.' },
    };
  }

  const {
    text = '',
    sourceLanguage,
    targetLanguage = '',
    entryId,
  } = rawBody as TranslateRequestBody;

  if (
    typeof text !== 'string' ||
    typeof targetLanguage !== 'string' ||
    (sourceLanguage !== undefined && typeof sourceLanguage !== 'string') ||
    (entryId !== undefined && typeof entryId !== 'string')
  ) {
    return {
      status: 400,
      body: { configured: true, error: 'Invalid translation request payload.' },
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
      verifySupabaseTranslationAuth({
        authorizationHeader: authParams.authorizationHeader,
        entryId: authParams.entryId,
        supabaseUrl: env.SUPABASE_URL || env.VITE_SUPABASE_URL,
        supabaseAnonKey: env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY,
        fetchImpl: params.fetchImpl,
      }));

  const authResult = await authorize({
    authorizationHeader,
    entryId,
  });

  if (!authResult.ok) {
    return {
      status: authResult.status,
      body: {
        error: authResult.error || 'Authentication required.',
      },
    };
  }

  return executeTranslation({
    text,
    sourceLanguage,
    targetLanguage,
    groqApiKey: env.GROQ_API_KEY,
    groqModel: env.GROQ_TRANSLATE_MODEL,
    openAiApiKey: env.OPENAI_API_KEY,
    openAiModel: env.OPENAI_TRANSLATE_MODEL,
    enableOpenAiFallback: parseBooleanEnv(
      env.ENABLE_OPENAI_TRANSLATE_FALLBACK,
      true,
    ),
    fetchImpl: params.fetchImpl,
    timeoutMs: params.timeoutMs,
  });
}

export default async function handler(
  req: {
    method?: string;
    headers?: Record<string, string | string[] | undefined>;
    body?: TranslateRequestBody;
  },
  res: {
    status: (code: number) => { json: (data: unknown) => void };
    setHeader: (name: string, value: string) => void;
  },
) {
  const result = await handleTranslateRequest({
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
