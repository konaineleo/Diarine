import { useNavigate, useSearchParams } from 'react-router-dom';
import { AppShell } from '../components/ui/AppShell';
import { VoiceJournalStudio } from '../components/voice/VoiceJournalStudio';
import { formatJournalDate } from '../lib/formatters';

export function SpeakWritePage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const initialMode = searchParams.get('mode') === 'text' ? 'text' : 'voice';

  return (
    <AppShell>
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="space-y-1">
          <p className="text-xs font-medium uppercase tracking-widest text-[#846E6B]">
            {formatJournalDate(new Date())}
          </p>
          <h1 className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533]">
            Your voice, your page
          </h1>
          <p className="text-sm text-[#846E6B]">
            Speak naturally in your language or type quietly. Everything you save stays private unless you explicitly choose otherwise.
          </p>
        </div>

        <VoiceJournalStudio
          initialMode={initialMode}
          onSaved={(entry) => navigate(`/diary/${entry.id}`)}
        />
      </div>
    </AppShell>
  );
}
