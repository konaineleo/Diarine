import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { parseAuthCallbackError } from '../../lib/authHelpers';
import { DiaryUnlockGate } from '../crypto/DiaryUnlockGate';
import { AppShell } from './AppShell';
import { LoadingSpinner } from './LoadingSpinner';

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <AppShell>
        <LoadingSpinner label="Opening your private journal…" />
      </AppShell>
    );
  }

  if (!user) {
    const callbackError = parseAuthCallbackError(location.search, location.hash);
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
