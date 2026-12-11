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
  DUPLICATE_SIGNUP_OBFUSCATED_MESSAGE,
  getAuthEmailRedirectUrl,
  getAuthRedirectUrl,
  getPasswordResetRedirectUrl,
  isObfuscatedDuplicateSignup,
  isPasswordRecoveryCallback,
  mapAuthErrorMessage,
  parseAuthCallbackError,
} from '../lib/authHelpers';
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
  signInWithGoogle: () => Promise<{ error: string | null }>;
  signUp: (
    input: SignUpInput,
  ) => Promise<{ error: string | null; needsConfirmation: boolean }>;
  resendConfirmation: (email: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<{ error: string | null }>;
  sendPasswordReset: (email: string) => Promise<{ error: string | null }>;
  updatePassword: (newPassword: string) => Promise<{ error: string | null }>;
  checkUsernameAvailable: (username: string) => Promise<boolean | null>;
  refreshProfile: () => Promise<void>;
  authCallbackError: string | null;
  clearAuthCallbackError: () => void;
  isPasswordRecovery: boolean;
  clearPasswordRecovery: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured);
  const [authCallbackError, setAuthCallbackError] = useState<string | null>(null);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const search = window.location?.search ?? '';
    const hash = window.location?.hash ?? '';
    return (
      !parseAuthCallbackError(search, hash) &&
      isPasswordRecoveryCallback(search, hash)
    );
  });
  const [devPreview, setDevPreview] = useState<boolean>(() => isDevPreviewActive());

  const clearAuthCallbackError = useCallback(() => {
    setAuthCallbackError(null);
  }, []);

  const clearPasswordRecovery = useCallback(() => {
    setIsPasswordRecovery(false);
  }, []);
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

    supabase.auth
      .getSession()
      .then(async ({ data, error }) => {
        if (!active) return;
        if (error && !data.session) {
          const search = typeof window !== 'undefined' ? window.location.search : '';
          const hash = typeof window !== 'undefined' ? window.location.hash : '';
          if (search.includes('code=') || search.includes('error=') || hash.includes('error=')) {
            setAuthCallbackError(mapAuthErrorMessage(error.message, error.code));
          }
        }
        setSession(data.session);
        setUser(data.session?.user ?? null);
        if (data.session?.user) {
          setAuthCallbackError(null);
          await loadProfile(data.session.user.id);
        }
        if (active) setLoading(false);
      })
      .catch(() => {
        if (active) setLoading(false);
      });

    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
        setAuthCallbackError(null);
      } else if (event === 'SIGNED_OUT' || !nextSession) {
        setIsPasswordRecovery(false);
      }
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      if (nextSession?.user) {
        setAuthCallbackError(null);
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

  const signInWithGoogle = useCallback(async () => {
    if (!supabase) {
      return { error: 'Supabase is not configured yet.' };
    }
    if (import.meta.env.DEV) {
      setDevPreviewActive(false);
      setDevPreview(false);
    }
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: getAuthRedirectUrl(),
        queryParams: {
          prompt: 'select_account',
        },
      },
    });
    return {
      error: error ? mapAuthErrorMessage(error.message, error.code) : null,
    };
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

    const emailRedirectTo = getAuthEmailRedirectUrl();
    const { data, error } = await supabase.auth.signUp({
      email: input.email.trim(),
      password: input.password,
      options: {
        emailRedirectTo,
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

    if (isObfuscatedDuplicateSignup(data.user, data.session)) {
      return {
        error: DUPLICATE_SIGNUP_OBFUSCATED_MESSAGE,
        needsConfirmation: false,
      };
    }

    if (!data.user && !data.session) {
      return {
        error: 'Your account could not be created right now. No verification email was sent.',
        needsConfirmation: false,
      };
    }

    const needsConfirmation = Boolean(data.user && !data.session);
    return { error: null, needsConfirmation };
  }, []);

  const resendConfirmation = useCallback(
    async (email: string): Promise<{ error: string | null }> => {
      if (!supabase) {
        return { error: 'Supabase is not configured yet.' };
      }
      const trimmedEmail = email.trim();
      if (!trimmedEmail) {
        return { error: 'Please enter your email address first.' };
      }
      const emailRedirectTo = getAuthEmailRedirectUrl();
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: trimmedEmail,
        options: emailRedirectTo ? { emailRedirectTo } : undefined,
      });
      return {
        error: error ? mapAuthErrorMessage(error.message, error.code) : null,
      };
    },
    [],
  );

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
        setIsPasswordRecovery(false);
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
      redirectTo: getPasswordResetRedirectUrl(),
    });
    return { error: error ? mapAuthErrorMessage(error.message, error.code) : null };
  }, []);

  const updatePassword = useCallback(async (newPassword: string) => {
    if (!supabase) {
      return { error: 'Supabase is not configured yet.' };
    }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (!error) {
      setIsPasswordRecovery(false);
    }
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
        signInWithGoogle,
        signUp,
        resendConfirmation,
        signOut,
        sendPasswordReset,
        updatePassword,
        checkUsernameAvailable,
        refreshProfile,
        authCallbackError,
        clearAuthCallbackError,
        isPasswordRecovery,
        clearPasswordRecovery,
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
