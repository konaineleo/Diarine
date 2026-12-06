import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Lock, Sparkles, AlertCircle } from 'lucide-react';
import { AppShell } from '../components/ui/AppShell';
import { EmptyState } from '../components/ui/EmptyState';
import { LoadingSpinner } from '../components/ui/LoadingSpinner';
import { getLanguageOption } from '../constants/languages';
import { useAuth } from '../contexts/AuthContext';
import { fetchPublicProfileByUsername } from '../lib/diaryService';
import { formatRelativeTime, formatShortDate } from '../lib/formatters';
import type { PublicProfile, PublicThoughtFeedItem } from '../types/database';

export function PublicProfilePage() {
  const { username } = useParams<{ username: string }>();
  const { configured } = useAuth();

  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [thoughts, setThoughts] = useState<PublicThoughtFeedItem[]>([]);
  const [loading, setLoading] = useState(configured);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!username || !configured) return;
    let active = true;
    fetchPublicProfileByUsername(username)
      .then((res) => {
        if (!active) return;
        setProfile(res.profile);
        setThoughts(res.thoughts);
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(
            err instanceof Error ? err.message : 'Unable to load public profile.',
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [username, configured]);

  return (
    <AppShell>
      <div className="max-w-3xl mx-auto space-y-6">
        <Link
          to="/thoughts"
          className="inline-flex items-center gap-1.5 text-sm text-[#846E6B] hover:text-[#604B49]"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Little Thoughts</span>
        </Link>

        {loading ? (
          <LoadingSpinner label="Visiting profile…" />
        ) : errorMsg ? (
          <EmptyState
            icon={<AlertCircle className="w-6 h-6 text-[#9A544E]" />}
            title="Could not load profile"
            description={errorMsg}
            action={
              <Link
                to="/thoughts"
                className="rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0]"
              >
                Explore Little Thoughts
              </Link>
            }
          />
        ) : !profile ? (
          <EmptyState
            icon={<Lock className="w-6 h-6" />}
            title="This space is private or unavailable"
            description="Either this user keeps their profile private, or the username does not exist."
            action={
              <Link
                to="/thoughts"
                className="rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0]"
              >
                Explore Little Thoughts
              </Link>
            }
          />
        ) : (
          <div className="space-y-6">
            <section className="paper-card rounded-[2rem] p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center gap-5">
              {profile.avatar_url ? (
                <img
                  src={profile.avatar_url}
                  alt={profile.username}
                  className="w-20 h-20 rounded-full object-cover border border-[#604B49]/15 shrink-0"
                />
              ) : (
                <div className="w-20 h-20 rounded-full bg-[#C8B6D9]/45 flex items-center justify-center font-serif-display text-3xl font-semibold text-[#463533] shrink-0">
                  {profile.username[0].toUpperCase()}
                </div>
              )}
              <div className="space-y-1">
                <h1 className="font-serif-display text-3xl font-semibold text-[#463533]">
                  {profile.display_name || `@${profile.username}`}
                </h1>
                <p className="text-xs text-[#846E6B]">
                  @{profile.username} • Member since{' '}
                  {formatShortDate(profile.created_at)} • Speaks{' '}
                  {getLanguageOption(profile.preferred_language).label}
                </p>
                {profile.bio && (
                  <p className="text-sm text-[#604B49]/90 pt-1 leading-relaxed [overflow-wrap:anywhere]">
                    {profile.bio}
                  </p>
                )}
              </div>
            </section>

            <section className="space-y-4">
              <h2 className="font-serif-display text-2xl font-semibold text-[#463533] flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-[#7D6A9C]" />
                <span>Public Thoughts</span>
              </h2>

              {thoughts.length === 0 ? (
                <div className="paper-card rounded-3xl p-6 text-sm text-[#846E6B]">
                  No public thoughts shared under this username yet.
                </div>
              ) : (
                <div className="space-y-4">
                  {thoughts.map((t) => (
                    <article key={t.id} className="paper-card rounded-3xl p-6 space-y-2">
                      <div className="flex items-center justify-between text-xs text-[#846E6B]">
                        <span className="rounded-full bg-[#E8DCD2]/80 px-3 py-0.5 font-medium text-[#604B49]">
                          {t.category}
                        </span>
                        <span>{formatRelativeTime(t.created_at)}</span>
                      </div>
                      <p className="font-serif-display text-xl text-[#463533] leading-relaxed whitespace-pre-line [overflow-wrap:anywhere]">
                        {t.content}
                      </p>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </AppShell>
  );
}
