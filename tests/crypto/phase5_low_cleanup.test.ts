import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDmkSessionKeys,
  generateDiaryMasterKey,
  utf8ToBytes,
} from '../../src/crypto/index.ts';
import { deleteDiaryEntry } from '../../src/lib/diaryService.ts';
import { executeAuthSignOut, signOutWithImmediateLock } from '../../src/lib/lockUiCleanup.ts';
import type { DiaryEntry } from '../../src/types/database.ts';
import type { DiaryLockStatus } from '../../src/contexts/useDiaryLock.ts';

const {
  authMockState,
  supabaseAuthMock,
  lockMockState,
  toastFn,
  navigateFn,
} = vi.hoisted(() => ({
  authMockState: {
    user: { id: 'user-low-1', email: 'u@example.com' } as { id: string; email?: string } | null,
    profile: { username: 'tester', avatar_url: null } as { username: string; avatar_url: string | null } | null,
    configured: true,
    isDevPreview: false,
    signOutImpl: vi.fn<() => Promise<{ error: string | null }>>(),
    exitDevPreview: vi.fn(),
  },
  supabaseAuthMock: {
    signOut: vi.fn<() => Promise<{ error: { message?: string } | null }>>(),
    getSession: vi.fn<() => Promise<{ data: { session: unknown } }>>(),
    onAuthStateChange: vi.fn(() => ({
      data: { subscription: { unsubscribe: vi.fn() } },
    })),
  },
  lockMockState: {
    status: 'locked' as DiaryLockStatus,
    error: null as string | null,
    pendingRecoveryKey: null as string | null,
    lockDiary: vi.fn(),
    unlockWithPassword: vi.fn(async () => {}),
    unlockWithRecoveryKey: vi.fn(async () => {}),
    changePassword: vi.fn(async () => {}),
    clearError: vi.fn(),
    refreshKeyStatus: vi.fn(async () => {}),
    confirmRecoveryKeySaved: vi.fn(),
  },
  toastFn: vi.fn(),
  navigateFn: vi.fn(),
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
        className: typeof className === 'function' ? className({ isActive: false }) : className,
        ...rest,
      },
      typeof children === 'function' ? children({ isActive: false }) : children,
    ),
  useNavigate: () => navigateFn,
}));

vi.mock('../../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: supabaseAuthMock,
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

vi.mock('../../src/contexts/useDiaryLock', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/contexts/useDiaryLock')>();
  return {
    ...actual,
    useDiaryLock: () => ({
      status: lockMockState.status,
      sessionKeys: null,
      dmkEpoch: 1,
      error: lockMockState.error,
      pendingRecoveryKey: lockMockState.pendingRecoveryKey,
      setupKeys: vi.fn(async () => ''),
      unlockWithPassword: lockMockState.unlockWithPassword,
      unlockWithRecoveryKey: lockMockState.unlockWithRecoveryKey,
      changePassword: lockMockState.changePassword,
      lockDiary: lockMockState.lockDiary,
      confirmRecoveryKeySaved: lockMockState.confirmRecoveryKeySaved,
      clearError: lockMockState.clearError,
      refreshKeyStatus: lockMockState.refreshKeyStatus,
    }),
  };
});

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

function walkElements(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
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
  return ((el as unknown as Record<string, unknown>)[key] as Record<string, unknown>) ?? {};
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

function installMinimalDom() {
  class FakeHTMLIFrameElement {}
  const fakeWindow: Record<string, unknown> = {
    HTMLIFrameElement: FakeHTMLIFrameElement,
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
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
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

  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).document = fakeDocument;

  return { fakeWindow, fakeDocument };
}

function makeSampleEntry(userId = 'user-low-1', id = 'entry-low-1'): DiaryEntry {
  return {
    id,
    user_id: userId,
    encryption_version: 1,
    dmk_epoch: 1,
    migration_state: 'encrypted',
    migration_tx_id: null,
    ciphertext: 'cipher',
    iv: 'iv',
    title: null,
    content: null,
    spoken_language: 'en-US',
    input_mode: 'text',
    mood_id: null,
    mood: null,
    tags: [],
    is_favorite: false,
    is_pinned: false,
    photo_paths: [`${userId}/enc/${id}/photo-1.bin`],
    audio_path: `${userId}/enc/${id}/audio-1.bin`,
    audio_duration_seconds: 12,
    pending_legacy_media: [`${userId}/legacy-old.jpg`],
    entry_date: '2026-12-06',
    created_at: '2026-12-06T00:00:00Z',
    updated_at: '2026-12-06T00:00:00Z',
  };
}

function createDeleteMockClient(opts?: {
  dbRowsPresentInitially?: boolean;
  deleteError?: Error | null;
  leaveRowAfterDelete?: boolean;
  lookupError?: Error | null;
  verifyError?: Error | null;
  failNextRemoveError?: Error | null;
  extraServerPendingMedia?: string[];
}) {
  const userId = 'user-low-1';
  const entryId = 'entry-low-1';
  const events: string[] = [];
  const storageObjects = new Set<string>([
    `${userId}/enc/${entryId}/photo-1.bin`,
    `${userId}/enc/${entryId}/audio-1.bin`,
    `${userId}/legacy-old.jpg`,
    ...(opts?.extraServerPendingMedia ?? []),
  ]);

  let dbRowExists = opts?.dbRowsPresentInitially ?? true;
  let nextRemoveErr = opts?.failNextRemoveError ?? null;
  let removeCalls = 0;

  const makeEntryFilterBuilder = () => {
    let mode: 'select' | 'delete' = 'select';
    let selectCols = '';

    const exec = async () => {
      if (mode === 'delete') {
        events.push('db:delete');
        if (opts?.deleteError) {
          return { data: null, error: opts.deleteError };
        }
        if (!opts?.leaveRowAfterDelete) {
          dbRowExists = false;
        }
        return { data: null, error: null };
      }

      events.push(`db:select:${selectCols}`);
      if (selectCols.includes('photo_paths') && opts?.lookupError) {
        return { data: null, error: opts.lookupError };
      }
      if (selectCols === 'id' && opts?.verifyError) {
        return { data: null, error: opts.verifyError };
      }

      if (!dbRowExists) {
        return { data: null, error: null };
      }
      return {
        data: {
          id: entryId,
          photo_paths: [`${userId}/enc/${entryId}/photo-1.bin`],
          audio_path: `${userId}/enc/${entryId}/audio-1.bin`,
          pending_legacy_media: [
            `${userId}/legacy-old.jpg`,
            ...(opts?.extraServerPendingMedia ?? []),
          ],
        },
        error: null,
      };
    };

    const builder = {
      select(cols = '') {
        mode = 'select';
        selectCols = cols;
        return builder;
      },
      delete() {
        mode = 'delete';
        return builder;
      },
      eq() {
        return builder;
      },
      maybeSingle() {
        return exec();
      },
      then<T1 = unknown, T2 = never>(
        onf?: ((v: unknown) => T1 | PromiseLike<T1>) | null,
        onr?: ((r: unknown) => T2 | PromiseLike<T2>) | null,
      ) {
        return exec().then(onf, onr);
      },
    };
    return builder;
  };

  const client = {
    from(table: string) {
      if (table === 'user_encryption_keys') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { user_id: userId, history_seq: 1, dmk_epoch: 1 },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'user_encryption_key_history') {
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({
                data: [{ user_id: userId, history_seq: 1, dmk_epoch: 1 }],
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'diary_entries') {
        return makeEntryFilterBuilder();
      }
      throw new Error(`Unexpected table: ${table}`);
    },
    storage: {
      from(bucket: string) {
        if (bucket !== 'diary-media') {
          throw new Error(`Unexpected bucket: ${bucket}`);
        }
        return {
          async remove(paths: string[]) {
            removeCalls += 1;
            events.push(`storage:remove:${paths.length}`);
            if (nextRemoveErr) {
              const err = nextRemoveErr;
              nextRemoveErr = null;
              return { data: null, error: err };
            }
            for (const p of paths) {
              storageObjects.delete(p);
            }
            return { data: paths, error: null };
          },
        };
      },
    },
  };

  return {
    client: client as unknown as Parameters<typeof deleteDiaryEntry>[3],
    events,
    storageObjects,
    getRemoveCalls: () => removeCalls,
    isDbRowPresent: () => dbRowExists,
  };
}

describe('Phase 5 LOW-1/LOW-2/LOW-3 Security Cleanup', () => {
  const rootsToUnmount: Root[] = [];

  beforeEach(() => {
    installMinimalDom();
    toastFn.mockReset();
    navigateFn.mockReset();
    authMockState.user = { id: 'user-low-1', email: 'u@example.com' };
    authMockState.profile = { username: 'tester', avatar_url: null };
    authMockState.configured = true;
    authMockState.isDevPreview = false;
    authMockState.signOutImpl.mockReset();
    authMockState.signOutImpl.mockResolvedValue({ error: null });
    authMockState.exitDevPreview.mockReset();
    supabaseAuthMock.signOut.mockReset();
    supabaseAuthMock.getSession.mockReset();
    lockMockState.status = 'locked';
    lockMockState.error = null;
    lockMockState.pendingRecoveryKey = null;
    lockMockState.lockDiary.mockReset();
    lockMockState.unlockWithPassword.mockReset();
    lockMockState.unlockWithRecoveryKey.mockReset();
    lockMockState.changePassword.mockReset();
    lockMockState.clearError.mockReset();
  });

  afterEach(async () => {
    while (rootsToUnmount.length > 0) {
      const r = rootsToUnmount.pop()!;
      await act(async () => {
        r.unmount();
      });
    }
    vi.restoreAllMocks();
  });

  it('LOW-1: deletes DB record before removing storage media and rejects unsafe/ambiguous DB outcomes without deleting storage', async () => {
    const dmk = generateDiaryMasterKey();
    const sessionKeys = await createDmkSessionKeys(dmk, 'user-low-1', 1);
    const entry = makeSampleEntry();

    // 1. Safe ordering on success: DB delete + confirmation happen strictly BEFORE storage.remove
    const mockOk = createDeleteMockClient({
      extraServerPendingMedia: ['user-low-1/server-only-pending.jpg'],
    });
    await deleteDiaryEntry(entry, 'user-low-1', { e2eeEnabled: true, sessionKeys }, mockOk.client);

    expect(mockOk.isDbRowPresent()).toBe(false);
    expect(mockOk.storageObjects.size).toBe(0);
    const dbDeleteIdx = mockOk.events.indexOf('db:delete');
    const dbVerifyIdx = mockOk.events.indexOf('db:select:id');
    const storageIdx = mockOk.events.findIndex((e) => e.startsWith('storage:remove:'));
    expect(dbDeleteIdx).toBeGreaterThan(-1);
    expect(dbVerifyIdx).toBeGreaterThan(dbDeleteIdx);
    expect(storageIdx).toBeGreaterThan(dbVerifyIdx);

    // 2. DB delete failure must NOT touch storage
    const mockDbFail = createDeleteMockClient({
      deleteError: new Error('DB delete failed'),
    });
    await expect(
      deleteDiaryEntry(entry, 'user-low-1', { e2eeEnabled: true, sessionKeys }, mockDbFail.client),
    ).rejects.toThrow('DB delete failed');
    expect(mockDbFail.getRemoveCalls()).toBe(0);
    expect(mockDbFail.storageObjects.size).toBe(3);

    // 3. Ambiguous DB delete (row still exists after delete returns null error) must NOT touch storage
    const mockAmbiguous = createDeleteMockClient({
      leaveRowAfterDelete: true,
    });
    await expect(
      deleteDiaryEntry(
        entry,
        'user-low-1',
        { e2eeEnabled: true, sessionKeys },
        mockAmbiguous.client,
      ),
    ).rejects.toThrow(/still exists in database/i);
    expect(mockAmbiguous.getRemoveCalls()).toBe(0);
    expect(mockAmbiguous.storageObjects.size).toBe(3);

    // 4. Storage failure after DB commit surfaces explicit error AND preserves clean retryability
    const mockRetry = createDeleteMockClient({
      failNextRemoveError: new Error('Storage 503 unavailable'),
    });
    await expect(
      deleteDiaryEntry(entry, 'user-low-1', { e2eeEnabled: true, sessionKeys }, mockRetry.client),
    ).rejects.toThrow(/failed to delete attached media \(Storage 503 unavailable\)/);
    expect(mockRetry.isDbRowPresent()).toBe(false);
    expect(mockRetry.storageObjects.size).toBe(3);

    // Retrying deleteDiaryEntry removes the remaining storage objects cleanly
    await deleteDiaryEntry(entry, 'user-low-1', { e2eeEnabled: true, sessionKeys }, mockRetry.client);
    expect(mockRetry.getRemoveCalls()).toBe(2);
    expect(mockRetry.storageObjects.size).toBe(0);

    // 5. Locked E2EE context still fails closed before touching DB or storage
    sessionKeys.clear();
    const mockLocked = createDeleteMockClient();
    await expect(
      deleteDiaryEntry(entry, 'user-low-1', { e2eeEnabled: true, sessionKeys }, mockLocked.client),
    ).rejects.toThrow(/Diary is locked/i);
    expect(mockLocked.events).toHaveLength(0);
    expect(mockLocked.storageObjects.size).toBe(3);
  });

  it('LOW-2: checks Supabase signOut errors, preserves active session consistency, and locks diary synchronously before remote call', async () => {
    // 1. Unit test executeAuthSignOut when Supabase signOut returns error while session remains active
    let authState: { user: { id: string } | null; session: unknown } = {
      user: { id: 'u1' },
      session: { access_token: 'tok', user: { id: 'u1' } },
    };
    const failRes = await executeAuthSignOut(
      {
        signOut: async () => ({ error: { message: 'Network offline during signOut' } }),
        getSession: async () => ({
          data: { session: { access_token: 'tok', user: { id: 'u1' } } },
        }),
      },
      {
        clearState: () => {
          authState = { user: null, session: null };
        },
        syncSession: (s) => {
          authState = { user: (s as { user: { id: string } }).user, session: s };
        },
      },
    );
    expect(failRes).toEqual({ error: 'Network offline during signOut' });
    expect(authState.user).toEqual({ id: 'u1' });
    expect(authState.session).not.toBeNull();

    // 2. AuthProvider + AppShell integration when signOut fails vs succeeds
    supabaseAuthMock.getSession.mockResolvedValue({
      data: { session: { access_token: 'tok', user: { id: 'user-low-1', email: 'u@example.com' } } },
    });
    supabaseAuthMock.signOut.mockResolvedValue({
      error: { message: 'Remote revocation failed' },
    });

    const { AuthProvider, useAuth } = await import('../../src/contexts/AuthContext.tsx');
    const { DiaryLockContext } = await import('../../src/contexts/useDiaryLock.ts');
    const { AppShell } = await import('../../src/components/ui/AppShell.tsx');

    const lockCtxValue = {
      status: lockMockState.status,
      sessionKeys: null,
      dmkEpoch: 1,
      error: lockMockState.error,
      pendingRecoveryKey: lockMockState.pendingRecoveryKey,
      setupKeys: vi.fn(async () => ''),
      unlockWithPassword: lockMockState.unlockWithPassword,
      unlockWithRecoveryKey: lockMockState.unlockWithRecoveryKey,
      changePassword: lockMockState.changePassword,
      lockDiary: lockMockState.lockDiary,
      confirmRecoveryKeySaved: lockMockState.confirmRecoveryKeySaved,
      clearError: lockMockState.clearError,
      refreshKeyStatus: lockMockState.refreshKeyStatus,
    };

    let latestAuthUser: unknown = null;
    function Probe() {
      const auth = useAuth();
      latestAuthUser = auth.user;
      return React.createElement(AppShell, null, React.createElement('span', null, 'child'));
    }

    const container = document.createElement('div') as unknown as FakeElement;
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    await act(async () => {
      root.render(
        React.createElement(
          AuthProvider,
          null,
          React.createElement(
            DiaryLockContext.Provider,
            { value: lockCtxValue },
            React.createElement(Probe),
          ),
        ),
      );
    });
    expect((latestAuthUser as { id?: string } | null)?.id).toBe('user-low-1');

    const signOutBtn = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && el.getAttribute('aria-label') === 'Sign out',
    )[0];
    expect(signOutBtn).toBeTruthy();

    await act(async () => {
      await (getReactProps(signOutBtn).onClick as () => Promise<void>)();
    });

    // Lock happened immediately, error toast shown, NO success toast or '/' redirect, user stays synced
    expect(lockMockState.lockDiary).toHaveBeenCalledTimes(1);
    expect(toastFn).toHaveBeenCalledWith(
      'Diary locked locally, but sign-out did not complete cleanly. Please retry.',
      'error',
    );
    expect(navigateFn).not.toHaveBeenCalled();
    expect((latestAuthUser as { id?: string } | null)?.id).toBe('user-low-1');

    // Also verify signOutWithImmediateLock locks BEFORE signOutFn resolves and maps { error } return to signedOut: false
    const callOrder: string[] = [];
    const immediateRes = await signOutWithImmediateLock(
      () => {
        callOrder.push('lock');
      },
      async () => {
        callOrder.push('signOut');
        return { error: 'Remote failure' };
      },
    );
    expect(callOrder).toEqual(['lock', 'signOut']);
    expect(immediateRes).toEqual({ signedOut: false });

    // 3. Retry with clean signOut succeeds and clears AuthContext user + navigates cleanly
    toastFn.mockReset();
    navigateFn.mockReset();
    supabaseAuthMock.signOut.mockResolvedValue({ error: null });

    await act(async () => {
      await (getReactProps(signOutBtn).onClick as () => Promise<void>)();
    });
    expect(lockMockState.lockDiary).toHaveBeenCalledTimes(2);
    expect(toastFn).toHaveBeenCalledWith('Signed out safely.', 'info');
    expect(navigateFn).toHaveBeenCalledWith('/', { replace: true });
    expect(latestAuthUser).toBeNull();
  });

  it('LOW-3: hardens Recovery Key textarea attributes, supports paste/submit usability, and surfaces sign-out errors on DiaryUnlockGate', async () => {
    const { AuthProvider } = await import('../../src/contexts/AuthContext.tsx');
    const { DiaryUnlockGate } = await import('../../src/components/crypto/DiaryUnlockGate.tsx');

    supabaseAuthMock.getSession.mockResolvedValue({
      data: { session: { access_token: 'tok', user: { id: 'user-low-1', email: 'u@example.com' } } },
    });
    supabaseAuthMock.signOut.mockResolvedValue({
      error: { message: 'Gateway timeout' },
    });

    const container = document.createElement('div') as unknown as FakeElement;
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    await act(async () => {
      root.render(
        React.createElement(
          AuthProvider,
          null,
          React.createElement(DiaryUnlockGate, null, React.createElement('div', null, 'unlocked')),
        ),
      );
    });

    // Switch to the Recovery Key tab
    const recoveryTabBtn = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && getText(el).trim() === 'Recovery Key',
    )[0];
    expect(recoveryTabBtn).toBeTruthy();

    await act(async () => {
      (getReactProps(recoveryTabBtn).onClick as () => void)();
    });

    const rkTextarea = walkElements(
      container,
      (el) => el.tagName === 'TEXTAREA' && el.getAttribute('id') === 'diary-recovery-key',
    )[0];
    expect(rkTextarea).toBeTruthy();

    const rkProps = getReactProps(rkTextarea);
    expect(rkProps.autoComplete).toBe('off');
    expect(rkProps.autoCorrect).toBe('off');
    expect(rkProps.autoCapitalize).toBe('none');
    expect(rkProps.spellCheck).toBe(false);

    // Ensure Recovery Key paste/entry & submission still works without persistence or logging
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const sampleRk = '  RK1-TEST-RECOVERY-KEY-SECRET  ';
    await act(async () => {
      (rkProps.onChange as (e: { target: { value: string } }) => void)({
        target: { value: sampleRk },
      });
    });

    const rkForm = walkElements(container, (el) => el.tagName === 'FORM')[0];
    await act(async () => {
      await (getReactProps(rkForm).onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });
    });

    expect(lockMockState.unlockWithRecoveryKey).toHaveBeenCalledWith(
      'RK1-TEST-RECOVERY-KEY-SECRET',
    );
    expect((window.localStorage.setItem as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    expect((window.sessionStorage.setItem as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    const loggedText = [
      ...consoleSpy.mock.calls,
      ...consoleInfoSpy.mock.calls,
      ...consoleWarnSpy.mock.calls,
      ...consoleErrSpy.mock.calls,
    ]
      .flat()
      .map(String)
      .join(' ');
    expect(loggedText).not.toContain('RK1-TEST-RECOVERY-KEY-SECRET');

    // Trigger "Sign out of Diarine" while remote signOut fails -> locks diary + displays explicit error
    const gateSignOutBtn = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && getText(el).includes('Sign out of Diarine'),
    )[0];
    expect(gateSignOutBtn).toBeTruthy();

    await act(async () => {
      (getReactProps(gateSignOutBtn).onClick as () => void)();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(lockMockState.lockDiary).toHaveBeenCalled();
    const alerts = walkElements(
      container,
      (el) => el.getAttribute('role') === 'alert',
    ).map((el) => getText(el));
    expect(alerts.join(' ')).toContain(
      'Diary locked locally, but sign-out did not complete cleanly. Please retry.',
    );

    // Unused crypto helper sanity check (utf8ToBytes imported for clean typing parity if needed)
    expect(utf8ToBytes('ok').length).toBe(2);
  });
});
