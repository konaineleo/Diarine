import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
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
    return <Navigate to="/auth" state={{ from: location.pathname }} replace />;
  }

  return <DiaryUnlockGate>{children}</DiaryUnlockGate>;
}
