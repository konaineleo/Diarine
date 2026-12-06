import { useContext, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Camera,
  Lock,
  Globe,
  LogOut,
  KeyRound,
  Trash2,
  Loader2,
  ExternalLink,
  Sparkles,
} from 'lucide-react';
import { DiarySecurityCard } from '../components/crypto/DiarySecurityCard';
import { AppShell } from '../components/ui/AppShell';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { LoadingSpinner } from '../components/ui/LoadingSpinner';
import { SUPPORTED_LANGUAGES } from '../constants/languages';
import { useAuth } from '../contexts/AuthContext';
import { DiaryLockContext } from '../contexts/useDiaryLock';
import { useToast } from '../contexts/ToastContext';
import {
  deletePublicThought,
  fetchOwnPublicThoughts,
  updateUserProfile,
  uploadAvatar,
} from '../lib/diaryService';
import { signOutWithImmediateLock } from '../lib/lockUiCleanup';
import { formatRelativeTime } from '../lib/formatters';
import type { ThoughtCategory, ThoughtVisibility } from '../types/database';

interface OwnThoughtRow {
  id: string;
  content: string;
  category: ThoughtCategory;
  visibility: ThoughtVisibility;
  language: string;
  created_at: string;
}

export function ProfilePage() {
  const {
    user,
    profile,
    configured,
    isDevPreview,
    refreshProfile,
    signOut,
    sendPasswordReset,
  } = useAuth();
  const { toast } = useToast();
  const lockCtx = useContext(DiaryLockContext);
  const navigate = useNavigate();
  const canLoad = configured || isDevPreview;

  const [username, setUsername] = useState(profile?.username || '');
  const [displayName, setDisplayName] = useState(profile?.display_name || '');
  const [bio, setBio] = useState(profile?.bio || '');
  const [preferredLanguage, setPreferredLanguage] = useState(
    profile?.preferred_language || 'en-US',
  );
  const [isPublic, setIsPublic] = useState(profile?.is_public ?? false);
  const [saving, setSaving] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);

  const [ownThoughts, setOwnThoughts] = useState<OwnThoughtRow[]>([]);
  const [loadingThoughts, setLoadingThoughts] = useState(canLoad);
  const [deleteThoughtId, setDeleteThoughtId] = useState<string | null>(null);
  const [deletingThought, setDeletingThought] = useState(false);

  useEffect(() => {
    if (profile) {
      setUsername(profile.username);
      setDisplayName(profile.display_name || '');
      setBio(profile.bio || '');
      setPreferredLanguage(profile.preferred_language || 'en-US');
      setIsPublic(profile.is_public);
    }
  }, [profile]);

  useEffect(() => {
    if (!user || !canLoad) return;
    let active = true;
    fetchOwnPublicThoughts(user.id)
      .then((rows) => {
        if (active) setOwnThoughts(rows);
      })
      .catch((err) => {
        if (active) {
          toast(
            err instanceof Error ? err.message : 'Unable to load shared thoughts.',
            'error',
          );
        }
      })
      .finally(() => {
        if (active) setLoadingThoughts(false);
      });
    return () => {
      active = false;
    };
  }, [user, canLoad, toast]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const cleanUser = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (cleanUser.length < 2) {
      toast('Username must be at least 2 characters (letters, numbers, underscores).', 'error');
      return;
    }

    setSaving(true);
    try {
      await updateUserProfile(user.id, {
        username: cleanUser,
        display_name: displayName.trim() || null,
        bio: bio.trim(),
        preferred_language: preferredLanguage,
        is_public: isPublic,
      });
      await refreshProfile();
      toast('Profile & privacy settings saved.', 'success');
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Unable to save profile changes.',
        'error',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleAvatarChange = async (file: File | null) => {
    if (!user || !file) return;
    if (!file.type.startsWith('image/')) {
      toast('Please choose an image file.', 'info');
      return;
    }
    setUploadingAvatar(true);
    try {
      const publicUrl = await uploadAvatar(user.id, file);
      await updateUserProfile(user.id, { avatar_url: publicUrl });
      await refreshProfile();
      toast('Profile picture updated.', 'success');
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Unable to upload profile picture.',
        'error',
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleResetPassword = async () => {
    if (isDevPreview) {
      toast('Password reset is unavailable in Development Preview Mode.', 'info');
      return;
    }
    if (!user?.email) return;
    const res = await sendPasswordReset(user.email);
    if (res.error) {
      toast(res.error, 'error');
    } else {
      toast(`Password reset link sent to ${user.email}.`, 'success');
    }
  };

  const handleSignOut = async () => {
    const result = await signOutWithImmediateLock(() => lockCtx?.lockDiary(), signOut);
    if (result.signedOut) {
      toast('Signed out safely.', 'info');
      navigate('/', { replace: true });
    } else {
      toast('Diary locked locally, but sign-out did not complete cleanly. Please retry.', 'error');
    }
  };

  const handleDeleteOwnThought = async () => {
    if (!user || !deleteThoughtId) return;
    setDeletingThought(true);
    try {
      await deletePublicThought(deleteThoughtId, user.id);
      setOwnThoughts((prev) => prev.filter((t) => t.id !== deleteThoughtId));
      setDeleteThoughtId(null);
      toast('Thought removed from Little Thoughts.', 'success');
    } catch {
      toast('Could not delete thought.', 'error');
    } finally {
      setDeletingThought(false);
    }
  };

  return (
    <AppShell>
      <div className="max-w-4xl mx-auto space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533]">
              Your Profile
            </h1>
            <p className="text-sm text-[#846E6B] mt-1">
              Shape how you appear in Little Thoughts and manage your private diary preferences.
            </p>
          </div>
          {isPublic && profile?.username && (
            <Link
              to={`/u/${profile.username}`}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#E8DCD2] px-4 py-2 text-xs font-medium text-[#604B49] hover:bg-[#DDD0C4] self-start sm:self-auto"
            >
              <span>View Public Profile</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
          {/* Profile & Privacy Form */}
          <form
            onSubmit={(e) => void handleSaveProfile(e)}
            className="lg:col-span-7 paper-card rounded-[2rem] p-6 sm:p-8 space-y-5"
          >
            {/* Avatar */}
            <div className="flex items-center gap-4 pb-4 border-b border-[#604B49]/10">
              <div className="relative">
                {profile?.avatar_url ? (
                  <img
                    src={profile.avatar_url}
                    alt={profile.username}
                    className="w-20 h-20 rounded-full object-cover border border-[#604B49]/15"
                  />
                ) : (
                  <div className="w-20 h-20 rounded-full bg-[#C8B6D9]/45 flex items-center justify-center font-serif-display text-3xl font-semibold text-[#463533]">
                    {(username?.[0] || user?.email?.[0] || 'd').toUpperCase()}
                  </div>
                )}
                <label
                  title="Upload profile picture"
                  className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-[#604B49] text-[#FAF6F0] flex items-center justify-center cursor-pointer shadow-sm hover:bg-[#4D3B39]"
                >
                  {uploadingAvatar ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Camera className="w-3.5 h-3.5" />
                  )}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) =>
                      void handleAvatarChange(e.target.files?.[0] ?? null)
                    }
                  />
                </label>
              </div>
              <div>
                <p className="font-serif-display text-2xl font-semibold text-[#463533]">
                  {displayName || `@${username || 'writer'}`}
                </p>
                <p className="text-xs text-[#846E6B]">{user?.email}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="profile-username"
                  className="block text-xs font-medium text-[#604B49] mb-1.5"
                >
                  Username
                </label>
                <input
                  id="profile-username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-4 py-2.5 text-sm text-[#463533] focus:outline-none focus:border-[#604B49]"
                />
              </div>
              <div>
                <label
                  htmlFor="profile-display-name"
                  className="block text-xs font-medium text-[#604B49] mb-1.5"
                >
                  Display name
                </label>
                <input
                  id="profile-display-name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Optional display name"
                  className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-4 py-2.5 text-sm text-[#463533] focus:outline-none focus:border-[#604B49]"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="profile-bio"
                className="block text-xs font-medium text-[#604B49] mb-1.5"
              >
                Short bio
              </label>
              <textarea
                id="profile-bio"
                rows={3}
                maxLength={240}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="A few gentle words about who you are…"
                className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 p-3.5 text-sm text-[#463533] focus:outline-none focus:border-[#604B49]"
              />
            </div>

            <div>
              <label
                htmlFor="profile-language"
                className="block text-xs font-medium text-[#604B49] mb-1.5"
              >
                Preferred journaling language
              </label>
              <select
                id="profile-language"
                value={preferredLanguage}
                onChange={(e) => setPreferredLanguage(e.target.value)}
                className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-4 py-2.5 text-sm text-[#463533]"
              >
                {SUPPORTED_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label} — {l.nativeName}
                  </option>
                ))}
              </select>
            </div>

            {/* Privacy Toggle */}
            <div className="rounded-2xl bg-[#F5EEE5] border border-[#604B49]/12 p-4 flex items-start justify-between gap-4">
              <div className="space-y-1">
                <p className="text-sm font-medium text-[#463533] flex items-center gap-1.5">
                  {isPublic ? (
                    <Globe className="w-4 h-4 text-[#5D8570]" />
                  ) : (
                    <Lock className="w-4 h-4 text-[#604B49]" />
                  )}
                  <span>
                    {isPublic ? 'Public Profile Enabled' : 'Private Profile'}
                  </span>
                </p>
                <p className="text-xs text-[#846E6B]">
                  When public, others can view your username, bio, and thoughts you shared publicly (never your private diary or anonymous thoughts).
                </p>
              </div>
              <input
                type="checkbox"
                aria-label="Make profile public"
                checked={isPublic}
                onChange={(e) => setIsPublic(e.target.checked)}
                className="mt-1 w-4 h-4 accent-[#604B49] rounded cursor-pointer"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-6 py-2.5 text-sm font-medium text-[#FAF6F0] hover:bg-[#4D3B39] disabled:opacity-60"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Save Profile</span>
            </button>
          </form>

          {/* Account Settings & Shared Thoughts */}
          <div className="lg:col-span-5 space-y-6">
            <DiarySecurityCard />

            <section className="paper-card rounded-3xl p-6 space-y-4">
              <h2 className="font-serif-display text-2xl font-semibold text-[#463533]">
                Account Settings
              </h2>
              <div className="space-y-2 text-xs text-[#846E6B]">
                <p>
                  Signed in as <strong className="text-[#463533]">{user?.email}</strong>
                </p>
              </div>
              <div className="flex flex-col gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => void handleResetPassword()}
                  className="inline-flex items-center justify-center gap-2 rounded-full bg-[#E8DCD2] px-4 py-2.5 text-xs font-medium text-[#604B49] hover:bg-[#DDD0C4]"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Send Password Reset Email</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="inline-flex items-center justify-center gap-2 rounded-full border border-[#9A544E]/25 px-4 py-2.5 text-xs font-medium text-[#9A544E] hover:bg-[#D9AFA8]/20"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            </section>

            <section className="paper-card rounded-3xl p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-serif-display text-2xl font-semibold text-[#463533] flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#7D6A9C]" />
                  <span>Your Shared Thoughts</span>
                </h2>
                <Link
                  to="/thoughts"
                  className="text-xs text-[#604B49] hover:underline"
                >
                  Little Thoughts
                </Link>
              </div>

              {loadingThoughts ? (
                <LoadingSpinner label="Loading shared thoughts…" />
              ) : ownThoughts.length === 0 ? (
                <p className="text-xs text-[#846E6B]">
                  You haven&apos;t shared any thoughts to the community yet.
                </p>
              ) : (
                <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                  {ownThoughts.map((t) => (
                    <div
                      key={t.id}
                      className="rounded-2xl bg-[#F5EEE5] p-3.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-[11px] text-[#846E6B]">
                        <span className="font-medium text-[#604B49]">
                          {t.category} •{' '}
                          {t.visibility === 'anonymous' ? 'Anonymous' : 'Public'}
                        </span>
                        <div className="flex items-center gap-2">
                          <span>{formatRelativeTime(t.created_at)}</span>
                          <button
                            type="button"
                            onClick={() => setDeleteThoughtId(t.id)}
                            aria-label="Delete shared thought"
                            className="text-[#9A544E] hover:underline"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <p className="text-xs text-[#463533] line-clamp-3 [overflow-wrap:anywhere]">
                        {t.content}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(deleteThoughtId)}
        title="Delete shared thought?"
        description="This removes your post from Little Thoughts permanently."
        confirmLabel="Delete"
        tone="danger"
        loading={deletingThought}
        onConfirm={() => void handleDeleteOwnThought()}
        onCancel={() => setDeleteThoughtId(null)}
      />
    </AppShell>
  );
}
