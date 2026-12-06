import { createContext, useContext } from 'react';
import type { Argon2idParams, DerivePasswordKekOptions, DmkSessionKeys } from '../crypto/index.ts';
import type { KeyStoreAdapter } from '../lib/keyManagerService.ts';

export const DIARY_INACTIVITY_LOCK_MS = 15 * 60 * 1000;

export type DiaryLockStatus =
  | 'loading'
  | 'unconfigured'
  | 'incomplete'
  | 'locked'
  | 'unlocked';

export interface DiaryLockContextValue {
  status: DiaryLockStatus;
  error: string | null;
  busy: boolean;
  /** Non-null only for the one-time setup confirmation step in RAM, then cleared. */
  pendingRecoveryKey: string | null;
  sessionKeys: DmkSessionKeys | null;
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
  clearError: () => void;
}

export interface DiaryLockProviderProps {
  children: React.ReactNode;
  store?: KeyStoreAdapter;
  workerOptions?: DerivePasswordKekOptions;
  inactivityTimeoutMs?: number;
}

export const DiaryLockContext = createContext<DiaryLockContextValue | undefined>(undefined);

export function useDiaryLock(): DiaryLockContextValue {
  const ctx = useContext(DiaryLockContext);
  if (!ctx) {
    throw new Error('useDiaryLock must be used inside DiaryLockProvider');
  }
  return ctx;
}
