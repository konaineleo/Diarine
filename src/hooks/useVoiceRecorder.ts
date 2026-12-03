import { useCallback, useEffect, useRef, useState } from 'react';

interface SpeechRecognitionAlternative {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResult {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternative;
}

interface SpeechRecognitionResultList {
  length: number;
  [index: number]: SpeechRecognitionResult;
}

interface SpeechRecognitionEvent extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultList;
}

interface SpeechRecognitionErrorEvent extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionInstance extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export type RecordingStatus =
  | 'idle'
  | 'requesting'
  | 'recording'
  | 'stopped'
  | 'denied'
  | 'unsupported'
  | 'error';

export interface UseVoiceRecorderOptions {
  language: string;
  onFinalTranscript: (segment: string) => void;
}

export function useVoiceRecorder({
  language,
  onFinalTranscript,
}: UseVoiceRecorderOptions) {
  const [status, setStatus] = useState<RecordingStatus>('idle');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [sttNotice, setSttNotice] = useState<string>('');
  const [interimTranscript, setInterimTranscript] = useState<string>('');
  const [durationSeconds, setDurationSeconds] = useState<number>(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [levels, setLevels] = useState<number[]>(new Array(18).fill(0.12));
  const [isTranscribingFallback, setIsTranscribingFallback] = useState<boolean>(false);

  const browserSttSupported = Boolean(getSpeechRecognitionConstructor());
  const mediaSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const isRecordingRef = useRef<boolean>(false);
  const onFinalTranscriptRef = useRef(onFinalTranscript);

  useEffect(() => {
    onFinalTranscriptRef.current = onFinalTranscript;
  }, [onFinalTranscript]);

  const cleanupStreams = useCallback(() => {
    isRecordingRef.current = false;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // ignore stop errors
      }
      recognitionRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setLevels(new Array(18).fill(0.12));
    setInterimTranscript('');
  }, []);

  useEffect(() => {
    return () => {
      cleanupStreams();
    };
  }, [cleanupStreams]);

  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  const startRecording = useCallback(async () => {
    if (!mediaSupported) {
      setStatus('unsupported');
      setStatusMessage(
        'Audio recording is not supported in this browser. You can still type your thoughts freely.',
      );
      return;
    }

    setStatus('requesting');
    setStatusMessage('Requesting microphone access…');
    setSttNotice('');
    setInterimTranscript('');
    setDurationSeconds(0);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      // Setup live waveform analyser
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        source.connect(analyser);
        const dataArray = new Uint8Array(analyser.frequencyBinCount);

        const updateLevels = () => {
          if (!isRecordingRef.current) return;
          analyser.getByteFrequencyData(dataArray);
          const next = Array.from({ length: 18 }, (_, i) => {
            const val = dataArray[i % dataArray.length] ?? 0;
            return Math.max(0.12, Math.min(1, val / 180));
          });
          setLevels(next);
          rafRef.current = requestAnimationFrame(updateLevels);
        };
        isRecordingRef.current = true;
        rafRef.current = requestAnimationFrame(updateLevels);
      } catch {
        isRecordingRef.current = true;
      }

      // Setup MediaRecorder for real audio capture
      chunksRef.current = [];
      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg',
      ];
      const supportedMime = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t));
      const recorder = supportedMime
        ? new MediaRecorder(stream, { mimeType: supportedMime })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        setAudioBlob(blob);
        setAudioUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return URL.createObjectURL(blob);
        });
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);

      setStatus('recording');
      setStatusMessage('Listening… speak naturally in your own language.');

      timerRef.current = window.setInterval(() => {
        setDurationSeconds((s) => s + 1);
      }, 1000);

      // Setup Browser SpeechRecognition if supported & specific language chosen
      const SpeechCtor = getSpeechRecognitionConstructor();
      if (!SpeechCtor) {
        setSttNotice(
          'Live speech-to-text is unavailable in this browser. Your voice is still being recorded—you can run fallback transcription after stopping or type alongside.',
        );
      } else if (language === 'auto') {
        setSttNotice(
          'Mixed/Auto-detect mode records your audio cleanly. After stopping, use "Transcribe Recording" (server fallback) to transcribe mixed languages accurately.',
        );
      } else {
        const startRecognition = () => {
          if (!isRecordingRef.current) return;
          const rec = new SpeechCtor();
          rec.continuous = true;
          rec.interimResults = true;
          rec.lang = language;

          rec.onresult = (event) => {
            let interim = '';
            let finals = '';
            for (let i = event.resultIndex; i < event.results.length; i += 1) {
              const res = event.results[i];
              const transcript = res[0]?.transcript ?? '';
              if (res.isFinal) {
                finals += `${transcript.trim()} `;
              } else {
                interim += transcript;
              }
            }
            setInterimTranscript(interim.trim());
            if (finals.trim()) {
              onFinalTranscriptRef.current(finals.trim());
            }
          };

          rec.onerror = (event) => {
            if (event.error === 'language-not-supported') {
              setSttNotice(
                `Your browser's built-in speech engine does not support "${language}" live. Your audio is still recording—use "Transcribe Recording" after stopping or edit manually.`,
              );
            } else if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
              setSttNotice(
                'Browser live speech recognition is blocked or unavailable here. Your audio is still being captured; you can transcribe after stopping.',
              );
            } else if (event.error === 'network') {
              setSttNotice(
                'Live speech recognition lost connection. Audio recording continues locally.',
              );
            }
          };

          rec.onend = () => {
            // Restart seamlessly if still recording (Web Speech API stops after pauses)
            if (isRecordingRef.current) {
              try {
                rec.start();
              } catch {
                // ignore restart race
              }
            }
          };

          recognitionRef.current = rec;
          try {
            rec.start();
          } catch {
            setSttNotice(
              'Could not start live speech recognition. Audio recording is active.',
            );
          }
        };

        startRecognition();
      }
    } catch (err) {
      cleanupStreams();
      const domErr = err as { name?: string; message?: string };
      if (domErr?.name === 'NotAllowedError' || domErr?.name === 'PermissionDeniedError') {
        setStatus('denied');
        setStatusMessage(
          'Microphone permission was denied. Enable microphone access in your browser settings to speak your diary, or switch to Type mode.',
        );
      } else if (domErr?.name === 'NotFoundError') {
        setStatus('error');
        setStatusMessage(
          'No microphone was detected on this device. Connect a microphone or switch to Type mode.',
        );
      } else {
        setStatus('error');
        setStatusMessage(
          domErr?.message || 'Unable to access microphone. You can still write in Type mode.',
        );
      }
    }
  }, [cleanupStreams, language, mediaSupported]);

  const stopRecording = useCallback(() => {
    isRecordingRef.current = false;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    cleanupStreams();
    setStatus('stopped');
    setStatusMessage('Recording finished. Review or refine your words below.');
  }, [cleanupStreams]);

  const clearRecording = useCallback(() => {
    setAudioBlob(null);
    setAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setDurationSeconds(0);
    setStatus('idle');
    setStatusMessage('');
    setSttNotice('');
  }, []);

  const transcribeWithFallback = useCallback(async (): Promise<{
    text: string | null;
    error: string | null;
  }> => {
    if (!audioBlob) {
      return { text: null, error: 'No recorded audio available to transcribe.' };
    }
    setIsTranscribingFallback(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read audio recording.'));
        reader.readAsDataURL(audioBlob);
      });

      const response = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: dataUrl,
          mimeType: audioBlob.type || 'audio/webm',
          language,
        }),
      });

      const payload = (await response.json()) as {
        text?: string;
        error?: string;
        configured?: boolean;
      };

      if (!response.ok) {
        return {
          text: null,
          error:
            payload.error ||
            'Fallback transcription service returned an error.',
        };
      }

      return { text: payload.text ?? '', error: null };
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not reach /api/transcribe fallback endpoint.';
      return { text: null, error: msg };
    } finally {
      setIsTranscribingFallback(false);
    }
  }, [audioBlob, language]);

  return {
    status,
    statusMessage,
    sttNotice,
    interimTranscript,
    durationSeconds,
    audioBlob,
    audioUrl,
    levels,
    browserSttSupported,
    mediaSupported,
    isTranscribingFallback,
    startRecording,
    stopRecording,
    clearRecording,
    transcribeWithFallback,
  };
}
