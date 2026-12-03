import { AlertTriangle } from 'lucide-react';
import { isSupabaseConfigured } from '../../lib/supabase';

export function SetupBanner() {
  if (isSupabaseConfigured) return null;

  return (
    <div className="bg-[#D9AFA8]/30 border-b border-[#604B49]/15 px-4 py-3 text-xs sm:text-sm text-[#604B49]">
      <div className="max-w-6xl mx-auto flex items-start sm:items-center gap-2.5">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 sm:mt-0 text-[#9A544E]" />
        <p>
          <strong>Backend setup required:</strong> Add{' '}
          <code className="px-1.5 py-0.5 rounded bg-[#FAF6F0] text-[#604B49]">
            VITE_SUPABASE_URL
          </code>{' '}
          and{' '}
          <code className="px-1.5 py-0.5 rounded bg-[#FAF6F0] text-[#604B49]">
            VITE_SUPABASE_ANON_KEY
          </code>{' '}
          to <code className="px-1.5 py-0.5 rounded bg-[#FAF6F0]">.env</code> and run{' '}
          <code className="px-1.5 py-0.5 rounded bg-[#FAF6F0]">
            supabase/migrations/001_initial_schema.sql
          </code>{' '}
          in Supabase to enable accounts, private diaries, and Little Thoughts.
        </p>
      </div>
    </div>
  );
}
