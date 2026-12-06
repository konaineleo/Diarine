import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Argon2idParams } from '../crypto/index.ts';
import {
  createDiaryLockController,
  type DiaryLockController,
  type DiaryLockSnapshot,
} from '../lib/diaryLockController.ts';
import { createSupabaseKeyStore } from '../lib/keyManagerService.ts';
import { useAuth } from './AuthContext.tsx';
import {
  DIARY_INACTIVITY_LOCK_MS,
  DiaryLockContext,
  type DiaryLockProviderProps,
} from './useDiaryLock.ts';

export function DiaryLockProvider({
  children,
  store: injectedStore,
  workerOptions,
  inactivityTimeoutMs = DIARY_INACTIVITY_LOCK_MS,
}: DiaryLockProviderProps) {
  const { user, configured, isDevPreview, loading: authLoading } = useAuth();

  const store = useMemo(
    () => injectedStore ?? createSupabaseKeyStore(),
    [injectedStore],
  );
  const workerOptionsRef = useRef(workerOptions);
  useEffect(() => {
    workerOptionsRef.current = workerOptions;
  }, [workerOptions]);

  const hasWorkerFactory = Boolean(workerOptions?.workerFactory);
  const workerTimeoutMs = workerOptions?.timeoutMs;
  const stableWorkerOptions = useMemo(
    () =>
      hasWorkerFactory || workerTimeoutMs !== undefined
        ? {
            workerFactory: hasWorkerFactory
              ? () => workerOptionsRef.current!.workerFactory!()
              : undefined,
            timeoutMs: workerTimeoutMs,
          }
        : undefined,
    [hasWorkerFactory, workerTimeoutMs],
  );

  const controllerRef = useRef<DiaryLockController | null>(null);
  const [snapshot, setSnapshot] = useState<DiaryLockSnapshot>({
    status: 'loading',
    error: null,
    busy: false,
    pendingRecoveryKey: null,
    sessionKeys: null,
  });

  // Create controller once per store/timeout cleanly without reading refs in render
  useEffect(() => {
    const controller = createDiaryLockController({
      store,
      workerOptions: stableWorkerOptions,
      inactivityTimeoutMs,
    });
    controllerRef.current = controller;
    const unsubscribe = controller.subscribe(setSnapshot);
    void controller.syncAuthContext({
      userId: user?.id ?? null,
      configured,
      isDevPreview,
      authLoading,
    });
    return () => {
      unsubscribe();
      controller.dispose();
      controllerRef.current = null;
    };
    // Controller creation uses stable store & timeout; auth updates flow via the sync effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, stableWorkerOptions, inactivityTimeoutMs]);

  // Re-sync whenever auth user/session changes (clears keys on signOut)
  useEffect(() => {
    if (!controllerRef.current) return;
    void controllerRef.current.syncAuthContext({
      userId: user?.id ?? null,
      configured,
      isDevPreview,
      authLoading,
    });
  }, [authLoading, configured, isDevPreview, user?.id]);

  // Clear in-memory keys on tab close / pagehide
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const controller = controllerRef.current!;
    const onUnload = () => {
      controller.handleTabClose();
    };
    window.addEventListener('pagehide', onUnload);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('pagehide', onUnload);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  // Automatic 15-minute inactivity lock while unlocked
  useEffect(() => {
    if (snapshot.status !== 'unlocked' || typeof window === 'undefined') {
      return;
    }

    const controller = controllerRef.current!;
    const onActivity = () => {
      controller.recordUserActivity();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        controller.handleVisibilityWake();
      }
    };

    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'scroll',
      'focus',
      'touchstart',
    ];
    for (const evt of events) {
      window.addEventListener(evt, onActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      for (const evt of events) {
        window.removeEventListener(evt, onActivity);
      }
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [snapshot.status]);

  const refreshKeyStatus = useCallback(async () => {
    await controllerRef.current!.refreshKeyStatus();
  }, []);

  const setupDiaryKeys = useCallback(
    async (diaryPassword: string, kdfParams?: Argon2idParams) =>
      await controllerRef.current!.setupDiaryKeys(diaryPassword, kdfParams),
    [],
  );

  const confirmRecoveryKeySaved = useCallback(() => {
    controllerRef.current!.confirmRecoveryKeySaved();
  }, []);

  const unlockWithPassword = useCallback(async (diaryPassword: string) => {
    await controllerRef.current!.unlockWithPassword(diaryPassword);
  }, []);

  const unlockWithRecoveryKey = useCallback(async (recoveryKey: string) => {
    await controllerRef.current!.unlockWithRecoveryKey(recoveryKey);
  }, []);

  const changePassword = useCallback(
    async (params: {
      unlockWith:
        | { type: 'password'; diaryPassword: string }
        | { type: 'recoveryKey'; recoveryKey: string };
      newDiaryPassword: string;
      newKdfParams?: Argon2idParams;
    }) => {
      await controllerRef.current!.changePassword(params);
    },
    [],
  );

  const lockDiary = useCallback(() => {
    controllerRef.current!.lockDiary();
  }, []);

  const clearError = useCallback(() => {
    controllerRef.current!.clearError();
  }, []);

  return (
    <DiaryLockContext.Provider
      value={{
        status: snapshot.status,
        error: snapshot.error,
        busy: snapshot.busy,
        pendingRecoveryKey: snapshot.pendingRecoveryKey,
        sessionKeys: snapshot.sessionKeys,
        refreshKeyStatus,
        setupDiaryKeys,
        confirmRecoveryKeySaved,
        unlockWithPassword,
        unlockWithRecoveryKey,
        changePassword,
        lockDiary,
        clearError,
      }}
    >
      {children}
    </DiaryLockContext.Provider>
  );
}
