import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from './components/ui/ProtectedRoute';
import { AuthProvider } from './contexts/AuthContext';
import { DiaryLockProvider } from './contexts/DiaryLockContext';
import { ToastProvider } from './contexts/ToastContext';
import { AuthPage } from './pages/AuthPage';
import { CommunityPage } from './pages/CommunityPage';
import { DashboardPage } from './pages/DashboardPage';
import { DiaryEntryPage } from './pages/DiaryEntryPage';
import { DiaryPage } from './pages/DiaryPage';
import { LandingPage } from './pages/LandingPage';
import { MemoryLanePage } from './pages/MemoryLanePage';
import { MoodTrackerPage } from './pages/MoodTrackerPage';
import { ProfilePage } from './pages/ProfilePage';
import { PublicProfilePage } from './pages/PublicProfilePage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { SpeakWritePage } from './pages/SpeakWritePage';

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <DiaryLockProvider>
          <ToastProvider>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/auth" element={<AuthPage />} />
            <Route path="/login" element={<AuthPage defaultMode="signin" />} />
            <Route path="/register" element={<AuthPage defaultMode="signup" />} />
            <Route
              path="/forgot-password"
              element={<AuthPage defaultMode="forgot" />}
            />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route
              path="/dashboard"
              element={
                <ProtectedRoute>
                  <DashboardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/speak"
              element={
                <ProtectedRoute>
                  <SpeakWritePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/diary"
              element={
                <ProtectedRoute>
                  <DiaryPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/diary/:id"
              element={
                <ProtectedRoute>
                  <DiaryEntryPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/moods"
              element={
                <ProtectedRoute>
                  <MoodTrackerPage />
                </ProtectedRoute>
              }
            />
            <Route path="/thoughts" element={<CommunityPage />} />
            <Route
              path="/memories"
              element={
                <ProtectedRoute>
                  <MemoryLanePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/profile"
              element={
                <ProtectedRoute>
                  <ProfilePage />
                </ProtectedRoute>
              }
            />
            <Route path="/u/:username" element={<PublicProfilePage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </ToastProvider>
        </DiaryLockProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
