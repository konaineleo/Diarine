import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getSessionMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: getSessionMock,
    },
  },
}));

import {
  useVoiceRecorder,
  type UseVoiceRecorderOptions,
} from '../../src/hooks/useVoiceRecorder';

interface FakeSpeechInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  dispatchEvent: ReturnType<typeof vi.fn>;
}

class FakeElement {
  nodeType = 1;
  tagName: string;
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  style: Record<string, string> = {};
  ownerDocument: unknown;

  constructor(tagName: string, ownerDocument: unknown) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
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
    if (!refNode) {
      this.children.push(newNode);
      return newNode;
    }
    const idx = this.children.indexOf(refNode);
    if (idx === -1) {
      this.children.push(newNode);
    } else {
      this.children.splice(idx, 0, newNode);
    }
    return newNode;
  }

  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() {
    return true;
  }
}

function installMinimalDomGlobals() {
  class FakeHTMLIFrameElement {}
  const fakeWindow: Record<string, unknown> = {
    HTMLIFrameElement: FakeHTMLIFrameElement,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeDocument: Record<string, unknown> = {
    nodeType: 9,
    defaultView: fakeWindow,
    createElement: (tag: string) => new FakeElement(tag, fakeDocument),
    createTextNode: (text: string) => ({ nodeType: 3, nodeValue: text, data: text }),
    createComment: (text: string) => ({ nodeType: 8, nodeValue: text, data: text }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const body = new FakeElement('body', fakeDocument);
  const head = new FakeElement('head', fakeDocument);
  fakeDocument.body = body;
  fakeDocument.head = head;
  fakeDocument.documentElement = body;
  fakeWindow.document = fakeDocument;

  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).document = fakeDocument;
  (globalThis as Record<string, unknown>).requestAnimationFrame = () => 1;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};

  return { fakeWindow, fakeDocument };
}

describe('Phase 5.2 — HIGH-1: useVoiceRecorder E2EE SpeechRecognition guard', () => {
  let speechInstances: FakeSpeechInstance[];
  let speechCtorSpy: ReturnType<typeof vi.fn>;
  let webkitSpeechCtorSpy: ReturnType<typeof vi.fn>;
  let mediaRecorderInstances: Array<{
    state: string;
    mimeType: string;
    ondataavailable: ((e: { data: Blob }) => void) | null;
    onstop: (() => void) | null;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }>;
  let trackStopSpy: ReturnType<typeof vi.fn>;
  let createObjectUrlSpy: ReturnType<typeof vi.fn>;
  let revokeObjectUrlSpy: ReturnType<typeof vi.fn>;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let fakeWindow: Record<string, unknown>;
  let fakeDocument: Record<string, unknown>;
  let rootsToUnmount: Root[];
  let savedDescriptors: Array<[object, PropertyKey, PropertyDescriptor | undefined]>;

  function saveDescriptor(target: object, key: PropertyKey) {
    savedDescriptors.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
  }

  beforeEach(() => {
    rootsToUnmount = [];
    savedDescriptors = [];
    for (const key of [
      'IS_REACT_ACT_ENVIRONMENT',
      'window',
      'document',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'SpeechRecognition',
      'webkitSpeechRecognition',
      'MediaRecorder',
      'AudioContext',
      'FileReader',
      'navigator',
      'fetch',
    ]) {
      saveDescriptor(globalThis, key);
    }
    saveDescriptor(URL, 'createObjectURL');
    saveDescriptor(URL, 'revokeObjectURL');

    const dom = installMinimalDomGlobals();
    fakeWindow = dom.fakeWindow;
    fakeDocument = dom.fakeDocument;

    speechInstances = [];
    const makeSpeechInstance = (): FakeSpeechInstance => {
      const instance: FakeSpeechInstance = {
        continuous: false,
        interimResults: false,
        lang: '',
        onresult: null,
        onerror: null,
        onend: null,
        start: vi.fn(),
        stop: vi.fn(),
        abort: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
      };
      speechInstances.push(instance);
      return instance;
    };

    speechCtorSpy = vi.fn(function SpeechRecognitionMock() {
      return makeSpeechInstance();
    });
    webkitSpeechCtorSpy = vi.fn(function WebkitSpeechRecognitionMock() {
      return makeSpeechInstance();
    });

    fakeWindow.SpeechRecognition = speechCtorSpy;
    fakeWindow.webkitSpeechRecognition = webkitSpeechCtorSpy;
    (globalThis as Record<string, unknown>).SpeechRecognition = speechCtorSpy;
    (globalThis as Record<string, unknown>).webkitSpeechRecognition = webkitSpeechCtorSpy;

    trackStopSpy = vi.fn();
    mediaRecorderInstances = [];

    class FakeMediaRecorder {
      static isTypeSupported() {
        return true;
      }
      state = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start = vi.fn(() => {
        this.state = 'recording';
      });
      stop = vi.fn(() => {
        this.state = 'inactive';
        const chunk = new Blob(['local-audio-bytes'], { type: 'audio/webm' });
        this.ondataavailable?.({ data: chunk });
        this.onstop?.();
      });

      constructor() {
        mediaRecorderInstances.push(this);
      }
    }

    class FakeAudioContext {
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn() }));
      createAnalyser = vi.fn(() => ({
        fftSize: 64,
        frequencyBinCount: 32,
        getByteFrequencyData: vi.fn(),
      }));
      close = vi.fn(async () => {});
    }

    class FakeFileReader {
      result: string | null = 'data:audio/webm;base64,bG9jYWw=';
      onloadend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.onloadend?.();
      }
    }

    (globalThis as Record<string, unknown>).MediaRecorder = FakeMediaRecorder;
    (globalThis as Record<string, unknown>).AudioContext = FakeAudioContext;
    fakeWindow.AudioContext = FakeAudioContext;
    (globalThis as Record<string, unknown>).FileReader = FakeFileReader;

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(async () => ({
            getTracks: () => [{ stop: trackStopSpy }],
          })),
        },
      },
    });

    createObjectUrlSpy = vi.fn(() => 'blob:local-recording-1');
    revokeObjectUrlSpy = vi.fn();
    URL.createObjectURL = createObjectUrlSpy as typeof URL.createObjectURL;
    URL.revokeObjectURL = revokeObjectUrlSpy as typeof URL.revokeObjectURL;

    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as typeof fetch;
    getSessionMock.mockResolvedValue({
      data: { session: { access_token: 'test-jwt' } },
    });
  });

  afterEach(async () => {
    for (const root of rootsToUnmount) {
      await act(async () => {
        root.unmount();
      });
    }
    for (let i = savedDescriptors.length - 1; i >= 0; i -= 1) {
      const [target, key, desc] = savedDescriptors[i];
      if (desc) {
        Object.defineProperty(target, key, desc);
      } else {
        delete (target as Record<PropertyKey, unknown>)[key];
      }
    }
    vi.restoreAllMocks();
  });

  function mountHook(initialProps: UseVoiceRecorderOptions) {
    let currentResult!: ReturnType<typeof useVoiceRecorder>;
    let currentProps = initialProps;
    const container = new FakeElement('div', fakeDocument);
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    function Harness({ hookProps }: { hookProps: UseVoiceRecorderOptions }) {
      currentResult = useVoiceRecorder(hookProps);
      return null;
    }

    const renderWith = async (props: UseVoiceRecorderOptions) => {
      currentProps = props;
      await act(async () => {
        root.render(React.createElement(Harness, { hookProps: currentProps }));
      });
    };

    return {
      renderInitial: () => renderWith(initialProps),
      rerender: (next: Partial<UseVoiceRecorderOptions>) =>
        renderWith({ ...currentProps, ...next }),
      get result() {
        return currentResult;
      },
    };
  }

  it('1. enables and restarts browser SpeechRecognition when E2EE is disabled for standard languages', async () => {
    const onFinalTranscript = vi.fn();
    const hook = mountHook({
      language: 'en-US',
      onFinalTranscript,
      e2eeEnabled: false,
    });
    await hook.renderInitial();

    expect(hook.result.browserSttSupported).toBe(true);

    await act(async () => {
      await hook.result.startRecording();
    });

    expect(speechCtorSpy).toHaveBeenCalledTimes(1);
    expect(speechInstances[0].start).toHaveBeenCalledTimes(1);
    expect(speechInstances[0].lang).toBe('en-US');

    await act(async () => {
      speechInstances[0].onresult?.({
        resultIndex: 0,
        results: [
          { isFinal: false, length: 1, 0: { transcript: 'hel', confidence: 0.9 } },
          { isFinal: true, length: 1, 0: { transcript: 'hello diary', confidence: 0.99 } },
        ],
      });
    });

    expect(onFinalTranscript).toHaveBeenCalledWith('hello diary');

    await act(async () => {
      speechInstances[0].onend?.();
    });

    expect(speechInstances[0].start).toHaveBeenCalledTimes(2);
  });

  it('2. never instantiates or starts SpeechRecognition/webkitSpeechRecognition when E2EE is enabled', async () => {
    const onFinalTranscript = vi.fn();
    const hook = mountHook({
      language: 'en-US',
      onFinalTranscript,
      e2eeEnabled: true,
    });
    await hook.renderInitial();

    expect(hook.result.browserSttSupported).toBe(false);

    await act(async () => {
      await hook.result.startRecording();
    });

    expect(speechCtorSpy).not.toHaveBeenCalled();
    expect(webkitSpeechCtorSpy).not.toHaveBeenCalled();
    expect(speechInstances).toHaveLength(0);
    expect(hook.result.status).toBe('recording');
    expect(hook.result.sttNotice).toContain('Private E2EE mode');
  });

  it('3. continues local MediaRecorder audio capture in E2EE mode without cloud STT or auto /api/transcribe calls', async () => {
    const onFinalTranscript = vi.fn();
    const hook = mountHook({
      language: 'en-US',
      onFinalTranscript,
      e2eeEnabled: true,
    });
    await hook.renderInitial();

    await act(async () => {
      await hook.result.startRecording();
    });

    expect(mediaRecorderInstances).toHaveLength(1);
    expect(mediaRecorderInstances[0].start).toHaveBeenCalledTimes(1);
    expect(hook.result.status).toBe('recording');

    await act(async () => {
      hook.result.stopRecording();
    });

    expect(hook.result.status).toBe('stopped');
    expect(hook.result.audioBlob).toBeInstanceOf(Blob);
    expect(hook.result.audioUrl).toBe('blob:local-recording-1');
    expect(trackStopSpy).toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(speechCtorSpy).not.toHaveBeenCalled();
    expect(webkitSpeechCtorSpy).not.toHaveBeenCalled();
  });

  it('4. never falls back to browser SpeechRecognition when /api/transcribe returns an error in E2EE mode', async () => {
    fetchSpy.mockResolvedValue({
      ok: false,
      headers: { get: () => 'application/json' },
      json: async () => ({ error: 'Transcription provider error (502)' }),
    });

    const hook = mountHook({
      language: 'en-US',
      onFinalTranscript: vi.fn(),
      e2eeEnabled: true,
    });
    await hook.renderInitial();

    await act(async () => {
      await hook.result.startRecording();
    });
    await act(async () => {
      hook.result.stopRecording();
    });

    let result!: Awaited<ReturnType<typeof hook.result.transcribeWithFallback>>;
    await act(async () => {
      result = await hook.result.transcribeWithFallback();
    });

    expect(result).toEqual({
      text: null,
      error: 'Transcription provider error (502)',
    });
    expect(speechCtorSpy).not.toHaveBeenCalled();
    expect(webkitSpeechCtorSpy).not.toHaveBeenCalled();
  });

  it('5. stops active SpeechRecognition immediately and preserves local recording if E2EE becomes enabled mid-session', async () => {
    const hook = mountHook({
      language: 'en-US',
      onFinalTranscript: vi.fn(),
      e2eeEnabled: false,
    });
    await hook.renderInitial();

    await act(async () => {
      await hook.result.startRecording();
    });

    expect(speechCtorSpy).toHaveBeenCalledTimes(1);
    const activeRec = speechInstances[0];
    expect(activeRec.start).toHaveBeenCalledTimes(1);

    await hook.rerender({ e2eeEnabled: true });

    expect(activeRec.stop).toHaveBeenCalledTimes(1);
    expect(activeRec.abort).toHaveBeenCalledTimes(1);
    expect(activeRec.onend).toBeNull();
    expect(activeRec.onresult).toBeNull();
    expect(activeRec.onerror).toBeNull();
    expect(hook.result.browserSttSupported).toBe(false);
    expect(hook.result.status).toBe('recording');
    expect(hook.result.interimTranscript).toBe('');
  });

  it('6. prevents captured SpeechRecognition onend/onresult/onerror callbacks from restarting or emitting after E2EE enables', async () => {
    const onFinalTranscript = vi.fn();
    const hook = mountHook({
      language: 'en-US',
      onFinalTranscript,
      e2eeEnabled: false,
    });
    await hook.renderInitial();

    await act(async () => {
      await hook.result.startRecording();
    });

    const activeRec = speechInstances[0];
    const capturedOnEnd = activeRec.onend;
    const capturedOnResult = activeRec.onresult;
    const capturedOnError = activeRec.onerror;

    expect(capturedOnEnd).toBeTypeOf('function');
    expect(capturedOnResult).toBeTypeOf('function');
    expect(capturedOnError).toBeTypeOf('function');

    await hook.rerender({ e2eeEnabled: true });

    await act(async () => {
      capturedOnEnd?.();
      capturedOnResult?.({
        resultIndex: 0,
        results: [
          { isFinal: true, length: 1, 0: { transcript: 'should be blocked', confidence: 0.9 } },
        ],
      });
      capturedOnError?.({ error: 'network' });
    });

    expect(activeRec.start).toHaveBeenCalledTimes(1);
    expect(onFinalTranscript).not.toHaveBeenCalled();
    expect(hook.result.interimTranscript).toBe('');
  });

  it('7. fails closed when e2eeEnabled is undefined/omitted (unknown/loading state), while allowing explicit Dev Preview', async () => {
    const unknownHook = mountHook({
      language: 'en-US',
      onFinalTranscript: vi.fn(),
    });
    await unknownHook.renderInitial();

    expect(unknownHook.result.browserSttSupported).toBe(false);

    await act(async () => {
      await unknownHook.result.startRecording();
    });

    expect(speechCtorSpy).not.toHaveBeenCalled();
    expect(webkitSpeechCtorSpy).not.toHaveBeenCalled();
    expect(unknownHook.result.status).toBe('recording');

    const devPreviewHook = mountHook({
      language: 'en-US',
      onFinalTranscript: vi.fn(),
      isDevPreview: true,
    });
    await devPreviewHook.renderInitial();

    expect(devPreviewHook.result.browserSttSupported).toBe(true);
    await act(async () => {
      await devPreviewHook.result.startRecording();
    });
    expect(speechCtorSpy).toHaveBeenCalledTimes(1);
  });

  it('8. preserves Hinglish / Roman Hindi behavior (skips browser SpeechRecognition) when E2EE is disabled', async () => {
    const romanHook = mountHook({
      language: 'hi-Latn',
      onFinalTranscript: vi.fn(),
      e2eeEnabled: false,
    });
    await romanHook.renderInitial();

    await act(async () => {
      await romanHook.result.startRecording();
    });

    expect(speechCtorSpy).not.toHaveBeenCalled();
    expect(romanHook.result.sttNotice).toContain('Roman Hindi mode');

    const hinglishHook = mountHook({
      language: 'hinglish',
      onFinalTranscript: vi.fn(),
      e2eeEnabled: false,
    });
    await hinglishHook.renderInitial();

    await act(async () => {
      await hinglishHook.result.startRecording();
    });

    expect(speechCtorSpy).not.toHaveBeenCalled();
    expect(hinglishHook.result.sttNotice).toContain('Hinglish mode');
  });

  it('9. does not start SpeechRecognition if E2EE enables while getUserMedia permission is pending', async () => {
    let resolveMic!: (stream: unknown) => void;
    (
      navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>
    ).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveMic = resolve;
        }),
    );

    const hook = mountHook({
      language: 'en-US',
      onFinalTranscript: vi.fn(),
      e2eeEnabled: false,
    });
    await hook.renderInitial();

    let startPromise!: Promise<void>;
    await act(async () => {
      startPromise = hook.result.startRecording();
    });

    await hook.rerender({ e2eeEnabled: true });

    await act(async () => {
      resolveMic({ getTracks: () => [{ stop: trackStopSpy }] });
      await startPromise;
    });

    expect(hook.result.status).toBe('recording');
    expect(speechCtorSpy).not.toHaveBeenCalled();
    expect(webkitSpeechCtorSpy).not.toHaveBeenCalled();
  });
});
