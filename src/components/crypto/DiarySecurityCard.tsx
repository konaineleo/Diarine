import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Loader2, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import { ARGON2ID_PRESETS, type Argon2idPresetName } from '../../crypto/index.ts';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { useToast } from '../../contexts/ToastContext.tsx';
import { useDiaryLock } from '../../contexts/useDiaryLock.ts';
import {
  inspectLegacyMigrationStatus,
  migrateAllLegacyEntries,
  type LegacyBatchMigrationProgress,
  type LegacyBatchMigrationResult,
  type LegacyMigrationInspection,
} from '../../lib/diaryMigrationService.ts';
import { MIN_DIARY_PASSWORD_LENGTH } from '../../lib/keyManagerService.ts';
import {
  createClearedPasswordChangeFormState,
  type PasswordChangeFormState,
} from '../../lib/lockUiCleanup.ts';

export function DiarySecurityCard() {
  const { user, isDevPreview, configured } = useAuth();
  const {
    status,
    busy,
    error,
    sessionKeys,
    setupDiaryKeys,
    changePassword,
    lockDiary,
    clearError,
  } = useDiaryLock();
  const { toast } = useToast();

  // Setup state
  const [setupPw, setSetupPw] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [preset, setPreset] = useState<Argon2idPresetName>('standard');

  // Change password state
  const [changeForm, setChangeForm] = useState<PasswordChangeFormState>(
    () => createClearedPasswordChangeFormState(false),
  );
  const [localError, setLocalError] = useState<string | null>(null);

  // Explicit legacy entry migration state (runs only on user click)
  const [migrationStatus, setMigrationStatus] =
    useState<LegacyMigrationInspection | null>(null);
  const [migrationProgress, setMigrationProgress] =
    useState<LegacyBatchMigrationProgress | null>(null);
  const [migrationResult, setMigrationResult] =
    useState<LegacyBatchMigrationResult | null>(null);
  const [migratingLegacy, setMigratingLegacy] = useState(false);

  const refreshMigrationInspection = useCallback(async () => {
    if (!configured || isDevPreview || !user || status !== 'unlocked') {
      return;
    }
    try {
      const inspected = await inspectLegacyMigrationStatus(user.id);
      setMigrationStatus(inspected);
    } catch {
      // Non-blocking inspection fallback
    }
  }, [configured, isDevPreview, status, user]);

  useEffect(() => {
    if (!configured || isDevPreview || !user || status !== 'unlocked') return;
    let active = true;
    void inspectLegacyMigrationStatus(user.id)
      .then((inspected) => {
        if (active) setMigrationStatus(inspected);
      })
      .catch(() => {
        if (active) setMigrationStatus(null);
      });
    return () => {
      active = false;
    };
  }, [configured, isDevPreview, status, user]);

  const handleRunLegacyMigration = async () => {
    if (!user || !sessionKeys || migratingLegacy) return;
    setMigratingLegacy(true);
    setMigrationResult(null);
    setMigrationProgress(null);
    try {
      const result = await migrateAllLegacyEntries({
        userId: user.id,
        sessionKeys,
        onProgress: (p) => setMigrationProgress(p),
      });
      setMigrationResult(result);
      await refreshMigrationInspection();
      if (
        result.failed === 0 &&
        result.cleanupPending === 0 &&
        result.commitUnconfirmed === 0
      ) {
        toast(
          `Encrypted ${result.migrated} legacy ${result.migrated === 1 ? 'entry' : 'entries'}.`,
          'success',
        );
      } else {
        toast(
          'Some entries still need retry or legacy media cleanup. No original data was deleted for failed entries.',
          'info',
        );
      }
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Unable to encrypt legacy entries.',
        'error',
      );
    } finally {
      setMigratingLegacy(false);
    }
  };

  if (!configured || isDevPreview) {
    return (
      <section className="paper-card rounded-3xl p-6 space-y-3">
        <h2 className="font-serif-display text-2xl font-semibold text-[#463533] flex items-center gap-2">
          <Lock className="w-5 h-5 text-[#604B49]" />
          <span>Private Diary Lock</span>
        </h2>
        <p className="text-xs text-[#846E6B]">
          {isDevPreview
            ? 'Private Diary Lock is unavailable in Development Preview Mode.'
            : 'Configure Supabase to enable Private Diary Lock.'}
        </p>
      </section>
    );
  }

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearError();

    if (setupPw.length < MIN_DIARY_PASSWORD_LENGTH) {
      setLocalError(
        `Choose a Diary Password of at least ${MIN_DIARY_PASSWORD_LENGTH} characters.`,
      );
      return;
    }
    if (setupPw !== setupConfirm) {
      setLocalError('Diary Passwords do not match.');
      return;
    }

    try {
      await setupDiaryKeys(setupPw, ARGON2ID_PRESETS[preset]);
      setSetupPw('');
      setSetupConfirm('');
      toast('Private Diary Lock initialized. Save your Recovery Key.', 'success');
    } catch {
      // Error surfaced via DiaryLockContext
    }
  };

  const handleChangeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearError();

    if (!changeForm.currentPw) {
      setLocalError('Enter your current Diary Password.');
      return;
    }
    if (changeForm.newPw.length < MIN_DIARY_PASSWORD_LENGTH) {
      setLocalError(
        `New Diary Password must be at least ${MIN_DIARY_PASSWORD_LENGTH} characters.`,
      );
      return;
    }
    if (changeForm.newPw !== changeForm.confirmNewPw) {
      setLocalError('New Diary Passwords do not match.');
      return;
    }

    try {
      await changePassword({
        unlockWith: { type: 'password', diaryPassword: changeForm.currentPw },
        newDiaryPassword: changeForm.newPw,
      });
      setChangeForm(createClearedPasswordChangeFormState(false));
      toast('Diary Password updated. Your existing Recovery Key remains valid.', 'success');
    } catch {
      // Error surfaced via DiaryLockContext
    }
  };

  const visibleError = localError || error;

  return (
    <section className="paper-card rounded-3xl p-6 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="font-serif-display text-2xl font-semibold text-[#463533] flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#5D8570]" />
            <span>Private Diary Lock</span>
          </h2>
          <p className="text-xs text-[#846E6B]">
            Your Diary Password is kept completely separate from your account login password and never leaves your browser.
          </p>
        </div>
      </div>

      {visibleError && (
        <div
          role="alert"
          className="rounded-2xl bg-[#F1D4CF]/50 border border-[#9A544E]/25 px-3.5 py-2.5 text-xs text-[#7D3A35]"
        >
          {visibleError}
        </div>
      )}

      {status === 'unconfigured' && (
        <form onSubmit={(e) => void handleSetupSubmit(e)} className="space-y-3 pt-1">
          <p className="text-xs text-[#604B49]">
            Opt in to set up your encryption keys and generate a one-time 256-bit Recovery Key. Existing entries are not altered in this step.
          </p>

          <div>
            <label
              htmlFor="setup-diary-password"
              className="block text-xs font-medium text-[#604B49] mb-1"
            >
              Create Diary Password (min {MIN_DIARY_PASSWORD_LENGTH} characters)
            </label>
            <input
              id="setup-diary-password"
              type="password"
              autoComplete="new-password"
              value={setupPw}
              onChange={(e) => setSetupPw(e.target.value)}
              className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-xs text-[#463533] focus:outline-none focus:border-[#604B49]"
            />
          </div>

          <div>
            <label
              htmlFor="confirm-diary-password"
              className="block text-xs font-medium text-[#604B49] mb-1"
            >
              Confirm Diary Password
            </label>
            <input
              id="confirm-diary-password"
              type="password"
              autoComplete="new-password"
              value={setupConfirm}
              onChange={(e) => setSetupConfirm(e.target.value)}
              className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-xs text-[#463533] focus:outline-none focus:border-[#604B49]"
            />
          </div>

          <div>
            <label
              htmlFor="argon2-preset"
              className="block text-xs font-medium text-[#604B49] mb-1"
            >
              Key derivation strength (Argon2id)
            </label>
            <select
              id="argon2-preset"
              value={preset}
              onChange={(e) => setPreset(e.target.value as Argon2idPresetName)}
              className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-xs text-[#463533]"
            >
              <option value="standard">Standard (32 MiB, recommended)</option>
              <option value="strong">Strong (64 MiB, slower on mobile)</option>
              <option value="interactive">Interactive (19 MiB, constrained devices)</option>
            </select>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#604B49] px-4 py-2.5 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39] disabled:opacity-60"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{busy ? 'Generating keys…' : 'Set Up Diary Password'}</span>
          </button>
        </form>
      )}

      {status === 'unlocked' && (
        <div className="space-y-3 pt-1">
          <div className="rounded-2xl bg-[#DCE8E1]/55 border border-[#5D8570]/25 px-3.5 py-2.5 text-xs text-[#3F6350]">
            Diary is unlocked in memory only. Locks automatically after 15 minutes of inactivity or on sign out.
          </div>

          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => {
                setSetupPw('');
                setSetupConfirm('');
                setChangeForm(createClearedPasswordChangeFormState(false));
                setLocalError(null);
                clearError();
                lockDiary();
                toast('Diary locked and memory keys cleared.', 'info');
              }}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-[#604B49] px-4 py-2.5 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39]"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Lock Diary Now</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setChangeForm((prev) =>
                  createClearedPasswordChangeFormState(!prev.showChangeForm),
                );
                setLocalError(null);
                clearError();
              }}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-[#E8DCD2] px-4 py-2.5 text-xs font-medium text-[#604B49] hover:bg-[#DDD0C4]"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>
                {changeForm.showChangeForm ? 'Cancel Password Change' : 'Change Diary Password'}
              </span>
            </button>
          </div>

          {changeForm.showChangeForm && (
            <form
              onSubmit={(e) => void handleChangeSubmit(e)}
              className="space-y-3 pt-2 border-t border-[#604B49]/10"
            >
              <p className="text-[11px] text-[#846E6B]">
                Changing your Diary Password re-wraps your encryption key without invalidating your Recovery Key.
              </p>
              <input
                type="password"
                autoComplete="current-password"
                value={changeForm.currentPw}
                onChange={(e) =>
                  setChangeForm((prev) => ({ ...prev, currentPw: e.target.value }))
                }
                placeholder="Current Diary Password"
                className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-xs text-[#463533]"
              />
              <input
                type="password"
                autoComplete="new-password"
                value={changeForm.newPw}
                onChange={(e) =>
                  setChangeForm((prev) => ({ ...prev, newPw: e.target.value }))
                }
                placeholder={`New Diary Password (min ${MIN_DIARY_PASSWORD_LENGTH} chars)`}
                className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-xs text-[#463533]"
              />
              <input
                type="password"
                autoComplete="new-password"
                value={changeForm.confirmNewPw}
                onChange={(e) =>
                  setChangeForm((prev) => ({ ...prev, confirmNewPw: e.target.value }))
                }
                placeholder="Confirm new Diary Password"
                className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-xs text-[#463533]"
              />
              <button
                type="submit"
                disabled={busy}
                className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#604B49] px-4 py-2 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39] disabled:opacity-60"
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Update Diary Password</span>
              </button>
            </form>
          )}

          {/* Explicit Legacy Plaintext -> E2EE Migration */}
          {migrationStatus &&
            (migrationStatus.plaintextCount > 0 ||
              migrationStatus.cleanupPendingCount > 0 ||
              migrationResult !== null) && (
              <div className="rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 p-3.5 space-y-2.5">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-[#463533]">
                    Legacy Diary Encryption
                  </p>
                  <p className="text-[11px] text-[#846E6B]">
                    {migrationStatus.plaintextCount > 0
                      ? `${migrationStatus.plaintextCount} unencrypted ${migrationStatus.plaintextCount === 1 ? 'entry remains' : 'entries remain'} from before Diary Lock was enabled. `
                      : ''}
                    {migrationStatus.cleanupPendingCount > 0
                      ? `${migrationStatus.cleanupPendingCount} encrypted ${migrationStatus.cleanupPendingCount === 1 ? 'entry has' : 'entries have'} legacy media cleanup pending. `
                      : ''}
                    Original content and media are preserved until encryption, upload, and database commit succeed.
                  </p>
                </div>

                {migrationProgress && migratingLegacy && (
                  <p className="text-[11px] text-[#604B49]">
                    Encrypting entry {Math.min(migrationProgress.processed + 1, migrationProgress.total)} of{' '}
                    {migrationProgress.total}…
                  </p>
                )}

                {migrationResult && !migratingLegacy && (
                  <p className="text-[11px] text-[#463533]">
                    Result: {migrationResult.migrated} encrypted,{' '}
                    {migrationResult.cleanupPending} cleanup pending,{' '}
                    {migrationResult.commitUnconfirmed > 0
                      ? `${migrationResult.commitUnconfirmed} awaiting confirmation, `
                      : ''}
                    {migrationResult.failed} failed.
                  </p>
                )}

                {(migrationStatus.plaintextCount > 0 ||
                  migrationStatus.cleanupPendingCount > 0) && (
                  <button
                    type="button"
                    disabled={migratingLegacy || !sessionKeys}
                    onClick={() => void handleRunLegacyMigration()}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#604B49] px-4 py-2 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39] disabled:opacity-60"
                  >
                    {migratingLegacy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {migratingLegacy
                        ? 'Encrypting Legacy Entries…'
                        : (migrationResult?.failed ?? 0) +
                              (migrationResult?.commitUnconfirmed ?? 0) >
                            0
                          ? 'Retry Legacy Encryption'
                          : migrationStatus.plaintextCount === 0 &&
                              migrationStatus.cleanupPendingCount > 0
                            ? 'Complete Legacy Media Cleanup'
                            : 'Encrypt Legacy Diary Entries'}
                    </span>
                  </button>
                )}
              </div>
            )}
        </div>
      )}
    </section>
  );
}
