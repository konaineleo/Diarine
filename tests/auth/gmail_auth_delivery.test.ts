import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DUPLICATE_SIGNUP_OBFUSCATED_MESSAGE,
  EMAIL_NOT_CONFIRMED_MESSAGE,
  PRODUCTION_APP_URL,
  getAppOrigin,
  getAuthEmailRedirectUrl,
  getPasswordResetRedirectUrl,
  isObfuscatedDuplicateSignup,
  isPasswordRecoveryCallback,
  mapAuthErrorMessage,
  parseAuthCallbackError,
  stripAuthCallbackParams,
} from '../../src/lib/authHelpers.ts';

const {
  supabaseAuthMock,
  supabaseRpcMock,
  toastFn,
  navigateFn,
  locationState,
  searchParamsState,
} = vi.hoisted(() => ({
  supabaseAuthMock: {
    signUp: vi.fn(),
    signInWithPassword: vi.fn(),
    resend: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    signOut: vi.fn(),
    getSession: vi.fn(),
    onAuthStateChange: vi.fn(() => ({
      data: { subscription: { unsubscribe: vi.fn() } },
    })),
  },
  supabaseRpcMock: vi.fn(async () => ({ data: true, error: null })),
  toastFn: vi.fn(),
  navigateFn: vi.fn(),
  locationState: {
    pathname: '/auth',
    search: '',
    hash: '',
    state: null as { from?: string; authCallbackError?: string } | null,
  },
  searchParamsState: {
    params: new URLSearchParams(),
    setParams: vi.fn(),
  },
}));

vi.mock('react-router-dom', () => ({
  Link: ({
    to,
    children,
    ...rest
  }: {
    to: string;
    children?: React.ReactNode;
  }) => React.createElement('a', { href: to, ...rest }, children),
  NavLink: ({
    to,
    children,
    className,
    ...rest
  }: {
    to: string;
    children?:
      | React.ReactNode
      | ((props: { isActive: boolean }) => React.ReactNode);
    className?: string | ((props: { isActive: boolean }) => string);
  }) =>
    React.createElement(
      'a',
      {
        href: to,
        className:
          typeof className === 'function' ? className({ isActive: false }) : className,
        ...rest,
      },
      typeof children === 'function' ? children({ isActive: false }) : children,
    ),
  Navigate: ({
    to,
    state,
    replace,
  }: {
    to: string | { pathname: string; search?: string; hash?: string };
    state?: unknown;
    replace?: boolean;
  }) =>
    React.createElement('div', {
      'data-navigate-to': typeof to === 'string' ? to : JSON.stringify(to),
      'data-navigate-replace': String(Boolean(replace)),
      'data-navigate-state': JSON.stringify(state ?? null),
    }),
  useNavigate: () => navigateFn,
  useLocation: () => locationState,
  useSearchParams: () => [searchParamsState.params, searchParamsState.setParams],
}));

vi.mock('../../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: supabaseAuthMock,
    rpc: supabaseRpcMock,
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    }),
  },
}));

vi.mock('../../src/contexts/ToastContext', () => ({
  useToast: () => ({ toast: toastFn }),
}));

class FakeElement {
  nodeType = 1;
  tagName: string;
  children: FakeElement[] = [];
  attrs = new Map<string, string>();
  ownerDocument: unknown;
  parentNode: FakeElement | null = null;
  value = '';
  textContent = '';

  constructor(tagName: string, ownerDocument: unknown) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  get style() {
    return {} as Record<string, string>;
  }

  appendChild(child: FakeElement) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement) {
    this.children = this.children.filter((c) => c !== child);
    child.parentNode = null;
    return child;
  }

  insertBefore(newNode: FakeElement, refNode: FakeElement | null) {
    newNode.parentNode = this;
    const idx = refNode ? this.children.indexOf(refNode) : -1;
    if (idx === -1) this.children.push(newNode);
    else this.children.splice(idx, 0, newNode);
    return newNode;
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
  }

  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string) {
    return this.attrs.has(name);
  }

  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() {
    return true;
  }
}

function walkElements(
  root: FakeElement,
  predicate: (el: FakeElement) => boolean,
): FakeElement[] {
  const results: FakeElement[] = [];
  const visit = (node: FakeElement) => {
    if (node.nodeType === 1 && predicate(node)) {
      results.push(node);
    }
    for (const child of node.children ?? []) {
      visit(child);
    }
  };
  visit(root);
  return results;
}

function getReactProps(el: FakeElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  if (!key) return {};
  return (
    ((el as unknown as Record<string, unknown>)[key] as Record<string, unknown>) ?? {}
  );
}

function getText(el: FakeElement): string {
  let out = el.textContent ?? '';
  for (const child of el.children) {
    const anyChild = child as unknown as { nodeType?: number; nodeValue?: string };
    if (anyChild.nodeType === 3) {
      out += anyChild.nodeValue ?? '';
    } else {
      out += getText(child);
    }
  }
  return out;
}

function installMinimalDom(origin = 'https://diarine.example') {
  class FakeHTMLIFrameElement {}
  const fakeWindow: Record<string, unknown> = {
    HTMLIFrameElement: FakeHTMLIFrameElement,
    location: {
      origin,
      pathname: '/auth',
      search: '',
      hash: '',
    },
    localStorage: {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    },
    sessionStorage: {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    },
    setTimeout: (...args: Parameters<typeof setTimeout>) =>
      globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) =>
      globalThis.clearTimeout(...args),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeDocument: Record<string, unknown> = {
    nodeType: 9,
    defaultView: fakeWindow,
    createElement: (tag: string) => new FakeElement(tag, fakeDocument),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag, fakeDocument),
    createTextNode: (text: string) => ({ nodeType: 3, nodeValue: text, data: text }),
    createComment: (text: string) => ({ nodeType: 8, nodeValue: text, data: text }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const body = new FakeElement('body', fakeDocument);
  fakeDocument.body = body;
  fakeDocument.head = new FakeElement('head', fakeDocument);
  fakeDocument.documentElement = body;
  fakeWindow.document = fakeDocument;

  vi.stubGlobal('window', fakeWindow);
  vi.stubGlobal('document', fakeDocument);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
}

describe('Diarine Gmail auth email delivery & confirmation flow', () => {
  const rootsToUnmount: Root[] = [];

  beforeEach(() => {
    installMinimalDom();
    vi.clearAllMocks();
    locationState.pathname = '/auth';
    locationState.search = '';
    locationState.hash = '';
    locationState.state = null;
    searchParamsState.params = new URLSearchParams();
    supabaseAuthMock.getSession.mockResolvedValue({ data: { session: null }, error: null });
    supabaseAuthMock.onAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    });
    supabaseRpcMock.mockResolvedValue({ data: true, error: null });
  });

  afterEach(async () => {
    while (rootsToUnmount.length > 0) {
      const root = rootsToUnmount.pop();
      if (root) {
        await act(async () => {
          root.unmount();
        });
      }
    }
    vi.unstubAllGlobals();
  });

  it('maps SMTP delivery failures, rate limits, disabled signup, and expired confirmation links cleanly', () => {
    expect(mapAuthErrorMessage('Error sending confirmation email')).toContain(
      'mail server',
    );
    expect(mapAuthErrorMessage('smtp connection failed', 'unexpected_failure')).toContain(
      'mail server',
    );
    expect(
      mapAuthErrorMessage('Email rate limit exceeded', 'over_email_send_rate_limit'),
    ).toContain('email sending limit');
    expect(mapAuthErrorMessage('Email not confirmed', 'email_not_confirmed')).toBe(
      EMAIL_NOT_CONFIRMED_MESSAGE,
    );
    expect(
      mapAuthErrorMessage('Email link is invalid or has expired', 'otp_expired'),
    ).toContain('invalid or has expired');
    expect(mapAuthErrorMessage('Signups not allowed for this instance', 'signup_disabled')).toContain(
      'disabled',
    );
    expect(mapAuthErrorMessage('Database error saving new user', 'unexpected_failure')).toContain(
      'server error',
    );
  });

  it('parses Supabase verification errors from query/hash fragments and strips only error params', () => {
    const hashMsg = parseAuthCallbackError(
      '',
      '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
    );
    expect(hashMsg).toContain('invalid or has expired');

    const queryMsg = parseAuthCallbackError(
      '?mode=signin&error=access_denied&error_description=Link+already+used',
      '',
    );
    expect(queryMsg).toContain('could not be completed or has expired');

    expect(parseAuthCallbackError('?mode=signup', '#section')).toBeNull();

    const cleaned = stripAuthCallbackParams(
      '?mode=signup&error=access_denied&error_code=otp_expired&error_description=bad',
    );
    expect(cleaned.toString()).toBe('mode=signup');
  });

  it('detects obfuscated duplicate signup and does not report false email delivery success', async () => {
    expect(isObfuscatedDuplicateSignup({ identities: [] }, null)).toBe(true);
    expect(isObfuscatedDuplicateSignup({ identities: [{ id: 'abc' }] }, null)).toBe(
      false,
    );

    const { AuthProvider, useAuth } = await import('../../src/contexts/AuthContext.tsx');

    let latestAuth: ReturnType<typeof useAuth> | null = null;
    function Probe() {
      latestAuth = useAuth();
      return React.createElement('div', null, 'probe');
    }

    const container = document.createElement('div') as unknown as FakeElement;
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    await act(async () => {
      root.render(React.createElement(AuthProvider, null, React.createElement(Probe)));
    });

    // 1. Existing confirmed account: Supabase returns empty identities + null session
    supabaseAuthMock.signUp.mockResolvedValueOnce({
      data: { user: { id: 'u1', email: 'user@gmail.com', identities: [] }, session: null },
      error: null,
    });
    let dupResult: Awaited<ReturnType<NonNullable<typeof latestAuth>['signUp']>>;
    await act(async () => {
      dupResult = await latestAuth!.signUp({
        displayName: 'Test User',
        username: 'test_user',
        email: 'user@gmail.com',
        password: 'Password123!',
      });
    });
    expect(dupResult!).toEqual({
      error: DUPLICATE_SIGNUP_OBFUSCATED_MESSAGE,
      needsConfirmation: false,
    });
    expect(supabaseAuthMock.signUp).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'user@gmail.com',
        options: expect.objectContaining({
          emailRedirectTo: 'https://diarine.example/dashboard',
        }),
      }),
    );

    // 2. Genuine new unconfirmed user: non-empty identities + null session -> needsConfirmation: true
    supabaseAuthMock.signUp.mockResolvedValueOnce({
      data: {
        user: { id: 'u2', email: 'newuser@gmail.com', identities: [{ id: 'id-1' }] },
        session: null,
      },
      error: null,
    });
    let newResult: Awaited<ReturnType<NonNullable<typeof latestAuth>['signUp']>>;
    await act(async () => {
      newResult = await latestAuth!.signUp({
        displayName: 'New User',
        username: 'new_user',
        email: 'newuser@gmail.com',
        password: 'Password123!',
      });
    });
    expect(newResult!).toEqual({ error: null, needsConfirmation: true });

    // 3. SMTP failure during signup: surfaces mail server error
    supabaseAuthMock.signUp.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { message: 'Error sending confirmation email', code: 'unexpected_failure' },
    });
    let smtpFailResult: Awaited<ReturnType<NonNullable<typeof latestAuth>['signUp']>>;
    await act(async () => {
      smtpFailResult = await latestAuth!.signUp({
        displayName: 'New User',
        username: 'new_user',
        email: 'newuser@gmail.com',
        password: 'Password123!',
      });
    });
    expect(smtpFailResult!.needsConfirmation).toBe(false);
    expect(smtpFailResult!.error).toContain('mail server');

    // 4. resendConfirmation triggers supabase.auth.resend with redirect and maps errors
    supabaseAuthMock.resend.mockResolvedValueOnce({
      error: { message: 'Email rate limit exceeded', code: 'over_email_send_rate_limit' },
    });
    const resendErr = await latestAuth!.resendConfirmation('newuser@gmail.com');
    expect(supabaseAuthMock.resend).toHaveBeenCalledWith({
      type: 'signup',
      email: 'newuser@gmail.com',
      options: { emailRedirectTo: 'https://diarine.example/dashboard' },
    });
    expect(resendErr.error).toContain('email sending limit');

    supabaseAuthMock.resend.mockResolvedValueOnce({ error: null });
    const resendOk = await latestAuth!.resendConfirmation('newuser@gmail.com');
    expect(resendOk).toEqual({ error: null });
  });

  it('ProtectedRoute forwards expired Gmail verification link errors to /auth', async () => {
    const { AuthProvider } = await import('../../src/contexts/AuthContext.tsx');
    const { ProtectedRoute } = await import('../../src/components/ui/ProtectedRoute.tsx');

    locationState.pathname = '/dashboard';
    locationState.hash =
      '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';

    const container = document.createElement('div') as unknown as FakeElement;
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    await act(async () => {
      root.render(
        React.createElement(
          AuthProvider,
          null,
          React.createElement(ProtectedRoute, null, React.createElement('span', null, 'secret')),
        ),
      );
    });

    const navEl = walkElements(container, (el) =>
      el.hasAttribute('data-navigate-to'),
    )[0];
    expect(navEl).toBeTruthy();
    expect(navEl.getAttribute('data-navigate-to')).toBe('/auth');
    const navState = JSON.parse(navEl.getAttribute('data-navigate-state') || '{}') as {
      from?: string;
      authCallbackError?: string;
    };
    expect(navState.from).toBe('/dashboard');
    expect(navState.authCallbackError).toContain('invalid or has expired');
  });

  it('AuthPage shows resend confirmation button, prevents false success when resend fails, and renders callback errors', async () => {
    const { AuthProvider } = await import('../../src/contexts/AuthContext.tsx');
    const { AuthPage } = await import('../../src/pages/AuthPage.tsx');

    locationState.pathname = '/auth';
    locationState.state = {
      from: '/dashboard',
      authCallbackError:
        'That verification link is invalid or has expired. Enter your email to request a new confirmation email.',
    };

    const container = document.createElement('div') as unknown as FakeElement;
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    await act(async () => {
      root.render(
        React.createElement(
          AuthProvider,
          null,
          React.createElement(AuthPage, { defaultMode: 'signin' }),
        ),
      );
    });

    const alertEl = walkElements(
      container,
      (el) => el.getAttribute('role') === 'alert',
    )[0];
    expect(alertEl).toBeTruthy();
    expect(getText(alertEl)).toContain('invalid or has expired');

    const emailInput = walkElements(
      container,
      (el) => el.tagName === 'INPUT' && el.getAttribute('id') === 'auth-email',
    )[0];
    expect(emailInput).toBeTruthy();

    await act(async () => {
      (getReactProps(emailInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'reader@gmail.com' },
      });
    });

    // Trigger resend -> failure must clear infoMsg and show real error
    supabaseAuthMock.resend.mockResolvedValueOnce({
      error: { message: 'Error sending confirmation email' },
    });
    const resendBtn = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && getText(el).includes('Resend email'),
    )[0];
    expect(resendBtn).toBeTruthy();

    await act(async () => {
      await (getReactProps(resendBtn).onClick as () => void)();
    });

    const alertsAfterFail = walkElements(
      container,
      (el) => el.getAttribute('role') === 'alert',
    );
    const statusesAfterFail = walkElements(
      container,
      (el) => el.getAttribute('role') === 'status',
    );
    expect(alertsAfterFail.length).toBe(1);
    expect(getText(alertsAfterFail[0])).toContain('mail server');
    expect(statusesAfterFail.length).toBe(0);

    // Retry resend -> succeeds cleanly
    supabaseAuthMock.resend.mockResolvedValueOnce({ error: null });
    await act(async () => {
      await (getReactProps(resendBtn).onClick as () => void)();
    });

    const alertsAfterOk = walkElements(
      container,
      (el) => el.getAttribute('role') === 'alert',
    );
    const statusesAfterOk = walkElements(
      container,
      (el) => el.getAttribute('role') === 'status',
    );
    expect(alertsAfterOk.length).toBe(0);
    expect(statusesAfterOk.length).toBe(1);
    expect(getText(statusesAfterOk[0])).toContain('Verification email resent!');
  });

  it('resolves password-reset and email-confirmation redirect URLs for production, Vercel previews, and localhost dev', async () => {
    // 1. Localhost development preserves exact dev origin & port
    installMinimalDom('http://localhost:5173');
    expect(getAppOrigin()).toBe('http://localhost:5173');
    expect(getPasswordResetRedirectUrl()).toBe(
      'http://localhost:5173/reset-password',
    );
    expect(getAuthEmailRedirectUrl()).toBe('http://localhost:5173/dashboard');

    installMinimalDom('http://127.0.0.1:4173');
    expect(getPasswordResetRedirectUrl()).toBe(
      'http://127.0.0.1:4173/reset-password',
    );

    // 2. Production Vercel URL stays https://diarine.vercel.app
    installMinimalDom(PRODUCTION_APP_URL);
    expect(getAppOrigin()).toBe(PRODUCTION_APP_URL);
    expect(getPasswordResetRedirectUrl()).toBe(
      `${PRODUCTION_APP_URL}/reset-password`,
    );

    // 3. Ephemeral Vercel preview domains canonicalize to https://diarine.vercel.app
    installMinimalDom('https://diarine-git-preview-demo.vercel.app');
    expect(getAppOrigin()).toBe(PRODUCTION_APP_URL);
    expect(getPasswordResetRedirectUrl()).toBe(
      `${PRODUCTION_APP_URL}/reset-password`,
    );
    expect(getAuthEmailRedirectUrl()).toBe(`${PRODUCTION_APP_URL}/dashboard`);

    // 4. AuthContext.sendPasswordReset uses production URL in Vercel and localhost in local dev
    const { AuthProvider, useAuth } = await import('../../src/contexts/AuthContext.tsx');
    let latestAuth: ReturnType<typeof useAuth> | null = null;
    function Probe() {
      latestAuth = useAuth();
      return React.createElement('div', null, 'probe');
    }

    const container = document.createElement('div') as unknown as FakeElement;
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    await act(async () => {
      root.render(React.createElement(AuthProvider, null, React.createElement(Probe)));
    });

    supabaseAuthMock.resetPasswordForEmail.mockResolvedValue({ error: null });

    installMinimalDom('https://diarine.vercel.app');
    await act(async () => {
      await latestAuth!.sendPasswordReset('reader@gmail.com');
    });
    expect(supabaseAuthMock.resetPasswordForEmail).toHaveBeenLastCalledWith(
      'reader@gmail.com',
      { redirectTo: 'https://diarine.vercel.app/reset-password' },
    );

    installMinimalDom('http://localhost:5173');
    await act(async () => {
      await latestAuth!.sendPasswordReset('reader@gmail.com');
    });
    expect(supabaseAuthMock.resetPasswordForEmail).toHaveBeenLastCalledWith(
      'reader@gmail.com',
      { redirectTo: 'http://localhost:5173/reset-password' },
    );

    // 5. Missing window falls back safely to production URL
    vi.unstubAllGlobals();
    expect(getPasswordResetRedirectUrl()).toBe(
      `${PRODUCTION_APP_URL}/reset-password`,
    );
    installMinimalDom();
  });

  it('routes PASSWORD_RECOVERY and type=recovery callbacks to /reset-password and renders expired reset errors cleanly', async () => {
    expect(
      isPasswordRecoveryCallback('', '#access_token=tok&type=recovery'),
    ).toBe(true);
    expect(isPasswordRecoveryCallback('?type=recovery', '')).toBe(true);
    expect(isPasswordRecoveryCallback('?mode=signin', '#type=signup')).toBe(false);

    let authChangeHandler:
      | ((event: string, session: unknown) => void)
      | null = null;
    supabaseAuthMock.onAuthStateChange.mockImplementation((cb) => {
      authChangeHandler = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    supabaseAuthMock.getSession.mockResolvedValue({
      data: {
        session: {
          access_token: 'rec-tok',
          user: { id: 'u-rec', email: 'reader@gmail.com' },
        },
      },
      error: null,
    });

    const { AuthProvider } = await import('../../src/contexts/AuthContext.tsx');
    const { ProtectedRoute } = await import('../../src/components/ui/ProtectedRoute.tsx');
    const { ResetPasswordPage } = await import('../../src/pages/ResetPasswordPage.tsx');

    // A. Even when authenticated, PASSWORD_RECOVERY must route to /reset-password rather than dashboard
    locationState.pathname = '/dashboard';
    locationState.hash = '#access_token=rec-tok&type=recovery';

    const container = document.createElement('div') as unknown as FakeElement;
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    await act(async () => {
      root.render(
        React.createElement(
          AuthProvider,
          null,
          React.createElement(
            ProtectedRoute,
            null,
            React.createElement('span', null, 'protected-child'),
          ),
        ),
      );
    });

    await act(async () => {
      authChangeHandler?.('PASSWORD_RECOVERY', {
        access_token: 'rec-tok',
        user: { id: 'u-rec', email: 'reader@gmail.com' },
      });
    });

    const navToReset = walkElements(container, (el) =>
      el.hasAttribute('data-navigate-to'),
    )[0];
    expect(navToReset).toBeTruthy();
    expect(
      JSON.parse(navToReset.getAttribute('data-navigate-to') || '{}'),
    ).toEqual({
      pathname: '/reset-password',
      search: '',
      hash: '#access_token=rec-tok&type=recovery',
    });

    // B. Expired reset link on /reset-password displays explicit error + Request new reset link
    supabaseAuthMock.getSession.mockResolvedValue({
      data: { session: null },
      error: null,
    });
    locationState.pathname = '/reset-password';
    locationState.search = '';
    locationState.hash =
      '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';

    const resetContainer = document.createElement('div') as unknown as FakeElement;
    const resetRoot = createRoot(resetContainer as unknown as Element);
    rootsToUnmount.push(resetRoot);

    await act(async () => {
      resetRoot.render(
        React.createElement(
          AuthProvider,
          null,
          React.createElement(ResetPasswordPage),
        ),
      );
    });

    const resetAlert = walkElements(
      resetContainer,
      (el) => el.getAttribute('role') === 'alert',
    )[0];
    expect(resetAlert).toBeTruthy();
    expect(getText(resetAlert)).toContain('invalid or has expired');

    const forgotLink = walkElements(
      resetContainer,
      (el) => el.tagName === 'A' && el.getAttribute('href') === '/auth?mode=forgot',
    )[0];
    expect(forgotLink).toBeTruthy();
    expect(navigateFn).toHaveBeenCalledWith(
      { pathname: '/reset-password', search: '' },
      { replace: true },
    );

    // C. Active recovery session updates password, clears recovery state, and redirects to /dashboard
    vi.useFakeTimers();
    try {
      navigateFn.mockReset();
      supabaseAuthMock.getSession.mockResolvedValue({
        data: {
          session: {
            access_token: 'rec-tok-2',
            user: { id: 'u-rec', email: 'reader@gmail.com' },
          },
        },
        error: null,
      });
      supabaseAuthMock.updateUser.mockResolvedValueOnce({ error: null });
      locationState.pathname = '/reset-password';
      locationState.search = '';
      locationState.hash = '';

      let recStateSnapshot = false;
      function RecoveryObserver() {
        return React.createElement(ResetPasswordPage);
      }

      const activeResetContainer = document.createElement('div') as unknown as FakeElement;
      const activeResetRoot = createRoot(activeResetContainer as unknown as Element);
      rootsToUnmount.push(activeResetRoot);

      const { useAuth } = await import('../../src/contexts/AuthContext.tsx');
      function SpyAndReset() {
        recStateSnapshot = useAuth().isPasswordRecovery;
        return React.createElement(RecoveryObserver);
      }

      await act(async () => {
        activeResetRoot.render(
          React.createElement(AuthProvider, null, React.createElement(SpyAndReset)),
        );
      });
      await act(async () => {
        authChangeHandler?.('PASSWORD_RECOVERY', {
          access_token: 'rec-tok-2',
          user: { id: 'u-rec', email: 'reader@gmail.com' },
        });
      });
      expect(recStateSnapshot).toBe(true);

      const newPassInput = walkElements(
        activeResetContainer,
        (el) => el.tagName === 'INPUT' && el.getAttribute('id') === 'new-password',
      )[0];
      const confirmPassInput = walkElements(
        activeResetContainer,
        (el) => el.tagName === 'INPUT' && el.getAttribute('id') === 'confirm-password',
      )[0];
      const resetForm = walkElements(
        activeResetContainer,
        (el) => el.tagName === 'FORM',
      )[0];

      await act(async () => {
        (getReactProps(newPassInput).onChange as (e: { target: { value: string } }) => void)({
          target: { value: 'NewStrongPass123!' },
        });
        (getReactProps(confirmPassInput).onChange as (e: { target: { value: string } }) => void)({
          target: { value: 'NewStrongPass123!' },
        });
      });

      await act(async () => {
        await (getReactProps(resetForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
          preventDefault: () => {},
        });
      });

      expect(supabaseAuthMock.updateUser).toHaveBeenCalledWith({
        password: 'NewStrongPass123!',
      });
      expect(recStateSnapshot).toBe(false);
      expect(getText(activeResetContainer)).toContain(
        'Password updated. Redirecting to your dashboard',
      );

      await act(async () => {
        vi.advanceTimersByTime(1400);
      });
      expect(navigateFn).toHaveBeenCalledWith('/dashboard', { replace: true });
    } finally {
      vi.useRealTimers();
    }
  });
});
