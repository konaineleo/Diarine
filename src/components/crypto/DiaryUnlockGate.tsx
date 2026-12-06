import { useEffect, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { useDiaryLock } from '../../contexts/useDiaryLock.ts';
import { MIN_DIARY_PASSWORD_LENGTH } from '../../lib/keyManagerService.ts';
import {
  createInitialUnlockFormState,
  signOutWithImmediateLock,
  switchUnlockTabState,
  type UnlockFormState,
} from '../../lib/lockUiCleanup.ts';
import { AppShell } from '../ui/AppShell.tsx';
import { LoadingSpinner } from '../ui/LoadingSpinner.tsx';

function PendingRecoveryKeyBanner({
  recoveryKey,
  onConfirm,
}: {
  recoveryKey: string;
  onConfirm: () => void;
}) {
  const [copiedRk, setCopiedRk] = useState(false);
  const [confirmedSavedRk, setConfirmedSavedRk] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(recoveryKey);
      setCopiedRk(true);
      window.setTimeout(() => setCopiedRk(false), 2000);
    } catch {
      setCopyError('Could not copy automatically. Please write down the Recovery Key manually.');
    }
  };

  return (
    <AppShell>
      <div className="max-w-xl mx-auto py-8 px-4">
        <div className="paper-card rounded-[2rem] p-6 sm:p-8 space-y-6 border border-[#604B49]/15">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 rounded-full bg-[#DCE8E1] px-3 py-1 text-xs font-medium text-[#3F6350]">
              <ShieldCheck className="w-4 h-4" />
              <span>Private Diary Lock Enabled</span>
            </div>
            <h1 className="font-serif-display text-2xl sm:text-3xl font-semibold text-[#463533]">
              Save your Recovery Key
            </h1>
            <p className="text-sm text-[#846E6B]">
              This 256-bit Recovery Key is shown <strong>only once</strong> and is never stored on Diarine&apos;s servers or in browser storage. Keep it offline somewhere safe.
            </p>
          </div>

          <div className="rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 p-4 space-y-3">
            <p
              data-testid="recovery-key-display"
              className="font-mono text-sm sm:text-base tracking-wide text-[#463533] break-all select-all leading-relaxed"
            >
              {recoveryKey}
            </p>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-2 rounded-full bg-[#FAF6F0] border border-[#604B49]/20 px-4 py-1.5 text-xs font-medium text-[#604B49] hover:bg-[#E8DCD2] transition-colors"
            >
              {copiedRk ? <Check className="w-3.5 h-3.5 text-[#5D8570]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedRk ? 'Copied to clipboard' : 'Copy Recovery Key'}</span>
            </button>
          </div>

          {copyError && (
            <p className="text-xs text-[#9A544E]" role="alert">
              {copyError}
            </p>
          )}

          <label className="flex items-start gap-3 text-xs text-[#604B49] cursor-pointer">
            <input
              type="checkbox"
              checked={confirmedSavedRk}
              onChange={(e) => setConfirmedSavedRk(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#604B49] rounded cursor-pointer"
            />
            <span>
              I have stored my Recovery Key safely. I understand that losing both my Diary Password and Recovery Key permanently locks encrypted diary entries.
            </span>
          </label>

          <button
            type="button"
            disabled={!confirmedSavedRk}
            onClick={() => {
              if (!confirmedSavedRk) return;
              onConfirm();
            }}
            className="w-full rounded-full bg-[#604B49] px-6 py-3 text-sm font-medium text-[#FAF6F0] hover:bg-[#4D3B39] disabled:opacity-50 transition-colors"
          >
            I&apos;ve saved my Recovery Key — Continue
          </button>
        </div>
      </div>
    </AppShell>
  );
}

function LockedDiaryForm() {
  const { signOut } = useAuth();
  const {
    error,
    busy,
    unlockWithPassword,
    unlockWithRecoveryKey,
    changePassword,
    lockDiary,
    clearError,
  } = useDiaryLock();

  const [formState, setFormState] = useState<UnlockFormState>(createInitialUnlockFormState);
  const [localError, setLocalError] = useState<string | null>(null);

  // Clear local credential refs cleanly when LockedDiaryForm unmounts
  useEffect(() => {
    return () => {
      setFormState(createInitialUnlockFormState());
    };
  }, []);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearError();
    if (!formState.diaryPassword) {
      setLocalError('Enter your Diary Password.');
      return;
    }
    try {
      await unlockWithPassword(formState.diaryPassword);
      setFormState(createInitialUnlockFormState());
    } catch {
      // Safe error stored on context
    }
  };

  const handleRecoverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearError();
    const trimmedRk = formState.recoveryKeyInput.trim();
    if (!trimmedRk) {
      setLocalError('Enter your Recovery Key.');
      return;
    }
    if (formState.resetNewPassword) {
      if (formState.resetNewPassword.length < MIN_DIARY_PASSWORD_LENGTH) {
        setLocalError(
          `New Diary Password must be at least ${MIN_DIARY_PASSWORD_LENGTH} characters.`,
        );
        return;
      }
      if (formState.resetNewPassword !== formState.resetConfirmPassword) {
        setLocalError('New Diary Passwords do not match.');
        return;
      }
    }

    try {
      if (formState.resetNewPassword) {
        await changePassword({
          unlockWith: { type: 'recoveryKey', recoveryKey: trimmedRk },
          newDiaryPassword: formState.resetNewPassword,
        });
      } else {
        await unlockWithRecoveryKey(trimmedRk);
      }
      setFormState(createInitialUnlockFormState());
    } catch {
      // Safe error stored on context
    }
  };

  const visibleError = localError || error;

  return (
    <AppShell>
      <div className="max-w-md mx-auto py-10 px-4">
        <div className="paper-card rounded-[2rem] p-6 sm:p-8 space-y-6">
          <div className="space-y-2 text-center">
            <div className="w-12 h-12 mx-auto rounded-full bg-[#E8DCD2] flex items-center justify-center text-[#604B49]">
              <Lock className="w-5 h-5" />
            </div>
            <h1 className="font-serif-display text-2xl sm:text-3xl font-semibold text-[#463533]">
              Unlock Your Diary
            </h1>
            <p className="text-xs text-[#846E6B]">
              Enter your private <strong>Diary Password</strong> (separate from your Diarine account login password). Keys stay only in memory while unlocked.
            </p>
          </div>

          <div className="flex rounded-full bg-[#F5EEE5] p-1 border border-[#604B49]/12">
            <button
              type="button"
              onClick={() => {
                setFormState((prev) => switchUnlockTabState(prev, 'password'));
                setLocalError(null);
                clearError();
              }}
              className={`flex-1 rounded-full py-2 text-xs font-medium transition-colors ${
                formState.mode === 'password'
                  ? 'bg-[#604B49] text-[#FAF6F0]'
                  : 'text-[#846E6B] hover:text-[#604B49]'
              }`}
            >
              Diary Password
            </button>
            <button
              type="button"
              onClick={() => {
                setFormState((prev) => switchUnlockTabState(prev, 'recovery'));
                setLocalError(null);
                clearError();
              }}
              className={`flex-1 rounded-full py-2 text-xs font-medium transition-colors ${
                formState.mode === 'recovery'
                  ? 'bg-[#604B49] text-[#FAF6F0]'
                  : 'text-[#846E6B] hover:text-[#604B49]'
              }`}
            >
              Recovery Key
            </button>
          </div>

          {visibleError && (
            <div
              role="alert"
              className="rounded-2xl bg-[#F1D4CF]/50 border border-[#9A544E]/25 px-4 py-3 text-xs text-[#7D3A35]"
            >
              {visibleError}
            </div>
          )}

          {formState.mode === 'password' ? (
            <form onSubmit={(e) => void handlePasswordSubmit(e)} className="space-y-4">
              <div>
                <label
                  htmlFor="diary-unlock-password"
                  className="block text-xs font-medium text-[#604B49] mb-1.5"
                >
                  Diary Password
                </label>
                <div className="relative">
                  <input
                    id="diary-unlock-password"
                    type={formState.showPassword ? 'text' : 'password'}
                    autoComplete="off"
                    value={formState.diaryPassword}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, diaryPassword: e.target.value }))
                    }
                    placeholder="Enter your private Diary Password"
                    className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-4 py-2.5 pr-11 text-sm text-[#463533] focus:outline-none focus:border-[#604B49]"
                  />
                  <button
                    type="button"
                    aria-label={formState.showPassword ? 'Hide password' : 'Show password'}
                    onClick={() =>
                      setFormState((prev) => ({ ...prev, showPassword: !prev.showPassword }))
                    }
                    className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] inline-flex items-center justify-center text-[#846E6B] hover:text-[#604B49]"
                  >
                    {formState.showPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#604B49] px-6 py-2.5 text-sm font-medium text-[#FAF6F0] hover:bg-[#4D3B39] disabled:opacity-60"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{busy ? 'Unlocking…' : 'Unlock Diary'}</span>
              </button>
            </form>
          ) : (
            <form onSubmit={(e) => void handleRecoverySubmit(e)} className="space-y-4">
              <div>
                <label
                  htmlFor="diary-recovery-key"
                  className="block text-xs font-medium text-[#604B49] mb-1.5"
                >
                  Recovery Key
                </label>
                <textarea
                  id="diary-recovery-key"
                  rows={2}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={formState.recoveryKeyInput}
                  onChange={(e) =>
                    setFormState((prev) => ({ ...prev, recoveryKeyInput: e.target.value }))
                  }
                  placeholder="XXXX-XXXX-XXXX-..."
                  className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 p-3 font-mono text-xs text-[#463533] focus:outline-none focus:border-[#604B49]"
                />
              </div>

              <div className="space-y-3 pt-1 border-t border-[#604B49]/10">
                <p className="text-[11px] text-[#846E6B]">
                  Optional: set a new Diary Password immediately while recovering (your Recovery Key stays valid).
                </p>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={formState.resetNewPassword}
                  onChange={(e) =>
                    setFormState((prev) => ({ ...prev, resetNewPassword: e.target.value }))
                  }
                  placeholder="New Diary Password (optional)"
                  className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-4 py-2 text-xs text-[#463533] focus:outline-none focus:border-[#604B49]"
                />
                {formState.resetNewPassword && (
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={formState.resetConfirmPassword}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, resetConfirmPassword: e.target.value }))
                    }
                    placeholder="Confirm new Diary Password"
                    className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-4 py-2 text-xs text-[#463533] focus:outline-none focus:border-[#604B49]"
                  />
                )}
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#604B49] px-6 py-2.5 text-sm font-medium text-[#FAF6F0] hover:bg-[#4D3B39] disabled:opacity-60"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                <KeyRound className="w-4 h-4" />
                <span>{busy ? 'Verifying Recovery Key…' : 'Recover Diary Access'}</span>
              </button>
            </form>
          )}

          <div className="pt-2 border-t border-[#604B49]/10 flex justify-center">
            <button
              type="button"
              onClick={() => {
                setFormState(createInitialUnlockFormState());
                setLocalError(null);
                void signOutWithImmediateLock(lockDiary, signOut).then((result) => {
                  if (!result.signedOut) {
                    setLocalError(
                      'Diary locked locally, but sign-out did not complete cleanly. Please retry.',
                    );
                  }
                });
              }}
              className="inline-flex items-center gap-1.5 text-xs text-[#846E6B] hover:text-[#9A544E]"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out of Diarine</span>
            </button>
          </div>
        </div>
      </div>
    </AppShell>
  );
}

export function DiaryUnlockGate({ children }: { children: ReactNode }) {
  const { signOut, configured, isDevPreview } = useAuth();
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const {
    status,
    error,
    pendingRecoveryKey,
    confirmRecoveryKeySaved,
    refreshKeyStatus,
    lockDiary,
  } = useDiaryLock();

  if (!configured || isDevPreview) {
    return <>{children}</>;
  }

  if (pendingRecoveryKey) {
    return (
      <PendingRecoveryKeyBanner
        recoveryKey={pendingRecoveryKey}
        onConfirm={confirmRecoveryKeySaved}
      />
    );
  }

  if (status === 'loading') {
    return (
      <AppShell>
        <LoadingSpinner label="Checking diary lock…" />
      </AppShell>
    );
  }

  if (status === 'incomplete') {
    const visibleIncompleteError = signOutError || error;
    return (
      <AppShell>
        <div className="max-w-lg mx-auto py-10 px-4">
          <div className="paper-card rounded-[2rem] p-6 sm:p-8 space-y-5">
            <div className="flex items-center gap-2 text-[#9A544E]">
              <AlertTriangle className="w-5 h-5" />
              <h1 className="font-serif-display text-2xl font-semibold text-[#463533]">
                Incomplete key setup detected
              </h1>
            </div>
            <p className="text-sm text-[#846E6B]">
              A previous Diary Lock initialization was interrupted before finishing. Diarine will not overwrite your key history silently.
            </p>
            {visibleIncompleteError && (
              <p className="text-xs text-[#9A544E]" role="alert">
                {visibleIncompleteError}
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => void refreshKeyStatus()}
                className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39]"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Recheck Status</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSignOutError(null);
                  void signOutWithImmediateLock(lockDiary, signOut).then((result) => {
                    if (!result.signedOut) {
                      setSignOutError(
                        'Diary locked locally, but sign-out did not complete cleanly. Please retry.',
                      );
                    }
                  });
                }}
                className="inline-flex items-center gap-2 rounded-full border border-[#604B49]/20 px-5 py-2.5 text-xs font-medium text-[#604B49] hover:bg-[#E8DCD2]"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      </AppShell>
    );
  }

  if (status === 'unconfigured' || status === 'unlocked') {
    return <>{children}</>;
  }

  return <LockedDiaryForm />;
}
