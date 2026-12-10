import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Mic,
  Square,
  Lock,
  Sparkles,
  BookOpen,
  Heart,
  Languages,
  Clock,
  ShieldCheck,
  Image as ImageIcon,
  ArrowRight,
  AlertCircle,
} from 'lucide-react';
import { BrandLogo } from '../components/ui/BrandLogo';
import { SetupBanner } from '../components/ui/SetupBanner';
import { SUPPORTED_LANGUAGES } from '../constants/languages';
import { useAuth } from '../contexts/AuthContext';
import { useVoiceRecorder } from '../hooks/useVoiceRecorder';
import {
  isPasswordRecoveryCallback,
  parseAuthCallbackError,
} from '../lib/authHelpers';
import { fetchPublicThoughts } from '../lib/diaryService';
import { formatDuration, formatRelativeTime } from '../lib/formatters';
import type { PublicThoughtFeedItem } from '../types/database';

const SAMPLE_JOURNAL_CARDS = [
  {
    lang: 'Telugu • తెలుగు',
    date: 'October 14 • Evening',
    mood: 'Peaceful',
    moodColor: '#DCE8E1',
    dir: 'ltr' as const,
    title: 'వర్షం తర్వాత ప్రశాంతత',
    excerpt:
      'ఈరోజు సాయంత్రం వర్షం ఆగిన తర్వాత బాల్కనీలో కూర్చుని టీ తాగుతుంటే మనసుకు చాలా ప్రశాంతంగా అనిపించింది. చిన్న చిన్న విషయాల్లోనే నిజమైన ఆనందం ఉంటుంది.',
  },
  {
    lang: 'Hindi • हिन्दी',
    date: 'November 2 • Late Night',
    mood: 'Grateful',
    moodColor: '#E9DDD0',
    dir: 'ltr' as const,
    title: 'माँ के हाथ की चाय',
    excerpt:
      'बहुत दिनों बाद आज घर की बातें याद आईं। कभी-कभी बोल देने से दिल कितना हल्का हो जाता है, बिना किसी को कुछ समझाए।',
  },
  {
    lang: 'Urdu • اردو',
    date: 'November 19 • Quiet Dawn',
    mood: 'Hopeful',
    moodColor: '#DFD7EB',
    dir: 'rtl' as const,
    title: 'صبح کی خاموشی',
    excerpt:
      'آج دل بہت ہلکا محسوس ہو رہا ہے۔ کچھ احساسات لکھنے سے زیادہ بولنے میں آسان ہوتے ہیں، اور یہاں میری آواز محفوظ ہے۔',
  },
];

export function LandingPage() {
  const { user, configured, isPasswordRecovery } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    const callbackError = parseAuthCallbackError(location.search, location.hash);
    if (callbackError && !user) {
      navigate('/auth', {
        replace: true,
        state: { authCallbackError: callbackError },
      });
      return;
    }
    if (
      !callbackError &&
      (isPasswordRecovery || isPasswordRecoveryCallback(location.search, location.hash))
    ) {
      navigate(
        {
          pathname: '/reset-password',
          search: location.search,
          hash: location.hash,
        },
        { replace: true },
      );
    }
  }, [user, isPasswordRecovery, location.search, location.hash, navigate]);
  const [previewLang, setPreviewLang] = useState<string>('en-US');
  const [previewText, setPreviewText] = useState<string>('');
  const [communityPreview, setCommunityPreview] = useState<PublicThoughtFeedItem[]>([]);
  const [communityLoading, setCommunityLoading] = useState<boolean>(false);

  const handlePreviewTranscript = useCallback((segment: string) => {
    setPreviewText((prev) => (prev.trim() ? `${prev.trim()} ${segment}` : segment));
  }, []);

  const previewRecorder = useVoiceRecorder({
    language: previewLang,
    onFinalTranscript: handlePreviewTranscript,
    e2eeEnabled: false,
  });

  useEffect(() => {
    if (!configured) return;
    let active = true;
    setCommunityLoading(true);
    fetchPublicThoughts({ limit: 3 })
      .then((rows) => {
        if (active) setCommunityPreview(rows);
      })
      .catch(() => {
        // ignore preview fetch error on public landing
      })
      .finally(() => {
        if (active) setCommunityLoading(false);
      });
    return () => {
      active = false;
    };
  }, [configured]);

  const isRecording = previewRecorder.status === 'recording';

  return (
    <div className="min-h-screen bg-[#F5EEE5] paper-grain text-[#604B49]">
      <SetupBanner />

      {/* Top Landing Header */}
      <header className="sticky top-0 z-30 border-b border-[#604B49]/10 bg-[#F5EEE5]/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-4">
          <BrandLogo to="/" size="md" />
          <nav className="hidden md:flex items-center gap-4 lg:gap-6 text-sm text-[#846E6B] whitespace-nowrap">
            <a href="#features" className="hover:text-[#604B49] transition-colors">
              Features
            </a>
            <a href="#voice-preview" className="hover:text-[#604B49] transition-colors">
              Voice Preview
            </a>
            <a href="#privacy" className="hover:text-[#604B49] transition-colors">
              Privacy
            </a>
            <Link to="/thoughts" className="hover:text-[#604B49] transition-colors">
              Little Thoughts
            </Link>
          </nav>
          <div className="flex items-center gap-2.5">
            {user ? (
              <Link
                to="/dashboard"
                className="rounded-full bg-[#604B49] px-5 py-2 text-sm font-medium text-[#FAF6F0] hover:bg-[#4D3B39] transition-colors"
              >
                Open My Diary
              </Link>
            ) : (
              <>
                <Link
                  to="/auth"
                  className="whitespace-nowrap rounded-full px-2.5 sm:px-4 py-2 text-xs sm:text-sm font-medium text-[#604B49] hover:bg-[#E8DCD2]/70 transition-colors"
                >
                  Sign in
                </Link>
                <Link
                  to="/auth?mode=signup"
                  className="whitespace-nowrap rounded-full bg-[#604B49] px-3 sm:px-5 py-2 text-xs sm:text-sm font-medium text-[#FAF6F0] hover:bg-[#4D3B39] transition-colors"
                >
                  Start Your Diary
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-12 pb-16 md:pt-20 md:pb-24">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          <div className="lg:col-span-7 space-y-6">
            <span className="inline-flex items-center gap-2 rounded-full bg-[#E8DCD2]/80 border border-[#604B49]/10 px-4 py-1.5 text-xs font-medium text-[#604B49]">
              <Sparkles className="w-3.5 h-3.5 text-[#7D6A9C]" />
              <span>A little space to be yourself</span>
            </span>

            <h1 className="font-serif-display text-4xl sm:text-5xl lg:text-6xl font-semibold tracking-tight text-[#463533] leading-[1.08]">
              Your thoughts deserve a place.
            </h1>

            <p className="text-base sm:text-lg text-[#604B49]/85 leading-relaxed max-w-xl">
              Speak your heart out. Write in your own language. Save the little
              moments. Share only what you want.
            </p>

            <p className="font-handwritten text-2xl text-[#846E6B]">
              “Some feelings are easier to speak than to write.”
            </p>

            <div className="flex flex-wrap items-center gap-3.5 pt-2">
              <Link
                to={user ? '/speak' : '/auth?mode=signup'}
                className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-7 py-3.5 text-sm font-medium text-[#FAF6F0] shadow-md hover:bg-[#4D3B39] transition-all"
              >
                <Mic className="w-4 h-4" />
                <span>Start Your Diary</span>
              </Link>
              <Link
                to="/thoughts"
                className="inline-flex items-center gap-2 rounded-full bg-[#FAF6F0] border border-[#604B49]/20 px-7 py-3.5 text-sm font-medium text-[#604B49] hover:bg-[#E8DCD2]/60 transition-all"
              >
                <span>Explore Thoughts</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-2 text-xs text-[#846E6B]">
              <span className="inline-flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-[#5D8570]" /> Private by default
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Languages className="w-3.5 h-3.5 text-[#7D6A9C]" /> English, Telugu, Hindi, Urdu & more
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Heart className="w-3.5 h-3.5 text-[#9A544E]" /> Anonymous or public sharing
              </span>
            </div>
          </div>

          {/* Journal-Inspired Hero Illustration */}
          <div className="lg:col-span-5">
            <div className="paper-card rounded-[2rem] p-6 sm:p-8 relative overflow-hidden animate-float-slow">
              <div className="absolute -top-10 -right-10 w-36 h-36 rounded-full bg-[#C8B6D9]/25 blur-xl" />
              <div className="absolute -bottom-10 -left-10 w-36 h-36 rounded-full bg-[#D9AFA8]/25 blur-xl" />

              <svg
                viewBox="0 0 380 320"
                className="w-full h-auto relative z-10"
                role="img"
                aria-label="An open linen journal with gentle soundwaves turning into handwritten ink and pressed botanicals"
              >
                {/* Desk shadow */}
                <ellipse cx="190" cy="282" rx="145" ry="16" fill="#E8DCD2" opacity="0.85" />
                {/* Open Journal Cover */}
                <rect x="38" y="46" width="304" height="222" rx="18" fill="#604B49" />
                {/* Left Page */}
                <rect x="48" y="54" width="140" height="206" rx="10" fill="#FAF6F0" />
                {/* Right Page */}
                <rect x="192" y="54" width="140" height="206" rx="10" fill="#F5EEE5" />
                {/* Center Binding */}
                <rect x="187" y="54" width="6" height="206" fill="#D5C6BA" />
                {/* Bookmark Ribbon */}
                <path d="M225 54V286L235 274L245 286V54Z" fill="#D9AFA8" />

                {/* Ruled Lines Left */}
                <g stroke="#604B49" strokeOpacity="0.14" strokeWidth="1.3">
                  <line x1="66" y1="92" x2="168" y2="92" />
                  <line x1="66" y1="114" x2="168" y2="114" />
                  <line x1="66" y1="136" x2="168" y2="136" />
                  <line x1="66" y1="158" x2="168" y2="158" />
                  <line x1="66" y1="180" x2="168" y2="180" />
                  <line x1="66" y1="202" x2="150" y2="202" />
                </g>

                {/* Voice Waveform Emblem on Left Page */}
                <rect x="76" y="102" width="84" height="58" rx="14" fill="#E8DCD2" />
                <g strokeLinecap="round" strokeWidth="4">
                  <line x1="94" y1="126" x2="94" y2="136" stroke="#C8B6D9" />
                  <line x1="106" y1="118" x2="106" y2="144" stroke="#604B49" />
                  <line x1="118" y1="112" x2="118" y2="150" stroke="#D9AFA8" />
                  <line x1="130" y1="120" x2="130" y2="142" stroke="#604B49" />
                  <line x1="142" y1="125" x2="142" y2="137" stroke="#C8B6D9" />
                </g>

                {/* Pressed Lavender Sprig on Right Page */}
                <path
                  d="M276 218C276 184 282 145 292 106"
                  stroke="#5D8570"
                  strokeWidth="2"
                  strokeLinecap="round"
                  fill="none"
                />
                <circle cx="292" cy="105" r="5" fill="#C8B6D9" />
                <circle cx="284" cy="120" r="4.5" fill="#C8B6D9" />
                <circle cx="296" cy="124" r="4.5" fill="#C8B6D9" />
                <circle cx="281" cy="138" r="4.5" fill="#C8B6D9" />
                <circle cx="292" cy="142" r="4.5" fill="#C8B6D9" />
                <circle cx="278" cy="156" r="4" fill="#C8B6D9" />
                {/* Tape */}
                <rect
                  x="262"
                  y="176"
                  width="32"
                  height="10"
                  rx="2"
                  transform="rotate(-14 262 176)"
                  fill="#D9AFA8"
                  fillOpacity="0.65"
                />

                {/* Handwritten Text Hints */}
                <text
                  x="208"
                  y="90"
                  fill="#604B49"
                  fontSize="13"
                  fontFamily="Caveat, cursive"
                >
                  Dear today,
                </text>
                <g stroke="#604B49" strokeOpacity="0.22" strokeWidth="1.4" strokeLinecap="round">
                  <line x1="208" y1="108" x2="262" y2="108" />
                  <line x1="208" y1="126" x2="255" y2="126" />
                  <line x1="208" y1="144" x2="258" y2="144" />
                </g>
              </svg>

              <div className="mt-4 flex items-center justify-between text-xs text-[#846E6B] border-t border-[#604B49]/10 pt-3">
                <span className="font-serif-display italic text-sm text-[#604B49]">
                  diarine. personal edition
                </span>
                <span>Private • Multilingual</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Microphone Preview */}
      <section id="voice-preview" className="max-w-5xl mx-auto px-4 sm:px-6 py-12">
        <div className="paper-card rounded-[2rem] p-6 sm:p-10">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#604B49]/10 pb-6">
            <div>
              <p className="text-xs font-medium uppercase tracking-widest text-[#846E6B]">
                Live Microphone Preview
              </p>
              <h2 className="font-serif-display text-3xl font-semibold text-[#463533] mt-1">
                Try speaking a thought right here
              </h2>
              <p className="text-sm text-[#846E6B] mt-1">
                Nothing on this preview is stored or uploaded. Pick your language and press the microphone.
              </p>
            </div>

            <select
              aria-label="Preview language"
              value={previewLang}
              disabled={isRecording}
              onChange={(e) => setPreviewLang(e.target.value)}
              className="rounded-full bg-[#F5EEE5] border border-[#604B49]/20 px-4 py-2 text-sm text-[#604B49] focus:outline-none self-start md:self-auto"
            >
              {SUPPORTED_LANGUAGES.slice(0, 8).map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label} — {l.nativeName}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center pt-6">
            <div className="md:col-span-5 flex flex-col items-center text-center p-4 rounded-2xl bg-[#F5EEE5]/80 border border-[#604B49]/10">
              <button
                type="button"
                onClick={() =>
                  isRecording
                    ? previewRecorder.stopRecording()
                    : void previewRecorder.startRecording()
                }
                aria-label={isRecording ? 'Stop preview microphone' : 'Start preview microphone'}
                className={`w-16 h-16 rounded-full flex items-center justify-center shadow-md transition-all active:scale-95 ${
                  isRecording
                    ? 'bg-[#9A544E] text-[#FAF6F0]'
                    : 'bg-[#604B49] text-[#FAF6F0] hover:bg-[#4D3B39]'
                }`}
              >
                {isRecording ? (
                  <Square className="w-6 h-6 fill-current" />
                ) : (
                  <Mic className="w-7 h-7" />
                )}
              </button>

              <div className="mt-4 flex items-center gap-1 h-8" aria-hidden="true">
                {previewRecorder.levels.map((lvl, idx) => (
                  <span
                    key={idx}
                    style={{ height: `${Math.round(lvl * 30)}px` }}
                    className={`w-1 rounded-full transition-all duration-100 ${
                      isRecording ? 'bg-[#604B49]' : 'bg-[#D5C6BA]'
                    }`}
                  />
                ))}
              </div>

              <p className="mt-2 text-xs text-[#846E6B]">
                {isRecording
                  ? `Listening (${formatDuration(previewRecorder.durationSeconds)})`
                  : 'Press to test your microphone'}
              </p>

              {(previewRecorder.sttNotice ||
                previewRecorder.status === 'denied' ||
                previewRecorder.status === 'unsupported' ||
                previewRecorder.status === 'error') && (
                <p className="mt-3 text-[11px] text-[#9A544E] flex items-start gap-1.5 text-left">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>
                    {previewRecorder.status === 'denied' ||
                    previewRecorder.status === 'unsupported' ||
                    previewRecorder.status === 'error'
                      ? previewRecorder.statusMessage
                      : previewRecorder.sttNotice}
                  </span>
                </p>
              )}
            </div>

            <div className="md:col-span-7 space-y-3">
              <textarea
                rows={5}
                value={previewText}
                onChange={(e) => setPreviewText(e.target.value)}
                placeholder="Your spoken words appear here in real time in browsers with Web Speech API support—or you can type freely…"
                className="w-full rounded-2xl bg-[#F5EEE5]/70 border border-[#604B49]/15 p-4 text-sm text-[#463533] placeholder:text-[#846E6B]/60 focus:outline-none focus:border-[#604B49]"
              />
              {previewRecorder.interimTranscript && (
                <p className="text-xs italic text-[#846E6B]">
                  Hearing: {previewRecorder.interimTranscript}…
                </p>
              )}
              <div className="flex items-center justify-between text-xs text-[#846E6B]">
                <span>Original language is preserved—never auto-translated.</span>
                {previewText && (
                  <button
                    type="button"
                    onClick={() => setPreviewText('')}
                    className="text-[#604B49] hover:underline"
                  >
                    Clear preview
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Diary Entries Preview */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 py-14">
        <div className="text-center max-w-2xl mx-auto mb-10">
          <p className="text-xs font-medium uppercase tracking-widest text-[#846E6B]">
            Your Language, Your Voice
          </p>
          <h2 className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533] mt-2">
            Pages that feel like home
          </h2>
          <p className="text-sm text-[#846E6B] mt-2">
            Whether you think in Telugu, Hindi, Urdu, or English, diarine. keeps your words just as you spoke them. (Illustrative examples below.)
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {SAMPLE_JOURNAL_CARDS.map((card) => (
            <article
              key={card.title}
              className="paper-card rounded-3xl p-6 flex flex-col justify-between hover:-translate-y-1 transition-transform duration-300"
            >
              <div>
                <div className="flex items-center justify-between gap-2 text-xs text-[#846E6B] mb-3">
                  <span>{card.date}</span>
                  <span
                    style={{ backgroundColor: card.moodColor }}
                    className="rounded-full px-2.5 py-0.5 text-[11px] font-medium text-[#463533]"
                  >
                    {card.mood}
                  </span>
                </div>
                <h3
                  dir={card.dir}
                  className="font-serif-display text-2xl font-semibold text-[#463533]"
                >
                  {card.title}
                </h3>
                <p
                  dir={card.dir}
                  className="mt-3 text-sm leading-relaxed text-[#604B49]/90"
                >
                  {card.excerpt}
                </p>
              </div>

              <div className="mt-5 pt-3 border-t border-[#604B49]/10 flex items-center justify-between text-[11px] text-[#846E6B]">
                <span>{card.lang}</span>
                <span className="inline-flex items-center gap-1 text-[#5D8570]">
                  <Lock className="w-3 h-3" /> Private
                </span>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Feature Explanations */}
      <section id="features" className="max-w-6xl mx-auto px-4 sm:px-6 py-14">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {[
            {
              icon: Mic,
              bg: 'bg-[#D9AFA8]/35',
              title: 'Voice Journaling',
              desc: 'Press record and speak naturally. Live transcription in your language with editable journal pages and optional audio keepsakes.',
            },
            {
              icon: BookOpen,
              bg: 'bg-[#E8DCD2]',
              title: 'My Diary & Moods',
              desc: 'Organize private pages with gentle mood check-ins, calendar browsing, tags, photos, and favorite memories.',
            },
            {
              icon: Sparkles,
              bg: 'bg-[#C8B6D9]/35',
              title: 'Little Thoughts',
              desc: 'When you choose to share a single thought, post it anonymously or with your username in a calm, metric-free space.',
            },
            {
              icon: ImageIcon,
              bg: 'bg-[#DCE8E1]/70',
              title: 'Thought Cards & Memory Lane',
              desc: 'Turn meaningful reflections into paper-inspired PNG cards, and revisit "On this day" memories from your past.',
            },
          ].map((feat) => {
            const Icon = feat.icon;
            return (
              <div key={feat.title} className="paper-card rounded-3xl p-6 space-y-3">
                <div
                  className={`w-11 h-11 rounded-2xl ${feat.bg} flex items-center justify-center text-[#604B49]`}
                >
                  <Icon className="w-5 h-5" />
                </div>
                <h3 className="font-serif-display text-2xl font-semibold text-[#463533]">
                  {feat.title}
                </h3>
                <p className="text-sm leading-relaxed text-[#846E6B]">{feat.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Community Preview */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 py-14">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
          <div>
            <p className="text-xs font-medium uppercase tracking-widest text-[#846E6B]">
              Little Thoughts Community
            </p>
            <h2 className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533] mt-1">
              Quiet voices shared intentionally
            </h2>
          </div>
          <Link
            to="/thoughts"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#604B49] hover:underline"
          >
            <span>Browse all thoughts</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>

        {communityLoading ? (
          <div className="paper-card rounded-3xl p-8 text-center text-sm text-[#846E6B]">
            Loading recent community thoughts…
          </div>
        ) : communityPreview.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {communityPreview.map((item) => (
              <div
                key={item.id}
                className="paper-card rounded-3xl p-6 flex flex-col justify-between min-w-0"
              >
                <div className="min-w-0">
                  <span className="inline-block rounded-full bg-[#E8DCD2]/80 px-3 py-0.5 text-[11px] font-medium text-[#604B49]">
                    {item.category}
                  </span>
                  <p className="mt-4 font-serif-display text-xl leading-relaxed text-[#463533] [overflow-wrap:anywhere]">
                    “{item.content}”
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-[#604B49]/10 flex items-center justify-between text-xs text-[#846E6B]">
                  <span>
                    {item.visibility === 'anonymous'
                      ? 'anonymous soul'
                      : `@${item.author_username || 'writer'}`}
                  </span>
                  <span>{formatRelativeTime(item.created_at)}</span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="paper-card rounded-3xl p-8 text-center">
            <p className="font-serif-display text-2xl text-[#463533]">
              A calm space waiting for the first shared reflection.
            </p>
            <p className="text-sm text-[#846E6B] mt-2">
              Explore Little Thoughts or share one of your own—anonymously or under your pen name.
            </p>
            <Link
              to="/thoughts"
              className="mt-5 inline-flex items-center gap-2 rounded-full bg-[#E8DCD2] px-5 py-2.5 text-xs font-medium text-[#604B49] hover:bg-[#DDD0C4] transition-colors"
            >
              <span>Visit Little Thoughts</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}
      </section>

      {/* Privacy Promise */}
      <section id="privacy" className="max-w-5xl mx-auto px-4 sm:px-6 py-14">
        <div className="rounded-[2rem] bg-[#E8DCD2]/75 border border-[#604B49]/12 p-8 sm:p-12 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#FAF6F0] flex items-center justify-center mx-auto text-[#5D8570] shadow-xs">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h2 className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533]">
            Heard, without feeling watched.
          </h2>
          <p className="text-sm sm:text-base text-[#604B49]/85 max-w-2xl mx-auto leading-relaxed">
            Every diary entry, audio note, and photo you save is private by default and
            protected by Row Level Security. diarine. never automatically publishes
            your diary—you always decide if, when, and how a single thought is shared.
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-6 text-xs text-[#604B49]">
            <span className="inline-flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5" /> Strict per-user database isolation
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" /> Private Memory Lane
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Heart className="w-3.5 h-3.5" /> True identity masking on anonymous posts
            </span>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-[#604B49]/12 bg-[#FAF6F0]/60 mt-10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <BrandLogo to="/" size="md" showTagline />
          <div className="flex flex-wrap items-center gap-5 text-sm text-[#846E6B]">
            <Link to="/auth?mode=signup" className="hover:text-[#604B49]">
              Start Your Diary
            </Link>
            <Link to="/thoughts" className="hover:text-[#604B49]">
              Little Thoughts
            </Link>
            <Link to="/auth" className="hover:text-[#604B49]">
              Sign In
            </Link>
            <a href="#privacy" className="hover:text-[#604B49]">
              Privacy Promise
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
