// Vercel Serverless Function: Multilingual Speech-to-Text Fallback
// Preserves the original spoken language (does NOT translate to English).
// Supports GROQ_API_KEY (whisper-large-v3) or OPENAI_API_KEY (whisper-1).

interface TranscribeRequestBody {
  audioBase64?: string;
  mimeType?: string;
  language?: string;
}

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '12mb',
    },
  },
};

function getBaseLanguageCode(bcp47?: string): string | undefined {
  if (!bcp47 || bcp47 === 'auto' || bcp47 === 'mixed') return undefined;
  const base = bcp47.split('-')[0]?.trim().toLowerCase();
  return base && base.length >= 2 ? base : undefined;
}

function getExtensionFromMime(mimeType: string): string {
  if (mimeType.includes('mp4') || mimeType.includes('m4a')) return 'm4a';
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('wav')) return 'wav';
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'mp3';
  return 'webm';
}

export default async function handler(
  req: { method?: string; body?: TranscribeRequestBody },
  res: {
    status: (code: number) => { json: (data: unknown) => void };
    setHeader: (name: string, value: string) => void;
  },
) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const groqKey = process.env.GROQ_API_KEY;
  const openAiKey = process.env.OPENAI_API_KEY;

  if (!groqKey && !openAiKey) {
    return res.status(503).json({
      configured: false,
      error:
        'Server fallback transcription is not configured. Set GROQ_API_KEY or OPENAI_API_KEY in environment variables.',
    });
  }

  const { audioBase64, mimeType = 'audio/webm', language } = req.body ?? {};
  if (!audioBase64 || typeof audioBase64 !== 'string') {
    return res.status(400).json({ error: 'Missing audioBase64 payload.' });
  }

  try {
    const cleanBase64 = audioBase64.includes(',')
      ? audioBase64.split(',')[1]
      : audioBase64;
    const buffer = Buffer.from(cleanBase64, 'base64');

    if (buffer.byteLength === 0 || buffer.byteLength > 10 * 1024 * 1024) {
      return res.status(400).json({ error: 'Audio payload must be between 1B and 10MB.' });
    }

    const ext = getExtensionFromMime(mimeType);
    const blob = new Blob([buffer], { type: mimeType });
    const formData = new FormData();
    formData.append('file', blob, `recording.${ext}`);

    const isoLang = getBaseLanguageCode(language);
    if (isoLang) {
      formData.append('language', isoLang);
    }

    const endpoint = groqKey
      ? 'https://api.groq.com/openai/v1/audio/transcriptions'
      : 'https://api.openai.com/v1/audio/transcriptions';
    const apiKey = groqKey || openAiKey!;
    formData.append('model', groqKey ? 'whisper-large-v3' : 'whisper-1');

    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: formData,
    });

    if (!upstream.ok) {
      const errText = await upstream.text();
      return res.status(upstream.status).json({
        configured: true,
        error: `Transcription provider error: ${errText.slice(0, 300)}`,
      });
    }

    const data = (await upstream.json()) as { text?: string };
    return res.status(200).json({
      configured: true,
      text: data.text ?? '',
      provider: groqKey ? 'groq-whisper' : 'openai-whisper',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected transcription error';
    return res.status(500).json({ configured: true, error: message });
  }
}
