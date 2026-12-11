import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OAUTH_CANCELLED_MESSAGE,
  PRODUCTION_APP_URL,
  getAppOrigin,
  getAuthRedirectUrl,
  getPasswordResetRedirectUrl,
  mapAuthErrorMessage,
  parseAuthCallbackError,
  stripAuthCallbackParams,
} from '../../src/lib/authHelpers.ts';

const {
  supabaseAuthMock,
  supabaseProfileMock,
  supabaseRpcMock,
  toastFn,
  navigateFn,
  locationState,
  searchParamsState,
} = vi.hoisted(() => ({
  supabaseAuthMock: {
    signInWithPassword: vi.fn(),
    signInWithOAuth: vi.fn(),
    signUp: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    signOut: vi.fn(),
    getSession: vi.fn(),
    onAuthStateChange: vi.fn(() => ({
      data: { subscription: { unsubscribe: vi.fn() } },
    })),
  },
  supabaseProfileMock: vi.fn(async () => ({
    data: {
      id: 'google-user-1',
      username: 'reader_google',
      display_name: 'Reader Google',
      bio: '',
      avatar_url: null,
      preferred_language: 'en-US',
      is_public: false,
      created_at: '2026-12-11T00:00:00Z',
      updated_at: '2026-12-11T00:00:00Z',
    },
    error: null,
  })),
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
    to: string;
    state?: unknown;
    replace?: boolean;
  }) =>
    React.createElement('div', {
      'data-navigate-to': to,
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
          maybeSingle: supabaseProfileMock,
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

function installMinimalDom(
  origin = PRODUCTION_APP_URL,
  urlParts: { search?: string; hash?: string } = {},
) {
  class FakeHTMLIFrameElement {}
  const listeners = new Map<string, Set<() => void>>();

  const fakeWindow: Record<string, unknown> = {
    HTMLIFrameElement: FakeHTMLIFrameElement,
    location: {
      origin,
      pathname: '/auth',
      search: urlParts.search ?? '',
      hash: urlParts.hash ?? '',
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
    addEventListener: (event: string, cb: () => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(cb);
    },
    removeEventListener: (event: string, cb: () => void) => {
      listeners.get(event)?.delete(cb);
    },
    triggerWindowEvent: (event: string) => {
      for (const cb of listeners.get(event) ?? []) {
        cb();
      }
    },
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

  return fakeWindow as { triggerWindowEvent: (event: string) => void };
}

describe('Diarine v1.1 Google OAuth Sign-In', () => {
  const rootsToUnmount: Root[] = [];

  beforeEach(() => {
    installMinimalDom();
    vi.clearAllMocks();
    locationState.pathname = '/auth';
    locationState.search = '';
    locationState.hash = '';
    locationState.state = null;
    searchParamsState.params = new URLSearchParams();
    supabaseAuthMock.getSession.mockResolvedValue({
      data: { session: null },
      error: null,
    });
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

  it('resolves OAuth redirect URLs for production, Vercel previews, and localhost dev', () => {
    installMinimalDom('http://localhost:5173');
    expect(getAppOrigin()).toBe('http://localhost:5173');
    expect(getAuthRedirectUrl()).toBe('http://localhost:5173/dashboard');
    expect(getPasswordResetRedirectUrl()).toBe(
      'http://localhost:5173/reset-password',
    );

    installMinimalDom('http://127.0.0.1:4173');
    expect(getAuthRedirectUrl()).toBe('http://127.0.0.1:4173/dashboard');

    installMinimalDom(PRODUCTION_APP_URL);
    expect(getAuthRedirectUrl()).toBe(`${PRODUCTION_APP_URL}/dashboard`);

    installMinimalDom('https://diarine-git-v11-test.vercel.app');
    expect(getAppOrigin()).toBe(PRODUCTION_APP_URL);
    expect(getAuthRedirectUrl()).toBe(`${PRODUCTION_APP_URL}/dashboard`);
  });

  it('maps cancelled login, disabled provider, bad OAuth state, and strips callback error params', () => {
    expect(mapAuthErrorMessage('User denied access', 'access_denied')).toBe(
      OAUTH_CANCELLED_MESSAGE,
    );
    expect(
      mapAuthErrorMessage('Unsupported provider: provider is not enabled'),
    ).toContain('Google sign-in is not enabled');
    expect(
      mapAuthErrorMessage('Unable to exchange external code', 'unexpected_failure'),
    ).toContain('Google sign-in could not be completed');
    expect(
      mapAuthErrorMessage('invalid flow state', 'bad_oauth_state'),
    ).toContain('session expired');

    const cancelledFromQuery = parseAuthCallbackError(
      '?error=access_denied&error_description=The+user+did+not+authorize+your+app',
      '',
    );
    expect(cancelledFromQuery).toBe(OAUTH_CANCELLED_MESSAGE);

    const providerErrFromHash = parseAuthCallbackError(
      '',
      '#error=server_error&error_description=Unable+to+exchange+external+code',
    );
    expect(providerErrFromHash).toContain('Google sign-in could not be completed');

    expect(parseAuthCallbackError('?mode=signup', '')).toBeNull();
    expect(
      stripAuthCallbackParams(
        '?mode=signin&error=access_denied&error_description=cancelled',
      ).toString(),
    ).toBe('mode=signin');
  });

  it('calls supabase.auth.signInWithOAuth for Google, restores session & profile, and preserves email/password signIn', async () => {
    const { AuthProvider, useAuth } = await import('../../src/contexts/AuthContext.tsx');

    let authChangeCb: ((event: string, session: unknown) => void) | null = null;
    supabaseAuthMock.onAuthStateChange.mockImplementation((cb) => {
      authChangeCb = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });

    const restoredSession = {
      access_token: 'google-jwt',
      user: { id: 'google-user-1', email: 'reader@gmail.com' },
    };
    supabaseAuthMock.getSession.mockResolvedValueOnce({
      data: { session: restoredSession },
      error: null,
    });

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

    // Session restoration loads user and profile cleanly
    expect(latestAuth!.user?.id).toBe('google-user-1');
    expect(latestAuth!.profile?.username).toBe('reader_google');
    expect(supabaseProfileMock).toHaveBeenCalledTimes(1);

    // Clear session via SIGNED_OUT, then re-establish via SIGNED_IN callback
    await act(async () => {
      authChangeCb?.('SIGNED_OUT', null);
    });
    expect(latestAuth!.user).toBeNull();
    expect(latestAuth!.profile).toBeNull();

    // Initiate Google OAuth in production origin
    installMinimalDom(PRODUCTION_APP_URL);
    supabaseAuthMock.signInWithOAuth.mockResolvedValueOnce({
      data: { provider: 'google', url: 'https://accounts.google.com/o/oauth2/v2/auth' },
      error: null,
    });
    let oauthRes: { error: string | null } = { error: 'unset' };
    await act(async () => {
      oauthRes = await latestAuth!.signInWithGoogle();
    });
    expect(oauthRes).toEqual({ error: null });
    expect(supabaseAuthMock.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: {
        redirectTo: `${PRODUCTION_APP_URL}/dashboard`,
        queryParams: {
          prompt: 'select_account',
        },
      },
    });

    // OAuth provider error is surfaced cleanly
    supabaseAuthMock.signInWithOAuth.mockResolvedValueOnce({
      data: { provider: 'google', url: null },
      error: { message: 'Unsupported provider: provider is not enabled' },
    });
    await act(async () => {
      oauthRes = await latestAuth!.signInWithGoogle();
    });
    expect(oauthRes.error).toContain('Google sign-in is not enabled');

    // Existing email/password sign-in remains completely intact
    supabaseAuthMock.signInWithPassword.mockResolvedValueOnce({ error: null });
    let emailRes: { error: string | null } = { error: 'unset' };
    await act(async () => {
      emailRes = await latestAuth!.signIn('reader@gmail.com', 'Password123!');
    });
    expect(emailRes).toEqual({ error: null });
    expect(supabaseAuthMock.signInWithPassword).toHaveBeenCalledWith({
      email: 'reader@gmail.com',
      password: 'Password123!',
    });
  });

  it('captures PKCE/OAuth callback getSession restoration errors without hanging loading state', async () => {
    installMinimalDom(PRODUCTION_APP_URL, {
      search: '?code=bad-oauth-code',
    });
    supabaseAuthMock.getSession.mockResolvedValueOnce({
      data: { session: null },
      error: { message: 'Unable to exchange external code', code: 'unexpected_failure' },
    });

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

    expect(latestAuth!.loading).toBe(false);
    expect(latestAuth!.user).toBeNull();
    expect(latestAuth!.authCallbackError).toContain('Google sign-in could not be completed');
  });

  it('ProtectedRoute forwards cancelled Google OAuth callback errors to /auth', async () => {
    const { AuthProvider } = await import('../../src/contexts/AuthContext.tsx');
    const { ProtectedRoute } = await import('../../src/components/ui/ProtectedRoute.tsx');

    locationState.pathname = '/dashboard';
    locationState.search = '?error=access_denied&error_description=User+denied+access';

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
            React.createElement('span', null, 'diary-content'),
          ),
        ),
      );
    });

    const navEl = walkElements(container, (el) => el.hasAttribute('data-navigate-to'))[0];
    expect(navEl).toBeTruthy();
    expect(navEl.getAttribute('data-navigate-to')).toBe('/auth');
    const state = JSON.parse(navEl.getAttribute('data-navigate-state') || '{}') as {
      from?: string;
      authCallbackError?: string;
    };
    expect(state.from).toBe('/dashboard');
    expect(state.authCallbackError).toBe(OAUTH_CANCELLED_MESSAGE);
  });

  it('AuthPage renders Google button in signin/signup, hides it in forgot mode, handles errors & bfcache reset, and keeps email auth working', async () => {
    const fakeWin = installMinimalDom(PRODUCTION_APP_URL);
    const { AuthProvider } = await import('../../src/contexts/AuthContext.tsx');
    const { AuthPage } = await import('../../src/pages/AuthPage.tsx');

    locationState.pathname = '/auth';
    locationState.state = {
      from: '/dashboard',
      authCallbackError: OAUTH_CANCELLED_MESSAGE,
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

    // Cancelled OAuth message rendered clearly on mount
    const alertEl = walkElements(
      container,
      (el) => el.getAttribute('role') === 'alert',
    )[0];
    expect(alertEl).toBeTruthy();
    expect(getText(alertEl)).toContain('Google sign-in was cancelled');

    // Google button present alongside email sign-in button
    const googleBtn = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && getText(el).includes('Continue with Google'),
    )[0];
    expect(googleBtn).toBeTruthy();

    // Clicking Google OAuth calls signInWithOAuth once and blocks double-click until bfcache pageshow or error
    let resolveOAuth!: (value: { data: { url: string | null }; error: null }) => void;
    supabaseAuthMock.signInWithOAuth.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOAuth = resolve;
        }),
    );

    await act(async () => {
      void (getReactProps(googleBtn).onClick as () => Promise<void>)();
      void (getReactProps(googleBtn).onClick as () => Promise<void>)();
    });
    expect(supabaseAuthMock.signInWithOAuth).toHaveBeenCalledTimes(1);
    expect(getText(googleBtn)).toContain('Connecting to Google');

    // Simulate resolving without immediate page unload, then browser Back restoring bfcache via pageshow
    await act(async () => {
      resolveOAuth({
        data: { url: 'https://accounts.google.com/o/oauth2/v2/auth' },
        error: null,
      });
    });
    await act(async () => {
      fakeWin.triggerWindowEvent('pageshow');
    });
    expect(getText(googleBtn)).toContain('Continue with Google');

    // Switching to signup keeps Google button; switching to forgot hides it
    const switchSignupBtn = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && getText(el).includes('Create your little world'),
    )[0];
    await act(async () => {
      (getReactProps(switchSignupBtn).onClick as () => void)();
    });
    const googleBtnInSignup = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && getText(el).includes('Continue with Google'),
    );
    expect(googleBtnInSignup.length).toBe(1);

    const returnSigninBtn = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && getText(el).includes('Open my diary'),
    )[0];
    await act(async () => {
      (getReactProps(returnSigninBtn).onClick as () => void)();
    });

    const forgotBtn = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && getText(el).includes('Forgot password?'),
    )[0];
    await act(async () => {
      (getReactProps(forgotBtn).onClick as () => void)();
    });
    const googleBtnInForgot = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && getText(el).includes('Continue with Google'),
    );
    expect(googleBtnInForgot.length).toBe(0);
  });
});
