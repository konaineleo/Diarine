import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import type { Profile } from '../types/database';
import {
  DEV_PREVIEW_USER_ID,
  getPreviewProfile,
  isDevPreviewActive,
  setDevPreviewActive,
} from '../lib/devPreviewStore';
import { executeAuthSignOut } from '../lib/lockUiCleanup';
import { isSupabaseConfigured, supabase } from '../lib/supabase';

interface SignUpInput {
  displayName: string;
  username: string;
  email: string;
  password: string;
  preferredLanguage?: string;
}

interface AuthContextValue {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  configured: boolean;
  isDevPreview: boolean;
  enterDevPreview: () => void;
  exitDevPreview: () => void;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signUp: (
    input: SignUpInput,
  ) => Promise<{ error: string | null; needsConfirmation: boolean }>;
  signOut: () => Promise<{ error: string | null }>;
  sendPasswordReset: (email: string) => Promise<{ error: string | null }>;
  updatePassword: (newPassword: string) => Promise<{ error: string | null }>;
  checkUsernameAvailable: (username: string) => Promise<boolean | null>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function mapAuthErrorMessage(rawMessage: string, errorCode?: string): string {
  const lower = rawMessage.toLowerCase();
  const code = (errorCode || '').toLowerCase();

  if (
    code === 'invalid_credentials' ||
    lower.includes('invalid login credentials')
  ) {
    return 'Incorrect email address or password. Please check your details and try again.';
  }
  if (
    code === 'email_not_confirmed' ||
    lower.includes('email not confirmed')
  ) {
    return 'Your email is not confirmed yet. Please open the verification link in your inbox before signing in.';
  }
  if (
    code === 'over_email_send_rate_limit' ||
    lower.includes('email rate limit') ||
    lower.includes('over_email_send_rate_limit')
  ) {
    return 'The email sending limit for this app has been reached temporarily. Please wait a while before requesting another confirmation or reset email.';
  }
  if (
    code === 'over_request_rate_limit' ||
    lower.includes('for security purposes') ||
    lower.includes('over_request_rate_limit') ||
    (lower.includes('after') && lower.includes('second'))
  ) {
    const secondsMatch = rawMessage.match(/(\d+)\s*seconds?/i);
    return secondsMatch
      ? `Please wait ${secondsMatch[1]} seconds before trying again.`
      : 'Please wait a moment before trying again.';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'Too many authentication requests right now. Please pause for a moment and try again.';
  }
  if (
    code === 'user_already_exists' ||
    code === 'email_exists' ||
    lower.includes('user already registered') ||
    lower.includes('already been registered')
  ) {
    return 'An account with this email address already exists. Try signing in instead.';
  }
  if (code === 'same_password') {
    return 'Please choose a new password that is different from your current one.';
  }
  if (
    code === 'weak_password' ||
    lower.includes('password should be at least') ||
    lower.includes('weak password')
  ) {
    return 'Please choose a stronger password that is at least 6 characters long.';
  }
  if (
    code === 'validation_failed' ||
    lower.includes('invalid email') ||
    lower.includes('unable to validate email')
  ) {
    return 'Please enter a valid email address.';
  }
  return 'Authentication could not be completed right now. Please check your details and try again.';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured);
  const [devPreview, setDevPreview] = useState<boolean>(() => isDevPreviewActive());

  const enterDevPreview = useCallback(() => {
    if (!import.meta.env.DEV) return;
    setDevPreviewActive(true);
    setDevPreview(true);
    setProfile(getPreviewProfile());
  }, []);

  const exitDevPreview = useCallback(() => {
    if (!import.meta.env.DEV) return;
    setDevPreviewActive(false);
    setDevPreview(false);
    if (!session) {
      setProfile(null);
    }
  }, [session]);

  const loadProfile = useCallback(async (userId: string) => {
    if (!supabase) return;
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (!error && data) {
      setProfile(data as Profile);
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    if (import.meta.env.DEV && devPreview && !session) {
      setProfile(getPreviewProfile());
      return;
    }
    const uid = user?.id;
    if (uid) {
      await loadProfile(uid);
    }
  }, [devPreview, session, user, loadProfile]);

  useEffect(() => {
    if (!supabase) {
      return;
    }

    let active = true;

    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return;
      setSession(data.session);
      setUser(data.session?.user ?? null);
      if (data.session?.user) {
        await loadProfile(data.session.user.id);
      }
      if (active) setLoading(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      if (nextSession?.user) {
        void loadProfile(nextSession.user.id);
      } else {
        setProfile(null);
      }
      setLoading(false);
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [loadProfile]);

  const checkUsernameAvailable = useCallback(async (username: string) => {
    if (!supabase) return null;
    const clean = username.trim().toLowerCase();
    if (clean.length < 3) return null;
    const { data, error } = await supabase.rpc('is_username_available', {
      candidate: clean,
    });
    if (error || typeof data !== 'boolean') {
      return null;
    }
    return data;
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    if (!supabase) {
      return { error: 'Supabase is not configured yet.' };
    }
    if (import.meta.env.DEV) {
      setDevPreviewActive(false);
      setDevPreview(false);
    }
    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    return { error: error ? mapAuthErrorMessage(error.message, error.code) : null };
  }, []);

  const signUp = useCallback(async (input: SignUpInput) => {
    if (!supabase) {
      return { error: 'Supabase is not configured yet.', needsConfirmation: false };
    }
    if (import.meta.env.DEV) {
      setDevPreviewActive(false);
      setDevPreview(false);
    }
    const cleanUsername = input.username
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '');

    const { data: available, error: rpcError } = await supabase.rpc(
      'is_username_available',
      { candidate: cleanUsername },
    );
    if (!rpcError && available === false) {
      return {
        error: 'This username is already taken. Please choose another unique username.',
        needsConfirmation: false,
      };
    }

    const { data, error } = await supabase.auth.signUp({
      email: input.email.trim(),
      password: input.password,
      options: {
        emailRedirectTo: `${window.location.origin}/dashboard`,
        data: {
          username: cleanUsername,
          display_name: input.displayName.trim(),
          preferred_language: input.preferredLanguage || 'en-US',
        },
      },
    });

    if (error) {
      return {
        error: mapAuthErrorMessage(error.message, error.code),
        needsConfirmation: false,
      };
    }

    const needsConfirmation = Boolean(data.user && !data.session);
    return { error: null, needsConfirmation };
  }, []);

  const signOut = useCallback(async (): Promise<{ error: string | null }> => {
    if (import.meta.env.DEV && devPreview && !session) {
      exitDevPreview();
      return { error: null };
    }
    if (!supabase) {
      setSession(null);
      setUser(null);
      setProfile(null);
      return { error: null };
    }
    return executeAuthSignOut(supabase.auth, {
      clearState: () => {
        setSession(null);
        setUser(null);
        setProfile(null);
      },
      syncSession: (activeSession) => {
        setSession(activeSession);
        setUser(activeSession.user ?? null);
      },
    });
  }, [devPreview, session, exitDevPreview]);

  const sendPasswordReset = useCallback(async (email: string) => {
    if (!supabase) {
      return { error: 'Supabase is not configured yet.' };
    }
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    return { error: error ? mapAuthErrorMessage(error.message, error.code) : null };
  }, []);

  const updatePassword = useCallback(async (newPassword: string) => {
    if (!supabase) {
      return { error: 'Supabase is not configured yet.' };
    }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    return { error: error ? mapAuthErrorMessage(error.message, error.code) : null };
  }, []);

  const isDevPreview = Boolean(import.meta.env.DEV && devPreview && !session);

  const effectiveUser: User | null = isDevPreview
    ? ({
        id: DEV_PREVIEW_USER_ID,
        email: 'demo-preview@diarine.local',
      } as User)
    : user;

  const effectiveProfile: Profile | null = isDevPreview
    ? profile ?? getPreviewProfile()
    : profile;

  return (
    <AuthContext.Provider
      value={{
        user: effectiveUser,
        session,
        profile: effectiveProfile,
        loading,
        configured: isSupabaseConfigured,
        isDevPreview,
        enterDevPreview,
        exitDevPreview,
        signIn,
        signUp,
        signOut,
        sendPasswordReset,
        updatePassword,
        checkUsernameAvailable,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
