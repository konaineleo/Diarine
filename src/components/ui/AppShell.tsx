import { useContext, type ReactNode } from 'react';
import { NavLink, Link, useNavigate } from 'react-router-dom';
import {
  Home,
  BookOpen,
  Mic,
  Sparkles,
  Clock,
  User,
  Lock,
  LogOut,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { SetupBanner } from './SetupBanner';
import { useAuth } from '../../contexts/AuthContext';
import { DiaryLockContext } from '../../contexts/useDiaryLock';
import { useToast } from '../../contexts/ToastContext';
import { signOutWithImmediateLock } from '../../lib/lockUiCleanup';

interface AppShellProps {
  children: ReactNode;
}

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Home', icon: Home },
  { to: '/diary', label: 'My Diary', icon: BookOpen },
  { to: '/speak', label: 'Speak / Write', icon: Mic, prominent: true },
  { to: '/thoughts', label: 'Little Thoughts', icon: Sparkles },
  { to: '/memories', label: 'Memory Lane', icon: Clock },
  { to: '/profile', label: 'Profile', icon: User },
];

export function AppShell({ children }: AppShellProps) {
  const { user, profile, signOut, isDevPreview, exitDevPreview } = useAuth();
  const lockCtx = useContext(DiaryLockContext);
  const { toast } = useToast();
  const navigate = useNavigate();

  const handleLogout = async () => {
    const result = await signOutWithImmediateLock(() => lockCtx?.lockDiary(), signOut);
    if (result.signedOut) {
      toast(isDevPreview ? 'Exited preview mode.' : 'Signed out safely.', 'info');
      navigate(isDevPreview ? '/auth' : '/', { replace: true });
    } else {
      toast('Diary locked locally, but sign-out did not complete cleanly. Please retry.', 'error');
    }
  };

  const handleManualLock = () => {
    if (!lockCtx) return;
    lockCtx.lockDiary();
    toast('Diary locked. Keys cleared from memory.', 'info');
  };

  return (
    <div className="min-h-screen bg-[#F5EEE5] paper-grain text-[#604B49] flex flex-col">
      {import.meta.env.DEV
        ? isDevPreview && (
            <div className="bg-[#C8B6D9]/45 border-b border-[#604B49]/15 px-4 py-2 text-xs text-[#463533]">
              <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong>Development Preview Mode</strong> — Viewing sample data
                  only. Changes stay local to this browser session and never touch
                  Supabase.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    exitDevPreview();
                    toast('Exited preview mode.', 'info');
                    navigate('/auth', { replace: true });
                  }}
                  className="rounded-full bg-[#FAF6F0] border border-[#604B49]/20 px-3 py-1 font-medium text-[#604B49] hover:bg-[#E8DCD2] transition-colors"
                >
                  Exit Preview
                </button>
              </div>
            </div>
          )
        : null}
      <SetupBanner />

      {/* Desktop / Tablet Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-[#604B49]/10 bg-[#F5EEE5]/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <BrandLogo to={user ? '/dashboard' : '/'} size="md" />

          <nav
            aria-label="Primary navigation"
            className="hidden lg:flex items-center gap-1 xl:gap-2 min-w-0"
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              if (item.prominent) {
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    className={({ isActive }) =>
                      `whitespace-nowrap inline-flex items-center gap-1.5 xl:gap-2 rounded-full px-3 xl:px-4 py-2 text-xs xl:text-sm font-medium transition-all shadow-xs ${
                        isActive
                          ? 'bg-[#604B49] text-[#FAF6F0]'
                          : 'bg-[#D9AFA8]/55 text-[#604B49] hover:bg-[#D9AFA8]/80'
                      }`
                    }
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              }
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    `whitespace-nowrap inline-flex items-center gap-1.5 rounded-full px-2.5 xl:px-3.5 py-2 text-xs xl:text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-[#E8DCD2] text-[#604B49]'
                        : 'text-[#846E6B] hover:text-[#604B49] hover:bg-[#E8DCD2]/50'
                    }`
                  }
                >
                  <Icon className="w-4 h-4" />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </nav>

          <div className="flex items-center gap-3">
            {user ? (
              <div className="flex items-center gap-2">
                <Link
                  to="/profile"
                  className="flex items-center gap-2 rounded-full bg-[#FAF6F0] border border-[#604B49]/12 pl-1.5 pr-3 py-1 hover:border-[#604B49]/30 transition-colors"
                >
                  {profile?.avatar_url ? (
                    <img
                      src={profile.avatar_url}
                      alt={profile.username}
                      className="w-6 h-6 rounded-full object-cover"
                    />
                  ) : (
                    <span className="w-6 h-6 rounded-full bg-[#C8B6D9]/60 flex items-center justify-center text-xs font-semibold text-[#604B49]">
                      {(profile?.username?.[0] || user.email?.[0] || 'd').toUpperCase()}
                    </span>
                  )}
                  <span className="text-xs font-medium text-[#604B49] hidden sm:inline">
                    {profile?.username ? `@${profile.username}` : 'My space'}
                  </span>
                </Link>
                {lockCtx?.status === 'unlocked' && (
                  <button
                    type="button"
                    onClick={handleManualLock}
                    title="Lock diary"
                    aria-label="Lock diary"
                    className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center p-2 rounded-full text-[#604B49] hover:bg-[#E8DCD2]/60 transition-colors"
                  >
                    <Lock className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  title="Sign out"
                  aria-label="Sign out"
                  className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center p-2 rounded-full text-[#846E6B] hover:text-[#9A544E] hover:bg-[#E8DCD2]/60 transition-colors"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <Link
                to="/auth"
                className="rounded-full bg-[#604B49] px-4 py-1.5 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39] transition-colors"
              >
                Sign in
              </Link>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 pt-6 pb-28 lg:pb-14 min-w-0">
        {children}
      </main>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 border-t border-[#604B49]/12 bg-[#FAF6F0]/95 backdrop-blur-md px-2 pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-6 items-center h-[68px] pb-1.5 max-w-lg mx-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            if (item.prominent) {
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  aria-label="Speak or Write"
                  className="flex flex-col items-center justify-center -mt-3.5"
                >
                  {({ isActive }) => (
                    <>
                      <span
                        className={`w-11 h-11 rounded-full flex items-center justify-center shadow-md border-2 border-[#FAF6F0] transition-transform active:scale-95 ${
                          isActive
                            ? 'bg-[#604B49] text-[#FAF6F0]'
                            : 'bg-[#D9AFA8] text-[#604B49]'
                        }`}
                      >
                        <Icon className="w-5 h-5" />
                      </span>
                      <span className="text-[10px] font-medium text-[#604B49] mt-0.5">
                        Speak
                      </span>
                    </>
                  )}
                </NavLink>
              );
            }

            const shortLabel =
              item.label === 'My Diary'
                ? 'Diary'
                : item.label === 'Little Thoughts'
                  ? 'Thoughts'
                  : item.label === 'Memory Lane'
                    ? 'Memories'
                    : item.label;

            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `flex flex-col items-center justify-center h-full gap-0.5 text-[10px] font-medium transition-colors ${
                    isActive ? 'text-[#604B49]' : 'text-[#846E6B]'
                  }`
                }
              >
                <Icon className="w-4 h-4" />
                <span>{shortLabel}</span>
              </NavLink>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
