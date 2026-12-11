export const PRODUCTION_APP_URL = 'https://diarine.vercel.app';

export const EMAIL_NOT_CONFIRMED_MESSAGE =
  'Your email is not confirmed yet. Check your inbox or request a new confirmation email below.';

export const DUPLICATE_SIGNUP_OBFUSCATED_MESSAGE =
  'An account with this email address already exists. Try signing in, or reset your password if you forgot it.';

export const OAUTH_CANCELLED_MESSAGE =
  'Google sign-in was cancelled before completion. You can try again or sign in with your email below.';

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function normalizeHttpOrigin(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    return parsed.origin;
  } catch {
    return undefined;
  }
}

export function getAppOrigin(): string {
  const envUrl =
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_SITE_URL as string | undefined) ||
        (import.meta.env.VITE_APP_URL as string | undefined)
      : undefined;

  if (typeof window !== 'undefined' && window.location?.origin) {
    try {
      const parsed = new URL(window.location.origin);
      const hostname = parsed.hostname.toLowerCase();

      // Always preserve localhost / loopback origins for local development
      if (LOCALHOST_HOSTNAMES.has(hostname) || hostname.endsWith('.localhost')) {
        return parsed.origin;
      }

      const configuredOrigin = envUrl ? normalizeHttpOrigin(envUrl) : undefined;
      if (configuredOrigin) {
        return configuredOrigin;
      }

      // Canonicalize Vercel production and ephemeral preview deployments
      if (hostname.endsWith('.vercel.app')) {
        return PRODUCTION_APP_URL;
      }

      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // Fall through to configured/production fallback
    }
  }

  return (envUrl ? normalizeHttpOrigin(envUrl) : undefined) || PRODUCTION_APP_URL;
}

export function getAuthRedirectUrl(): string {
  return `${getAppOrigin()}/dashboard`;
}

export function getAuthEmailRedirectUrl(): string {
  return getAuthRedirectUrl();
}

export function getPasswordResetRedirectUrl(): string {
  return `${getAppOrigin()}/reset-password`;
}

export function mapAuthErrorMessage(
  rawMessage: string,
  errorCode?: string,
): string {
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
    return EMAIL_NOT_CONFIRMED_MESSAGE;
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
    code === 'otp_expired' ||
    code === 'otp_disabled' ||
    lower.includes('token has expired') ||
    lower.includes('email link is invalid or has expired')
  ) {
    return 'That verification link is invalid or has expired. Enter your email to request a new confirmation email.';
  }
  if (
    code === 'access_denied' ||
    lower.includes('user denied') ||
    lower.includes('access denied') ||
    lower.includes('cancelled') ||
    lower.includes('canceled')
  ) {
    return OAUTH_CANCELLED_MESSAGE;
  }
  if (
    code === 'provider_disabled' ||
    lower.includes('provider is not enabled') ||
    lower.includes('unsupported provider')
  ) {
    return 'Google sign-in is not enabled yet in Supabase Authentication settings.';
  }
  if (
    code === 'identity_already_exists' ||
    code === 'manual_linking_disabled' ||
    lower.includes('identity is already linked')
  ) {
    return 'This Google account is already linked to another user.';
  }
  if (
    lower.includes('bad_oauth_state') ||
    lower.includes('oauth state') ||
    lower.includes('invalid flow state') ||
    lower.includes('code verifier')
  ) {
    return 'Your Google sign-in session expired or could not be verified. Please try signing in again.';
  }
  if (code === 'signup_disabled' || lower.includes('signups not allowed')) {
    return 'New email signups are currently disabled in Supabase Authentication settings.';
  }
  if (
    code === 'email_provider_disabled' ||
    lower.includes('email logins are disabled')
  ) {
    return 'Email authentication is currently disabled in Supabase Authentication settings.';
  }
  if (
    lower.includes('error sending confirmation email') ||
    lower.includes('error sending recovery email') ||
    lower.includes('error sending magic link') ||
    lower.includes('error sending email') ||
    lower.includes('failed to send') ||
    lower.includes('could not send email') ||
    lower.includes('smtp') ||
    lower.includes('mail server')
  ) {
    return 'The authentication email could not be sent by the mail server right now. Check Supabase Auth Logs / SMTP settings or try again later.';
  }
  if (lower.includes('oauth') || lower.includes('exchange external code')) {
    return 'Google sign-in could not be completed right now. Please try again.';
  }
  if (
    code === 'unexpected_failure' ||
    lower.includes('database error saving new user')
  ) {
    return 'Your account could not be created right now due to an authentication server error. Please try again shortly.';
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

export function isEmailNotConfirmedError(message?: string | null): boolean {
  if (!message) return false;
  return (
    message === EMAIL_NOT_CONFIRMED_MESSAGE ||
    message.toLowerCase().includes('not confirmed')
  );
}

export function isObfuscatedDuplicateSignup(
  user: { identities?: unknown[] | null } | null | undefined,
  session: unknown,
): boolean {
  return Boolean(
    user &&
      !session &&
      Array.isArray(user.identities) &&
      user.identities.length === 0,
  );
}

export function parseAuthCallbackError(
  search: string,
  hash: string,
): string | null {
  const sources = [
    new URLSearchParams(search.startsWith('?') ? search.slice(1) : search),
    new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash),
  ];

  for (const params of sources) {
    const errorCode = params.get('error_code')?.trim() || '';
    const errorDescription = params.get('error_description')?.trim() || '';
    const error = params.get('error')?.trim() || '';

    if (!errorCode && !error && !errorDescription) {
      continue;
    }

    if (errorCode || errorDescription) {
      const mapped = mapAuthErrorMessage(
        errorDescription || error,
        errorCode || error,
      );
      if (
        mapped !==
          'Authentication could not be completed right now. Please check your details and try again.' &&
        mapped !== OAUTH_CANCELLED_MESSAGE
      ) {
        return mapped;
      }
      if (
        error.toLowerCase() === 'access_denied' &&
        (errorDescription.toLowerCase().includes('link') ||
          errorDescription.toLowerCase().includes('expired') ||
          errorDescription.toLowerCase().includes('token'))
      ) {
        return 'Your email verification link could not be completed or has expired. Enter your email to request a new confirmation email.';
      }
    }

    if (
      error.toLowerCase() === 'access_denied' &&
      errorCode.toLowerCase() !== 'otp_expired'
    ) {
      return OAUTH_CANCELLED_MESSAGE;
    }

    return mapAuthErrorMessage(errorDescription || error, errorCode || error);
  }

  return null;
}

export function isPasswordRecoveryCallback(
  search: string,
  hash: string,
): boolean {
  const sources = [
    new URLSearchParams(search.startsWith('?') ? search.slice(1) : search),
    new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash),
  ];

  return sources.some(
    (params) => params.get('type')?.trim().toLowerCase() === 'recovery',
  );
}

export function stripAuthCallbackParams(search: string): URLSearchParams {
  const next = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  next.delete('error');
  next.delete('error_code');
  next.delete('error_description');
  return next;
}
