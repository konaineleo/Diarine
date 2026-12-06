import { useEffect, useState } from 'react';
import {
  Download,
  Share2,
  X,
  Check,
  Copy,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';

export type CardTemplateId =
  | 'warm-cream'
  | 'vintage-journal'
  | 'soft-lavender'
  | 'handwritten-note'
  | 'midnight-thoughts'
  | 'minimal-typography';

export type CardTypography = 'serif' | 'sans' | 'handwritten';

interface TemplateSpec {
  id: CardTemplateId;
  name: string;
  bg: string;
  surface: string;
  text: string;
  muted: string;
  accent: string;
  border: string;
  ruled?: boolean;
  doubleFrame?: boolean;
  tape?: boolean;
}

const TEMPLATES: TemplateSpec[] = [
  {
    id: 'warm-cream',
    name: 'Warm cream paper',
    bg: '#F5EEE5',
    surface: '#FAF6F0',
    text: '#463533',
    muted: '#846E6B',
    accent: '#D9AFA8',
    border: 'rgba(96, 75, 73, 0.16)',
  },
  {
    id: 'vintage-journal',
    name: 'Vintage journal',
    bg: '#EADCCB',
    surface: '#F3E8D8',
    text: '#4A372F',
    muted: '#7D6357',
    accent: '#B5844C',
    border: 'rgba(74, 55, 47, 0.28)',
    doubleFrame: true,
  },
  {
    id: 'soft-lavender',
    name: 'Soft lavender',
    bg: '#E8E0F0',
    surface: '#F4EFF9',
    text: '#463533',
    muted: '#7A688A',
    accent: '#C8B6D9',
    border: 'rgba(125, 106, 156, 0.28)',
  },
  {
    id: 'handwritten-note',
    name: 'Handwritten note',
    bg: '#FBF5EA',
    surface: '#FFFDF7',
    text: '#463533',
    muted: '#846E6B',
    accent: '#D9AFA8',
    border: 'rgba(96, 75, 73, 0.14)',
    ruled: true,
    tape: true,
  },
  {
    id: 'midnight-thoughts',
    name: 'Midnight thoughts',
    bg: '#2B2324',
    surface: '#352B2D',
    text: '#F5EEE5',
    muted: '#C8B6D9',
    accent: '#D9AFA8',
    border: 'rgba(245, 238, 229, 0.16)',
  },
  {
    id: 'minimal-typography',
    name: 'Minimal typography',
    bg: '#FAF6F0',
    surface: '#FAF6F0',
    text: '#3A2C2A',
    muted: '#8E7975',
    accent: '#604B49',
    border: 'rgba(96, 75, 73, 0.12)',
  },
];

interface ThoughtCardStudioProps {
  open: boolean;
  initialText: string;
  defaultAuthor?: string | null;
  category?: string;
  onClose: () => void;
}

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const paragraphs = text.split(/\n+/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i += 1) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

export function ThoughtCardStudio({
  open,
  initialText,
  defaultAuthor = null,
  category = 'Little Thoughts',
  onClose,
}: ThoughtCardStudioProps) {
  const { profile } = useAuth();
  const { toast } = useToast();

  const [text, setText] = useState(initialText);
  const [templateId, setTemplateId] = useState<CardTemplateId>('warm-cream');
  const [typography, setTypography] = useState<CardTypography>('serif');
  const [attributionMode, setAttributionMode] = useState<'username' | 'anonymous'>(
    defaultAuthor ? 'username' : 'anonymous',
  );
  const [customUsername, setCustomUsername] = useState(
    defaultAuthor || profile?.username || 'diarine_soul',
  );

  useEffect(() => {
    if (open) {
      setText(initialText);
      if (defaultAuthor) {
        setAttributionMode('username');
        setCustomUsername(defaultAuthor);
      } else {
        setAttributionMode('anonymous');
        if (profile?.username) setCustomUsername(profile.username);
      }
    }
  }, [open, initialText, defaultAuthor, profile?.username]);

  if (!open) return null;

  const tpl = TEMPLATES.find((t) => t.id === templateId) ?? TEMPLATES[0];
  const authorLabel =
    attributionMode === 'anonymous'
      ? '— anonymous soul'
      : `— @${customUsername.replace(/^@/, '') || 'writer'}`;

  const renderCardToBlob = async (): Promise<Blob> => {
    const canvas = document.createElement('canvas');
    const width = 1080;
    const height = 1350;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is unavailable in this browser.');

    // Outer background
    ctx.fillStyle = tpl.bg;
    ctx.fillRect(0, 0, width, height);

    // Inner surface card
    const pad = 76;
    const cardW = width - pad * 2;
    const cardH = height - pad * 2;
    ctx.fillStyle = tpl.surface;
    ctx.beginPath();
    ctx.roundRect(pad, pad, cardW, cardH, 36);
    ctx.fill();

    ctx.strokeStyle = tpl.border;
    ctx.lineWidth = 3;
    ctx.stroke();

    if (tpl.doubleFrame) {
      ctx.strokeStyle = tpl.border;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(pad + 18, pad + 18, cardW - 36, cardH - 36, 26);
      ctx.stroke();
    }

    if (tpl.ruled) {
      ctx.strokeStyle = 'rgba(96, 75, 73, 0.09)';
      ctx.lineWidth = 2;
      for (let y = pad + 180; y < height - pad - 150; y += 56) {
        ctx.beginPath();
        ctx.moveTo(pad + 64, y);
        ctx.lineTo(width - pad - 64, y);
        ctx.stroke();
      }
    }

    if (tpl.tape) {
      ctx.save();
      ctx.translate(width / 2, pad + 6);
      ctx.rotate(-0.04);
      ctx.fillStyle = 'rgba(217, 175, 168, 0.72)';
      ctx.fillRect(-100, -20, 200, 42);
      ctx.restore();
    }

    // Category pill
    ctx.fillStyle = tpl.muted;
    ctx.font = '500 26px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(category.toUpperCase(), pad + 72, pad + 112);

    // Accent line
    ctx.fillStyle = tpl.accent;
    ctx.fillRect(pad + 72, pad + 136, 84, 5);

    // Quote / Thought body
    const fontFamily =
      typography === 'serif'
        ? '"Cormorant Garamond", Georgia, serif'
        : typography === 'handwritten'
          ? '"Caveat", cursive'
          : '"Plus Jakarta Sans", sans-serif';
    const fontSize =
      text.length > 360 ? 36 : text.length > 220 ? 44 : typography === 'handwritten' ? 54 : 50;
    const lineHeight = Math.round(fontSize * 1.42);

    ctx.fillStyle = tpl.text;
    ctx.font = `500 ${fontSize}px ${fontFamily}`;

    const maxTextWidth = cardW - 144;
    const lines = wrapCanvasLines(ctx, text.trim() || 'A quiet thought.', maxTextWidth);
    const maxLines = 12;
    const visibleLines = lines.slice(0, maxLines);

    const totalTextHeight = visibleLines.length * lineHeight;
    let startY = Math.max(
      pad + 240,
      Math.round((height - totalTextHeight) / 2),
    );

    for (const line of visibleLines) {
      ctx.fillText(line, pad + 72, startY);
      startY += lineHeight;
    }

    // Author attribution
    ctx.fillStyle = tpl.muted;
    ctx.font = 'italic 32px "Cormorant Garamond", Georgia, serif';
    ctx.fillText(authorLabel, pad + 72, height - pad - 118);

    // Subtle diarine. branding footer
    ctx.strokeStyle = tpl.border;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pad + 72, height - pad - 86);
    ctx.lineTo(width - pad - 72, height - pad - 86);
    ctx.stroke();

    ctx.fillStyle = tpl.text;
    ctx.font = '600 32px "Cormorant Garamond", Georgia, serif';
    ctx.fillText('diarine.', pad + 72, height - pad - 40);

    ctx.fillStyle = tpl.muted;
    ctx.textAlign = 'right';
    ctx.font = '400 22px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(
      'Your voice. Your memories. Your little world.',
      width - pad - 72,
      height - pad - 42,
    );

    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Could not export image.'));
        },
        'image/png',
        1.0,
      );
    });
  };

  const handleDownload = async () => {
    try {
      const blob = await renderCardToBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `diarine-thought-${Date.now()}.png`;
      a.click();
      URL.revokeObjectURL(url);
      toast('Thought card downloaded as PNG.', 'success');
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Unable to download thought card.',
        'error',
      );
    }
  };

  const handleShareExternal = async () => {
    try {
      const blob = await renderCardToBlob();
      const file = new File([blob], 'diarine-thought.png', { type: 'image/png' });

      if (
        navigator.share &&
        navigator.canShare &&
        navigator.canShare({ files: [file] })
      ) {
        await navigator.share({
          title: 'diarine. — A Little Thought',
          text: `"${text}" ${authorLabel}`,
          files: [file],
        });
        return;
      }

      if (navigator.share) {
        await navigator.share({
          title: 'diarine. — A Little Thought',
          text: `"${text}" ${authorLabel}\n\nShared from diarine.`,
        });
        return;
      }

      await navigator.clipboard.writeText(`"${text}" ${authorLabel} — diarine.`);
      toast('Copied thought text to clipboard to share anywhere.', 'success');
    } catch {
      toast('Share cancelled or unavailable in this browser.', 'info');
    }
  };

  const fontPreviewClass =
    typography === 'serif'
      ? 'font-serif-display text-2xl sm:text-[26px]'
      : typography === 'handwritten'
        ? 'font-handwritten text-2xl sm:text-3xl'
        : 'text-base sm:text-lg';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="thought-card-studio-title"
      className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-[#463533]/45 p-3 sm:p-4 backdrop-blur-[2px] overflow-y-auto"
    >
      <div className="paper-card w-full max-w-4xl rounded-[2rem] p-5 sm:p-8 my-auto max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <div className="flex items-start justify-between gap-4 border-b border-[#604B49]/10 pb-4">
          <div>
            <h2
              id="thought-card-studio-title"
              className="font-serif-display text-2xl sm:text-3xl font-semibold text-[#463533] flex items-center gap-2"
            >
              <Sparkles className="w-5 h-5 text-[#7D6A9C]" />
              <span>Thought Card Studio</span>
            </h2>
            <p className="text-xs text-[#846E6B] mt-1">
              Turn a meaningful thought into a quiet, shareable journal card.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Thought Card Studio"
            className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-full p-2 text-[#846E6B] hover:bg-[#E8DCD2]/70 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 mt-6 items-start">
          {/* Live Card Preview */}
          <div className="lg:col-span-6 flex justify-center min-w-0">
            <div
              style={{ backgroundColor: tpl.bg }}
              className="w-full max-w-sm min-h-[300px] sm:min-h-0 sm:aspect-[4/5] rounded-3xl p-4 sm:p-5 flex shadow-md overflow-hidden transition-colors duration-300"
            >
              <div
                style={{
                  backgroundColor: tpl.surface,
                  borderColor: tpl.border,
                  color: tpl.text,
                }}
                className={`relative w-full h-full rounded-2xl border p-6 flex flex-col justify-between ${
                  tpl.doubleFrame ? 'ring-1 ring-inset ring-current/15' : ''
                } ${tpl.ruled ? 'journal-ruled' : ''}`}
              >
                {tpl.tape && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-2.5 left-1/2 -translate-x-1/2 w-20 h-5 bg-[#D9AFA8]/75 -rotate-2 rounded-xs"
                  />
                )}

                <div>
                  <span
                    style={{ color: tpl.muted }}
                    className="text-[10px] font-semibold uppercase tracking-[0.2em]"
                  >
                    {category}
                  </span>
                  <div
                    style={{ backgroundColor: tpl.accent }}
                    className="w-10 h-0.5 mt-2 rounded-full"
                  />
                </div>

                <p className={`${fontPreviewClass} leading-relaxed whitespace-pre-line [overflow-wrap:anywhere] my-auto py-3`}>
                  {text.trim() || 'A quiet thought.'}
                </p>

                <div className="space-y-3">
                  <p
                    style={{ color: tpl.muted }}
                    className="font-serif-display italic text-base"
                  >
                    {authorLabel}
                  </p>
                  <div
                    style={{ borderColor: tpl.border }}
                    className="border-t pt-2.5 flex items-center justify-between"
                  >
                    <span className="font-serif-display font-semibold text-base lowercase">
                      diarine.
                    </span>
                    <span style={{ color: tpl.muted }} className="text-[9px]">
                      Your little world
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Customization Controls */}
          <div className="lg:col-span-6 space-y-5">
            <div>
              <label
                htmlFor="card-text-edit"
                className="block text-xs font-medium uppercase tracking-wider text-[#846E6B] mb-1.5"
              >
                Card Text
              </label>
              <textarea
                id="card-text-edit"
                rows={3}
                maxLength={500}
                value={text}
                onChange={(e) => setText(e.target.value)}
                className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 p-3 text-sm text-[#463533] focus:outline-none focus:border-[#604B49]"
              />
            </div>

            {/* Templates */}
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-[#846E6B] mb-2">
                Paper & Atmosphere
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {TEMPLATES.map((t) => {
                  const selected = t.id === templateId;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTemplateId(t.id)}
                      className={`flex items-center gap-2 rounded-2xl px-3 py-2 text-xs border text-left transition-all ${
                        selected
                          ? 'border-[#604B49] bg-[#E8DCD2]/70 font-medium text-[#463533]'
                          : 'border-[#604B49]/15 bg-[#FAF6F0] text-[#604B49] hover:bg-[#E8DCD2]/40'
                      }`}
                    >
                      <span
                        style={{ backgroundColor: t.bg }}
                        className="w-4 h-4 rounded-full border border-[#604B49]/25 shrink-0 flex items-center justify-center"
                      >
                        {selected && <Check className="w-2.5 h-2.5 text-[#604B49]" />}
                      </span>
                      <span className="truncate">{t.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Typography */}
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-[#846E6B] mb-2">
                Typography
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(
                  [
                    { id: 'serif', label: 'Journal Serif' },
                    { id: 'sans', label: 'Clean Sans' },
                    { id: 'handwritten', label: 'Handwritten' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setTypography(opt.id)}
                    className={`rounded-full py-2 px-3 text-xs border transition-all ${
                      typography === opt.id
                        ? 'bg-[#604B49] text-[#FAF6F0] border-[#604B49]'
                        : 'bg-[#F5EEE5] text-[#604B49] border-[#604B49]/15'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Attribution */}
            <div className="space-y-2">
              <p className="text-xs font-medium uppercase tracking-wider text-[#846E6B]">
                Attribution
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setAttributionMode('anonymous')}
                  className={`rounded-full px-4 py-1.5 text-xs border ${
                    attributionMode === 'anonymous'
                      ? 'bg-[#C8B6D9]/45 border-[#7D6A9C] font-medium'
                      : 'bg-[#F5EEE5] border-[#604B49]/15'
                  }`}
                >
                  Anonymous soul
                </button>
                <button
                  type="button"
                  onClick={() => setAttributionMode('username')}
                  className={`rounded-full px-4 py-1.5 text-xs border ${
                    attributionMode === 'username'
                      ? 'bg-[#D9AFA8]/45 border-[#9A544E] font-medium'
                      : 'bg-[#F5EEE5] border-[#604B49]/15'
                  }`}
                >
                  Include username
                </button>
              </div>
              {attributionMode === 'username' && (
                <input
                  type="text"
                  value={customUsername}
                  onChange={(e) => setCustomUsername(e.target.value)}
                  placeholder="your_username"
                  className="w-full rounded-full bg-[#F5EEE5] border border-[#604B49]/15 px-4 py-1.5 text-xs text-[#463533]"
                />
              )}
            </div>

            {/* Actions */}
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => void handleDownload()}
                className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39]"
              >
                <Download className="w-4 h-4" />
                <span>Download PNG</span>
              </button>
              <button
                type="button"
                onClick={() => void handleShareExternal()}
                className="inline-flex items-center gap-2 rounded-full bg-[#E8DCD2] px-5 py-2.5 text-xs font-medium text-[#604B49] hover:bg-[#DDD0C4]"
              >
                <Share2 className="w-4 h-4" />
                <span>Share Externally</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(`"${text}" ${authorLabel}`);
                  toast('Copied thought to clipboard.', 'success');
                }}
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs text-[#846E6B] hover:text-[#604B49]"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy text</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
