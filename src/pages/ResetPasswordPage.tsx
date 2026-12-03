import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Lock, Loader2, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { BrandLogo } from '../components/ui/BrandLogo';
import { SetupBanner } from '../components/ui/SetupBanner';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';

export function ResetPasswordPage() {
  const { updatePassword, user, loading: authLoading } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [done, setDone] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (password.length < 6) {
      setErrorMsg('Password must be at least 6 characters.');
      return;
    }
    if (password !== confirm) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    const res = await updatePassword(password);
    setSubmitting(false);

    if (res.error) {
      setErrorMsg(res.error);
      return;
    }

    setDone(true);
    toast('Password updated successfully.', 'success');
    window.setTimeout(() => navigate('/dashboard', { replace: true }), 1400);
  };

  return (
    <div className="min-h-screen bg-[#F5EEE5] paper-grain text-[#604B49] flex flex-col">
      <SetupBanner />
      <div className="max-w-5xl w-full mx-auto px-4 sm:px-6 py-6">
        <BrandLogo to="/" size="md" showTagline />
      </div>

      <div className="flex-1 flex items-center justify-center px-4 py-8">
        <div className="paper-card w-full max-w-md rounded-[2rem] p-7 sm:p-9 space-y-5">
          <div className="text-center space-y-1.5">
            <h1 className="font-serif-display text-3xl font-semibold text-[#463533]">
              Choose a new password
            </h1>
            <p className="text-sm text-[#846E6B]">
              Keep your diary safe with a password only you know.
            </p>
          </div>

          {!authLoading && !user && (
            <div className="rounded-2xl bg-[#E8DCD2]/70 px-4 py-3 text-xs text-[#604B49]">
              Open this page from the password reset link sent to your email so
              your recovery session is active.
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-2xl bg-[#D9AFA8]/30 border border-[#9A544E]/25 px-4 py-3 text-xs text-[#9A544E]"
            >
              {errorMsg}
            </div>
          )}

          {done ? (
            <div className="rounded-2xl bg-[#DCE8E1]/80 px-4 py-4 text-sm text-[#463533] flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-[#5D8570]" />
              <span>Password updated. Redirecting to your dashboard…</span>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              <div>
                <label
                  htmlFor="new-password"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-[#604B49] mb-1.5"
                >
                  New password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#846E6B] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="new-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter a new password"
                    className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 pl-10 pr-11 py-2.5 text-sm text-[#463533] focus:outline-none focus:border-[#604B49]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#846E6B] hover:text-[#604B49]"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="confirm-password"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-[#604B49] mb-1.5"
                >
                  Confirm new password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#846E6B] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="confirm-password"
                    type={showConfirm ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    placeholder="Re-enter your new password"
                    className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 pl-10 pr-11 py-2.5 text-sm text-[#463533] focus:outline-none focus:border-[#604B49]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm((v) => !v)}
                    aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#846E6B] hover:text-[#604B49]"
                  >
                    {showConfirm ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || !user}
                className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#604B49] py-3 text-sm font-medium text-[#FAF6F0] hover:bg-[#4D3B39] transition-all disabled:opacity-60"
              >
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Update Password</span>
              </button>
            </form>
          )}

          <div className="text-center">
            <Link to="/auth" className="text-xs text-[#846E6B] hover:underline">
              Back to Sign In
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
