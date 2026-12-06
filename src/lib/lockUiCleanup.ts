export interface UnlockFormState {
  readonly mode: 'password' | 'recovery';
  readonly diaryPassword: string;
  readonly showPassword: boolean;
  readonly recoveryKeyInput: string;
  readonly resetNewPassword: string;
  readonly resetConfirmPassword: string;
}

export function createInitialUnlockFormState(): UnlockFormState {
  return {
    mode: 'password',
    diaryPassword: '',
    showPassword: false,
    recoveryKeyInput: '',
    resetNewPassword: '',
    resetConfirmPassword: '',
  };
}

/**
 * Transitions between unlock tabs while clearing sensitive credential fields
 * belonging to the previous tab so hidden inputs do not retain secrets.
 */
export function switchUnlockTabState(
  prev: UnlockFormState,
  nextMode: 'password' | 'recovery',
): UnlockFormState {
  if (prev.mode === nextMode) return prev;
  if (nextMode === 'recovery') {
    return {
      ...prev,
      mode: 'recovery',
      diaryPassword: '',
      showPassword: false,
    };
  }
  return {
    ...prev,
    mode: 'password',
    recoveryKeyInput: '',
    resetNewPassword: '',
    resetConfirmPassword: '',
  };
}

export interface PasswordChangeFormState {
  readonly showChangeForm: boolean;
  readonly currentPw: string;
  readonly newPw: string;
  readonly confirmNewPw: string;
}

export function createClearedPasswordChangeFormState(
  showChangeForm = false,
): PasswordChangeFormState {
  return {
    showChangeForm,
    currentPw: '',
    newPw: '',
    confirmNewPw: '',
  };
}

/**
 * Executes Supabase sign-out while checking returned errors and keeping
 * React auth state consistent with the actual Supabase session state.
 */
export async function executeAuthSignOut<TSession extends { user?: TUser | null }, TUser>(
  auth: {
    signOut: () => Promise<{ error: { message?: string } | null }>;
    getSession: () => Promise<{ data: { session: TSession | null } }>;
  },
  callbacks: {
    clearState: () => void;
    syncSession: (session: TSession) => void;
  },
): Promise<{ error: string | null }> {
  const syncFromActualSession = async () => {
    try {
      const { data } = await auth.getSession();
      if (!data.session) {
        callbacks.clearState();
      } else {
        callbacks.syncSession(data.session);
      }
    } catch {
      // Preserve current state if session inspection fails
    }
  };

  try {
    const { error } = await auth.signOut();
    if (error) {
      await syncFromActualSession();
      return { error: error.message || 'Sign-out failed. Please retry.' };
    }
    callbacks.clearState();
    return { error: null };
  } catch (err) {
    await syncFromActualSession();
    return {
      error: err instanceof Error && err.message ? err.message : 'Sign-out failed. Please retry.',
    };
  }
}

/**
 * Locks in-memory diary keys synchronously BEFORE initiating remote sign-out,
 * ensuring the diary stays locked even if the network request stalls or fails.
 */
export async function signOutWithImmediateLock(
  lockDiary: (() => void) | undefined,
  signOutFn: () => Promise<void | { error?: string | null }>,
): Promise<{ signedOut: boolean }> {
  lockDiary?.();
  try {
    const result = await signOutFn();
    if (result && typeof result === 'object' && 'error' in result && result.error) {
      return { signedOut: false };
    }
    return { signedOut: true };
  } catch {
    return { signedOut: false };
  }
}
