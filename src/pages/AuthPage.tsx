import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Lock,
  Mail,
  User,
  Sparkles,
  ArrowLeft,
  Loader2,
  CheckCircle2,
  Eye,
  EyeOff,
  AlertCircle,
} from 'lucide-react';
import { BrandLogo } from '../components/ui/BrandLogo';
import { SetupBanner } from '../components/ui/SetupBanner';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import {
  isEmailNotConfirmedError,
  isPasswordRecoveryCallback,
  parseAuthCallbackError,
  stripAuthCallbackParams,
} from '../lib/authHelpers';

type AuthMode = 'signin' | 'signup' | 'forgot';

interface AuthPageProps {
  defaultMode?: AuthMode;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_PATTERN = /^[a-z0-9_]{3,24}$/;

export function AuthPage({ defaultMode }: AuthPageProps) {
  const {
    user,
    loading: authLoading,
    signIn,
    signInWithGoogle,
    signUp,
    resendConfirmation,
    sendPasswordReset,
    checkUsernameAvailable,
    configured,
    enterDevPreview,
    authCallbackError,
    clearAuthCallbackError,
    isPasswordRecovery,
  } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const resolveMode = (): AuthMode => {
    const param = searchParams.get('mode');
    if (param === 'signup' || param === 'forgot' || param === 'signin') {
      return param;
    }
    return defaultMode ?? 'signin';
  };

  const [mode, setMode] = useState<AuthMode>(resolveMode);

  // Shared fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Registration fields
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [usernameStatus, setUsernameStatus] = useState<
    'idle' | 'checking' | 'available' | 'taken' | 'invalid'
  >('idle');

  const locationState = location.state as
    | { from?: string; authCallbackError?: string }
    | null;
  const redirectTo = locationState?.from || '/dashboard';
  const [initialUrlCallbackError] = useState(
    () =>
      locationState?.authCallbackError ||
      parseAuthCallbackError(location.search, location.hash) ||
      '',
  );
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const submitLockRef = useRef<boolean>(false);
  const [errorMsg, setErrorMsg] = useState(() => initialUrlCallbackError);
  const [infoMsg, setInfoMsg] = useState('');
  const [canResendConfirmation, setCanResendConfirmation] = useState(() =>
    Boolean(initialUrlCallbackError),
  );

  const displayedError = errorMsg || authCallbackError || '';
  const showResendPanel =
    (canResendConfirmation || Boolean(authCallbackError)) && mode !== 'forgot';

  useEffect(() => {
    if (authLoading) return;
    const urlError = parseAuthCallbackError(location.search, location.hash);
    if (
      !urlError &&
      (isPasswordRecovery || isPasswordRecoveryCallback(location.search, location.hash))
    ) {
      navigate(
        {
          pathname: '/reset-password',
          search: location.search,
          hash: location.hash,
        },
        { replace: true },
      );
      return;
    }
    if (user) {
      navigate(redirectTo, { replace: true });
    }
  }, [
    authLoading,
    user,
    isPasswordRecovery,
    location.search,
    location.hash,
    navigate,
    redirectTo,
  ]);

  useEffect(() => {
    const urlError = parseAuthCallbackError(location.search, location.hash);
    if (!urlError && !locationState?.authCallbackError) return;

    const cleanedSearch = stripAuthCallbackParams(location.search).toString();
    navigate(
      {
        pathname: location.pathname,
        search: cleanedSearch ? `?${cleanedSearch}` : '',
      },
      {
        replace: true,
        state: locationState?.from ? { from: locationState.from } : undefined,
      },
    );
  }, [
    location.pathname,
    location.search,
    location.hash,
    locationState?.authCallbackError,
    locationState?.from,
    navigate,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    const resetBusyState = () => {
      submitLockRef.current = false;
      setSubmitting(false);
      setGoogleSubmitting(false);
    };
    window.addEventListener('pageshow', resetBusyState);
    return () => {
      window.removeEventListener('pageshow', resetBusyState);
    };
  }, []);

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setErrorMsg('');
    setInfoMsg('');
    setCanResendConfirmation(false);
    clearAuthCallbackError();
    setShowPassword(false);
    setShowConfirmPassword(false);
    if (next === 'signin') {
      setSearchParams({}, { replace: true });
    } else {
      setSearchParams({ mode: next }, { replace: true });
    }
  };

  // Debounced username availability check during signup
  useEffect(() => {
    if (mode !== 'signup') return;
    const normalized = username.trim().toLowerCase();
    if (!normalized) {
      setUsernameStatus('idle');
      return;
    }
    if (!USERNAME_PATTERN.test(normalized)) {
      setUsernameStatus('invalid');
      return;
    }
    if (!configured) {
      setUsernameStatus('idle');
      return;
    }

    let active = true;
    setUsernameStatus('checking');
    const timer = window.setTimeout(async () => {
      const available = await checkUsernameAvailable(normalized);
      if (!active) return;
      if (available === true) setUsernameStatus('available');
      else if (available === false) setUsernameStatus('taken');
      else setUsernameStatus('idle');
    }, 350);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [mode, username, configured, checkUsernameAvailable]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || submitting || googleSubmitting) {
      return;
    }

    setErrorMsg('');
    setInfoMsg('');
    setCanResendConfirmation(false);
    clearAuthCallbackError();

    if (!configured) {
      setErrorMsg(
        'Supabase environment variables are not configured yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to your .env file.',
      );
      return;
    }

    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }

    if (mode === 'forgot') {
      submitLockRef.current = true;
      setSubmitting(true);
      try {
        const res = await sendPasswordReset(trimmedEmail);
        if (res.error) {
          setErrorMsg(res.error);
        } else {
          setInfoMsg(
            'If an account exists for this email address, a password reset link has been sent to your inbox.',
          );
          toast('Password reset link sent.', 'success');
        }
      } finally {
        submitLockRef.current = false;
        setSubmitting(false);
      }
      return;
    }

    if (password.length < 6) {
      setErrorMsg('Password must be at least 6 characters long.');
      return;
    }

    if (mode === 'signup') {
      if (displayName.trim().length < 2) {
        setErrorMsg('Please enter your display name (at least 2 characters).');
        return;
      }

      const normalizedUsername = username.trim().toLowerCase();
      if (!USERNAME_PATTERN.test(normalizedUsername)) {
        setErrorMsg(
          'Username must be 3–24 characters using only lowercase letters, numbers, and underscores.',
        );
        return;
      }

      if (usernameStatus === 'taken') {
        setErrorMsg('That username is already taken. Please choose another one.');
        return;
      }

      if (password !== confirmPassword) {
        setErrorMsg('Passwords do not match. Please double-check both fields.');
        return;
      }

      submitLockRef.current = true;
      setSubmitting(true);
      try {
        const res = await signUp({
          displayName: displayName.trim(),
          username: normalizedUsername,
          email: trimmedEmail,
          password,
        });

        if (res.error) {
          setErrorMsg(res.error);
          return;
        }

        if (res.needsConfirmation) {
          setCanResendConfirmation(true);
          setInfoMsg(
            'Your little world is created! Please verify your email using the link we just sent, then return here to open your diary.',
          );
          toast('Verification email sent. Check your inbox.', 'info');
        } else {
          toast('Welcome to diarine. Your little world is ready.', 'success');
          navigate('/dashboard', { replace: true });
        }
      } finally {
        submitLockRef.current = false;
        setSubmitting(false);
      }
      return;
    }

    // Sign in
    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const res = await signIn(trimmedEmail, password);
      if (res.error) {
        setErrorMsg(res.error);
        if (isEmailNotConfirmedError(res.error)) {
          setCanResendConfirmation(true);
        }
        return;
      }

      toast('Welcome back to your diary.', 'success');
      navigate(redirectTo, { replace: true });
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (submitLockRef.current || submitting || googleSubmitting) {
      return;
    }

    setErrorMsg('');
    setInfoMsg('');
    clearAuthCallbackError();

    if (!configured) {
      setErrorMsg(
        'Supabase environment variables are not configured yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to your .env file.',
      );
      return;
    }

    submitLockRef.current = true;
    setGoogleSubmitting(true);
    try {
      const res = await signInWithGoogle();
      if (res.error) {
        setErrorMsg(res.error);
        submitLockRef.current = false;
        setGoogleSubmitting(false);
      }
    } catch {
      setErrorMsg('Google sign-in could not be started right now. Please try again.');
      submitLockRef.current = false;
      setGoogleSubmitting(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (resending || submitting || googleSubmitting) return;
    setErrorMsg('');
    clearAuthCallbackError();
    if (!configured) {
      setInfoMsg('');
      setErrorMsg(
        'Supabase environment variables are not configured yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to your .env file.',
      );
      return;
    }

    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setInfoMsg('');
      setErrorMsg(
        'Enter your email address below, then click Resend verification email.',
      );
      return;
    }

    setResending(true);
    try {
      const res = await resendConfirmation(trimmedEmail);
      if (res.error) {
        setInfoMsg('');
        setErrorMsg(res.error);
        return;
      }
      setInfoMsg(
        'Verification email resent! Please check your inbox and spam folder.',
      );
      toast('Verification email resent. Check your inbox.', 'info');
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5EEE5] paper-grain text-[#604B49] flex flex-col">
      <SetupBanner />

      <header className="max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 flex items-center justify-between gap-2">
        <BrandLogo to="/" size="md" showTagline />
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full px-3 sm:px-3.5 py-2 text-xs sm:text-sm text-[#846E6B] hover:text-[#604B49] hover:bg-[#E8DCD2]/50 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back home</span>
        </Link>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-6 sm:py-10">
        <div className="paper-card w-full max-w-md rounded-[2rem] p-7 sm:p-10 space-y-6 transition-all duration-300">
          {/* Header */}
          <div className="text-center space-y-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E8DCD2]/75 px-3 py-1 text-[11px] font-medium tracking-wide text-[#604B49]">
              <Sparkles className="w-3 h-3 text-[#7D6A9C]" />
              <span className="lowercase font-serif-display text-sm font-semibold">
                diarine.
              </span>
            </span>

            {mode === 'signin' ? (
              <>
                <h1 className="font-serif-display text-3xl sm:text-[2.1rem] font-semibold text-[#463533] leading-snug">
                  Welcome back. Your little world has been waiting for you.
                </h1>
                <p className="text-xs text-[#846E6B]">
                  Your voice. Your memories. Your little world.
                </p>
              </>
            ) : mode === 'signup' ? (
              <>
                <h1 className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533]">
                  Create your little world
                </h1>
                <p className="text-sm text-[#846E6B]">
                  A quiet, private sanctuary for your voice and memories.
                </p>
              </>
            ) : (
              <>
                <h1 className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533]">
                  Recover your diary
                </h1>
                <p className="text-sm text-[#846E6B]">
                  Enter your email address and we will send you a password reset link.
                </p>
              </>
            )}
          </div>

          {displayedError && (
            <div
              role="alert"
              className="rounded-2xl bg-[#D9AFA8]/30 border border-[#9A544E]/30 px-4 py-3 text-xs text-[#9A544E] flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{displayedError}</span>
            </div>
          )}

          {infoMsg && (
            <div
              role="status"
              className="rounded-2xl bg-[#DCE8E1]/80 border border-[#5D8570]/30 px-4 py-3 text-xs text-[#463533] flex items-start gap-2.5"
            >
              <CheckCircle2 className="w-4 h-4 text-[#5D8570] shrink-0 mt-0.5" />
              <span>{infoMsg}</span>
            </div>
          )}

          {showResendPanel && (
            <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#E8DCD2]/55 border border-[#604B49]/15 px-4 py-2.5 text-xs text-[#604B49]">
              <span>Didn&apos;t receive the confirmation email?</span>
              <button
                type="button"
                onClick={() => void handleResendConfirmation()}
                disabled={resending || submitting || googleSubmitting}
                className="inline-flex items-center gap-1.5 font-semibold text-[#604B49] hover:underline disabled:opacity-50 whitespace-nowrap"
              >
                {resending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{resending ? 'Sending…' : 'Resend email'}</span>
              </button>
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
            {mode === 'signup' && (
              <>
                <div>
                  <label
                    htmlFor="auth-display-name"
                    className="block text-[11px] font-semibold uppercase tracking-wider text-[#604B49] mb-1.5"
                  >
                    Display name
                  </label>
                  <div className="relative">
                    <Sparkles className="w-4 h-4 text-[#846E6B] absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-display-name"
                      type="text"
                      required
                      autoComplete="name"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="How your diary greets you"
                      className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 pl-10 pr-4 py-2.5 text-sm text-[#463533] placeholder:text-[#846E6B]/65 focus:outline-none focus:border-[#604B49] transition-colors"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="auth-username"
                      className="block text-[11px] font-semibold uppercase tracking-wider text-[#604B49]"
                    >
                      Unique username
                    </label>
                    {usernameStatus === 'checking' && (
                      <span className="text-[11px] text-[#846E6B]">Checking…</span>
                    )}
                    {usernameStatus === 'available' && (
                      <span className="text-[11px] text-[#5D8570] font-medium">
                        Available
                      </span>
                    )}
                    {usernameStatus === 'taken' && (
                      <span className="text-[11px] text-[#9A544E] font-medium">
                        Already taken
                      </span>
                    )}
                    {usernameStatus === 'invalid' && (
                      <span className="text-[11px] text-[#9A544E]">
                        3–24 chars (a-z, 0-9, _)
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <User className="w-4 h-4 text-[#846E6B] absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-username"
                      type="text"
                      required
                      autoComplete="username"
                      value={username}
                      onChange={(e) =>
                        setUsername(e.target.value.toLowerCase().replace(/\s+/g, ''))
                      }
                      placeholder="quiet_meadow"
                      className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 pl-10 pr-4 py-2.5 text-sm text-[#463533] placeholder:text-[#846E6B]/65 focus:outline-none focus:border-[#604B49] transition-colors"
                    />
                  </div>
                </div>
              </>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="block text-[11px] font-semibold uppercase tracking-wider text-[#604B49] mb-1.5"
              >
                EMAIL ADDRESS
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#846E6B] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Enter your email"
                  className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 pl-10 pr-4 py-2.5 text-sm text-[#463533] placeholder:text-[#846E6B]/65 focus:outline-none focus:border-[#604B49] transition-colors"
                />
              </div>
            </div>

            {mode !== 'forgot' && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="auth-password"
                    className="block text-[11px] font-semibold uppercase tracking-wider text-[#604B49]"
                  >
                    PASSWORD
                  </label>
                  {mode === 'signin' && (
                    <button
                      type="button"
                      onClick={() => switchMode('forgot')}
                      className="text-xs text-[#846E6B] hover:text-[#604B49] underline transition-colors"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#846E6B] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    autoComplete={
                      mode === 'signin' ? 'current-password' : 'new-password'
                    }
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 pl-10 pr-11 py-2.5 text-sm text-[#463533] placeholder:text-[#846E6B]/65 focus:outline-none focus:border-[#604B49] transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#846E6B] hover:text-[#604B49] transition-colors"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
                {mode === 'signup' && password.length > 0 && password.length < 6 && (
                  <p className="text-[11px] text-[#9A544E] mt-1">
                    Use at least 6 characters.
                  </p>
                )}
              </div>
            )}

            {mode === 'signup' && (
              <div>
                <label
                  htmlFor="auth-confirm-password"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-[#604B49] mb-1.5"
                >
                  Confirm password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#846E6B] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="auth-confirm-password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter your password"
                    className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 pl-10 pr-11 py-2.5 text-sm text-[#463533] placeholder:text-[#846E6B]/65 focus:outline-none focus:border-[#604B49] transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((v) => !v)}
                    aria-label={
                      showConfirmPassword
                        ? 'Hide confirm password'
                        : 'Show confirm password'
                    }
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#846E6B] hover:text-[#604B49] transition-colors"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
                {confirmPassword.length > 0 && confirmPassword !== password && (
                  <p className="text-[11px] text-[#9A544E] mt-1">
                    Passwords do not match yet.
                  </p>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || googleSubmitting}
              className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#604B49] py-3.5 text-sm font-medium text-[#FAF6F0] shadow-sm hover:bg-[#4D3B39] active:scale-[0.99] transition-all disabled:opacity-60 mt-2"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {mode === 'signin'
                  ? 'Open my diary'
                  : mode === 'signup'
                    ? 'Create my little world'
                    : 'Send reset link'}
              </span>
            </button>
          </form>

          {mode !== 'forgot' && (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <div className="h-px flex-1 bg-[#604B49]/15" />
                <span className="text-[11px] uppercase tracking-wider text-[#846E6B] whitespace-nowrap">
                  or continue with
                </span>
                <div className="h-px flex-1 bg-[#604B49]/15" />
              </div>

              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                disabled={submitting || googleSubmitting}
                className="w-full inline-flex items-center justify-center gap-2.5 rounded-full bg-[#FAF6F0] border border-[#604B49]/20 py-3 px-4 text-sm font-medium text-[#463533] shadow-sm hover:bg-[#E8DCD2]/55 active:scale-[0.99] transition-all disabled:opacity-60"
              >
                {googleSubmitting ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#604B49]" />
                ) : (
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className="w-4 h-4 shrink-0"
                  >
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.09.74-2.49 1.16-4.22 1.16-3.24 0-5.98-2.19-6.96-5.14H1.04v3.14C3.05 21.14 7.21 24 12 24Z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.04 14.01a7.2 7.2 0 0 1 0-4.02V6.85H1.04a11.98 11.98 0 0 0 0 10.3l4-3.14Z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.8 0 3.41.62 4.68 1.84l3.51-3.51C18.07 1.19 15.3 0 12 0 7.21 0 3.05 2.86 1.04 6.85l4 3.14C6.02 6.94 8.76 4.75 12 4.75Z"
                    />
                  </svg>
                )}
                <span>
                  {googleSubmitting ? 'Connecting to Google…' : 'Continue with Google'}
                </span>
              </button>
            </div>
          )}

          {/* Bottom Mode Switch */}
          <div className="pt-2 border-t border-[#604B49]/10 text-center text-xs text-[#846E6B]">
            {mode === 'signin' ? (
              <button
                type="button"
                onClick={() => switchMode('signup')}
                className="hover:text-[#604B49] transition-colors"
              >
                New here?{' '}
                <span className="font-semibold text-[#604B49] underline underline-offset-2">
                  Create your little world.
                </span>
              </button>
            ) : mode === 'signup' ? (
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className="hover:text-[#604B49] transition-colors"
              >
                Already have a diary?{' '}
                <span className="font-semibold text-[#604B49] underline underline-offset-2">
                  Open my diary.
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className="font-semibold text-[#604B49] hover:underline"
              >
                Return to sign in
              </button>
            )}
          </div>

          {import.meta.env.DEV && (
            <div className="rounded-2xl bg-[#E8DCD2]/55 border border-[#604B49]/15 p-3.5 text-center space-y-2">
              <p className="text-[11px] text-[#846E6B]">
                Local development only — explore the UI with isolated sample
                entries without creating a Supabase account.
              </p>
              <button
                type="button"
                onClick={() => {
                  enterDevPreview();
                  toast('Entered Development Preview Mode (sample data).', 'info');
                  navigate('/dashboard', { replace: true });
                }}
                className="w-full rounded-full bg-[#FAF6F0] border border-[#604B49]/20 py-2 px-4 text-xs font-medium text-[#604B49] hover:bg-[#E8DCD2]/80 transition-colors"
              >
                Explore Diary UI (Dev Preview)
              </button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
