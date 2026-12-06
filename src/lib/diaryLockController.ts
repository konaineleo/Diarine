import type { Argon2idParams, DerivePasswordKekOptions, DmkSessionKeys } from '../crypto/index.ts';
import type { DiaryLockStatus } from '../contexts/useDiaryLock.ts';
import {
  changeDiaryPassword,
  inspectAccountKeyStatus,
  KeyManagerError,
  setupInitialDiaryKeys,
  unlockDiaryWithPassword,
  unlockDiaryWithRecoveryKey,
  type KeyStoreAdapter,
} from './keyManagerService.ts';

export interface DiaryLockSnapshot {
  readonly status: DiaryLockStatus;
  readonly error: string | null;
  readonly busy: boolean;
  readonly pendingRecoveryKey: string | null;
  readonly sessionKeys: DmkSessionKeys | null;
}

export interface DiaryLockController {
  getSnapshot: () => DiaryLockSnapshot;
  subscribe: (listener: (snapshot: DiaryLockSnapshot) => void) => () => void;
  syncAuthContext: (params: {
    userId: string | null;
    configured: boolean;
    isDevPreview: boolean;
    authLoading: boolean;
  }) => Promise<void>;
  refreshKeyStatus: () => Promise<void>;
  setupDiaryKeys: (
    diaryPassword: string,
    kdfParams?: Argon2idParams,
  ) => Promise<{ recoveryKey: string }>;
  confirmRecoveryKeySaved: () => void;
  unlockWithPassword: (diaryPassword: string) => Promise<void>;
  unlockWithRecoveryKey: (recoveryKey: string) => Promise<void>;
  changePassword: (params: {
    unlockWith:
      | { type: 'password'; diaryPassword: string }
      | { type: 'recoveryKey'; recoveryKey: string };
    newDiaryPassword: string;
    newKdfParams?: Argon2idParams;
  }) => Promise<void>;
  lockDiary: () => void;
  handleTabClose: () => void;
  recordUserActivity: () => void;
  handleVisibilityWake: () => void;
  clearError: () => void;
  dispose: () => void;
}

function toSafeUserError(err: unknown, fallback: string): string {
  if (err instanceof KeyManagerError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export function createDiaryLockController(options: {
  store: KeyStoreAdapter;
  workerOptions?: DerivePasswordKekOptions;
  inactivityTimeoutMs: number;
}): DiaryLockController {
  let activeUserId: string | null = null;
  let configuredFlag = false;
  let devPreviewFlag = false;
  let authLoadingFlag = true;
  let opInFlight = false;
  let lastActivityAt = 0;
  let inactivityTimer: ReturnType<typeof setTimeout> | null = null;

  let snapshot: DiaryLockSnapshot = {
    status: 'loading',
    error: null,
    busy: false,
    pendingRecoveryKey: null,
    sessionKeys: null,
  };

  const listeners = new Set<(next: DiaryLockSnapshot) => void>();

  const emit = (patch: Partial<DiaryLockSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const fn of listeners) {
      fn(snapshot);
    }
  };

  const clearTimer = () => {
    if (inactivityTimer !== null) {
      clearTimeout(inactivityTimer);
      inactivityTimer = null;
    }
  };

  const clearKeysInMemory = (nextStatus?: DiaryLockStatus) => {
    clearTimer();
    if (snapshot.sessionKeys) {
      snapshot.sessionKeys.clear();
    }
    emit({
      sessionKeys: null,
      pendingRecoveryKey: null,
      ...(nextStatus ? { status: nextStatus } : {}),
    });
  };

  const scheduleTimer = () => {
    clearTimer();
    if (!snapshot.sessionKeys || options.inactivityTimeoutMs <= 0) return;

    const elapsed = Date.now() - lastActivityAt;
    const remaining = options.inactivityTimeoutMs - elapsed;
    if (remaining <= 0) {
      clearKeysInMemory('locked');
      return;
    }

    inactivityTimer = setTimeout(() => {
      clearKeysInMemory('locked');
    }, remaining);
  };

  const activateUnlockedSession = (
    keys: DmkSessionKeys,
    pendingRk: string | null = snapshot.pendingRecoveryKey,
  ) => {
    if (snapshot.sessionKeys && snapshot.sessionKeys !== keys) {
      snapshot.sessionKeys.clear();
    }
    lastActivityAt = Date.now();
    emit({
      status: 'unlocked',
      sessionKeys: keys,
      pendingRecoveryKey: pendingRk,
      error: null,
    });
    scheduleTimer();
  };

  const refreshKeyStatus = async () => {
    if (authLoadingFlag) return;
    const uid = activeUserId;
    if (!uid || !configuredFlag || devPreviewFlag) {
      clearKeysInMemory('unconfigured');
      return;
    }

    try {
      const inspected = await inspectAccountKeyStatus(uid, options.store);
      if (activeUserId !== uid) return;

      if (inspected === 'unconfigured' || inspected === 'incomplete') {
        clearKeysInMemory(inspected);
      } else if (snapshot.sessionKeys && !snapshot.sessionKeys.isCleared()) {
        emit({ status: 'unlocked' });
      } else {
        emit({ status: 'locked' });
      }
    } catch (err) {
      if (activeUserId !== uid) return;
      emit({
        error: toSafeUserError(err, 'Unable to check diary lock status.'),
        status: snapshot.status === 'loading' ? 'locked' : snapshot.status,
      });
    }
  };

  return {
    getSnapshot: () => snapshot,

    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    syncAuthContext: async ({ userId, configured, isDevPreview, authLoading }) => {
      const userChanged = activeUserId !== userId;
      activeUserId = userId;
      configuredFlag = configured;
      devPreviewFlag = isDevPreview;
      authLoadingFlag = authLoading;

      if (authLoading) return;

      if (!userId || !configured || isDevPreview) {
        clearKeysInMemory('unconfigured');
        emit({ error: null });
        return;
      }

      if (userChanged) {
        clearKeysInMemory('loading');
      }
      await refreshKeyStatus();
    },

    refreshKeyStatus,

    setupDiaryKeys: async (diaryPassword, kdfParams) => {
      const uid = activeUserId;
      if (!uid || devPreviewFlag) {
        throw new KeyManagerError(
          'STORE_ERROR',
          'Sign in with a real account to enable Diary Lock.',
        );
      }
      if (opInFlight) {
        throw new KeyManagerError('CONFLICT', 'Another security operation is already in progress.');
      }

      opInFlight = true;
      emit({ busy: true, error: null });

      try {
        const result = await setupInitialDiaryKeys({
          userId: uid,
          diaryPassword,
          store: options.store,
          kdfParams,
          workerOptions: options.workerOptions,
        });
        activateUnlockedSession(result.sessionKeys, result.recoveryKeyFormatted);
        return { recoveryKey: result.recoveryKeyFormatted };
      } catch (err) {
        if (err instanceof KeyManagerError && err.code === 'CONFLICT') {
          await refreshKeyStatus();
        }
        emit({ error: toSafeUserError(err, 'Unable to initialize Diary Password.') });
        throw err;
      } finally {
        opInFlight = false;
        emit({ busy: false });
      }
    },

    confirmRecoveryKeySaved: () => {
      emit({ pendingRecoveryKey: null });
    },

    unlockWithPassword: async (diaryPassword) => {
      const uid = activeUserId;
      if (!uid || devPreviewFlag) {
        throw new KeyManagerError('STORE_ERROR', 'Sign in to unlock your diary.');
      }
      if (opInFlight) {
        throw new KeyManagerError('CONFLICT', 'Unlock already in progress.');
      }

      opInFlight = true;
      emit({ busy: true, error: null });

      try {
        const result = await unlockDiaryWithPassword({
          userId: uid,
          diaryPassword,
          store: options.store,
          workerOptions: options.workerOptions,
        });
        activateUnlockedSession(result.sessionKeys, null);
      } catch (err) {
        emit({ error: toSafeUserError(err, 'Unable to unlock diary.') });
        throw err;
      } finally {
        opInFlight = false;
        emit({ busy: false });
      }
    },

    unlockWithRecoveryKey: async (recoveryKey) => {
      const uid = activeUserId;
      if (!uid || devPreviewFlag) {
        throw new KeyManagerError('STORE_ERROR', 'Sign in to recover your diary.');
      }
      if (opInFlight) {
        throw new KeyManagerError('CONFLICT', 'Recovery already in progress.');
      }

      opInFlight = true;
      emit({ busy: true, error: null });

      try {
        const result = await unlockDiaryWithRecoveryKey({
          userId: uid,
          recoveryKey,
          store: options.store,
        });
        activateUnlockedSession(result.sessionKeys, null);
      } catch (err) {
        emit({ error: toSafeUserError(err, 'Unable to recover diary with Recovery Key.') });
        throw err;
      } finally {
        opInFlight = false;
        emit({ busy: false });
      }
    },

    changePassword: async (params) => {
      const uid = activeUserId;
      if (!uid || devPreviewFlag) {
        throw new KeyManagerError('STORE_ERROR', 'Sign in to change your Diary Password.');
      }
      if (opInFlight) {
        throw new KeyManagerError('CONFLICT', 'Another security operation is already in progress.');
      }

      opInFlight = true;
      emit({ busy: true, error: null });

      try {
        const result = await changeDiaryPassword({
          userId: uid,
          unlockWith: params.unlockWith,
          newDiaryPassword: params.newDiaryPassword,
          newKdfParams: params.newKdfParams,
          store: options.store,
          workerOptions: options.workerOptions,
        });
        activateUnlockedSession(result.sessionKeys, null);
      } catch (err) {
        emit({ error: toSafeUserError(err, 'Unable to change Diary Password.') });
        throw err;
      } finally {
        opInFlight = false;
        emit({ busy: false });
      }
    },

    lockDiary: () => {
      const nextStatus: DiaryLockStatus =
        snapshot.status === 'unconfigured' || snapshot.status === 'incomplete'
          ? snapshot.status
          : 'locked';
      emit({ error: null });
      clearKeysInMemory(nextStatus);
    },

    handleTabClose: () => {
      const nextStatus: DiaryLockStatus =
        snapshot.status === 'unconfigured' || snapshot.status === 'incomplete'
          ? snapshot.status
          : 'locked';
      clearKeysInMemory(nextStatus);
    },

    recordUserActivity: () => {
      if (!snapshot.sessionKeys) return;
      const now = Date.now();
      if (now - lastActivityAt >= options.inactivityTimeoutMs) {
        clearKeysInMemory('locked');
        return;
      }
      lastActivityAt = now;
      scheduleTimer();
    },

    handleVisibilityWake: () => {
      if (!snapshot.sessionKeys) return;
      if (Date.now() - lastActivityAt >= options.inactivityTimeoutMs) {
        clearKeysInMemory('locked');
      } else {
        scheduleTimer();
      }
    },

    clearError: () => {
      emit({ error: null });
    },

    dispose: () => {
      clearKeysInMemory();
      listeners.clear();
    },
  };
}
