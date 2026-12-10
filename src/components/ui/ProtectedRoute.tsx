import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import {
  isPasswordRecoveryCallback,
  parseAuthCallbackError,
} from '../../lib/authHelpers';
import { DiaryUnlockGate } from '../crypto/DiaryUnlockGate';
import { AppShell } from './AppShell';
import { LoadingSpinner } from './LoadingSpinner';

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, loading, isPasswordRecovery } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <AppShell>
        <LoadingSpinner label="Opening your private journal…" />
      </AppShell>
    );
  }

  const callbackError = parseAuthCallbackError(location.search, location.hash);

  if (
    !callbackError &&
    (isPasswordRecovery || isPasswordRecoveryCallback(location.search, location.hash))
  ) {
    return (
      <Navigate
        to={{
          pathname: '/reset-password',
          search: location.search,
          hash: location.hash,
        }}
        replace
      />
    );
  }

  if (!user) {
    return (
      <Navigate
        to="/auth"
        state={{
          from: location.pathname,
          ...(callbackError ? { authCallbackError: callbackError } : {}),
        }}
        replace
      />
    );
  }

  return <DiaryUnlockGate>{children}</DiaryUnlockGate>;
}
