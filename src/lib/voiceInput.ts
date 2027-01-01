import type { Language } from './schemas';

export interface VoiceCaptureCallbacks {
  onInterim?: (text: string) => void;
  onPhase?: (phase: 'listening' | 'transcribing') => void;
  onFinal: (text: string) => void;
  onError: (message: string) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  [index: number]: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function hasMediaRecorderMic(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined'
  );
}

export function hasAnyVoiceInput(): boolean {
  return Boolean(getSpeechRecognitionCtor()) || hasMediaRecorderMic();
}

export interface ActiveVoiceSession {
  mode: 'speech_api' | 'recorder';
  stopAndFinish: () => void;
  cancel: () => void;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read recorded audio.'));
    reader.readAsDataURL(blob);
  });
}

async function transcribeViaServer(blob: Blob, language: Language): Promise<string> {
  const dataUrl = await blobToDataUrl(blob);
  const res = await fetch('/api/voice/transcribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      audioData: dataUrl,
      mimeType: blob.type || 'audio/webm',
      language,
    }),
  });
  const data = (await res.json()) as { text?: string; error?: string };
  if (!res.ok) throw new Error(data.error || 'Could not transcribe voice recording.');
  return String(data.text || '').trim();
}

/**
 * Resilient zero-typing microphone capture:
 *  - Uses native MediaRecorder -> /api/voice/transcribe (gemini-3.5-transcribe) when
 *    SpeechRecognition is missing, blocked in an iframe sandbox, or fails.
 *  - Supports instant tap-to-stop-and-send or cancel cleanly.
 */
export function startResilientVoiceCapture(
  language: Language,
  cb: VoiceCaptureCallbacks,
  preferServerRecorder = false,
): ActiveVoiceSession {
  let cancelled = false;

  const startRecorder = (): ActiveVoiceSession => {
    let mediaRecorder: MediaRecorder | null = null;
    let stream: MediaStream | null = null;
    let chunks: BlobPart[] = [];
    let finished = false;
    let autoStopTimer: number | null = null;

    const cleanup = () => {
      if (autoStopTimer !== null) {
        window.clearTimeout(autoStopTimer);
        autoStopTimer = null;
      }
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
    };

    const startAsync = async () => {
      if (!hasMediaRecorderMic()) {
        cb.onError(
          language === 'ne'
            ? 'माइक्रोफोन यस ब्राउजरमा उपलब्ध छैन।'
            : 'Microphone recording is not available in this browser.',
        );
        return;
      }
      cb.onPhase?.('listening');
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
        cb.onError(
          name === 'NotAllowedError' || name === 'PermissionDeniedError'
            ? language === 'ne'
              ? 'माइक्रोफोन अनुमति बन्द छ। ब्राउजरमा अनुमति दिनुहोस्।'
              : 'Microphone permission is blocked. Allow microphone access in your browser.'
            : language === 'ne'
              ? 'माइक्रोफोन सुरु गर्न सकिएन।'
              : 'Could not start the microphone.',
        );
        return;
      }

      if (cancelled) {
        cleanup();
        return;
      }

      const preferredMime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) =>
        MediaRecorder.isTypeSupported?.(m),
      );
      try {
        mediaRecorder = preferredMime ? new MediaRecorder(stream, { mimeType: preferredMime }) : new MediaRecorder(stream);
      } catch {
        mediaRecorder = new MediaRecorder(stream);
      }

      chunks = [];
      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      mediaRecorder.onstop = () => {
        const recordedMime = mediaRecorder?.mimeType || 'audio/webm';
        cleanup();
        if (cancelled || finished) return;
        finished = true;
        if (chunks.length === 0) {
          cb.onFinal('');
          return;
        }
        const blob = new Blob(chunks, { type: recordedMime });
        cb.onPhase?.('transcribing');
        transcribeViaServer(blob, language)
          .then((txt) => {
            if (!cancelled) cb.onFinal(txt);
          })
          .catch((e) => {
            if (!cancelled) cb.onError(e instanceof Error ? e.message : 'Voice transcription failed.');
          });
      };

      mediaRecorder.start(250);
      // Safety ceiling of 15s so hands-free recordings never run forever
      autoStopTimer = window.setTimeout(() => {
        if (mediaRecorder && mediaRecorder.state === 'recording') {
          try {
            mediaRecorder.stop();
          } catch {
            // ignore
          }
        }
      }, 15_000);
    };

    void startAsync();

    return {
      mode: 'recorder',
      stopAndFinish: () => {
        if (mediaRecorder && mediaRecorder.state === 'recording') {
          try {
            mediaRecorder.stop();
          } catch {
            cleanup();
          }
        } else {
          cancelled = true;
          cleanup();
        }
      },
      cancel: () => {
        cancelled = true;
        finished = true;
        if (mediaRecorder && mediaRecorder.state === 'recording') {
          try {
            mediaRecorder.stop();
          } catch {
            // ignore
          }
        }
        cleanup();
      },
    };
  };

  const Ctor = preferServerRecorder ? null : getSpeechRecognitionCtor();
  if (!Ctor) {
    return startRecorder();
  }

  let recognition: SpeechRecognitionLike | null = new Ctor();
  let finalTranscript = '';
  let interimTranscript = '';
  let fellBack = false;
  let activeFallback: ActiveVoiceSession | null = null;

  recognition.lang = language === 'ne' ? 'ne-NP' : 'en-US';
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.maxAlternatives = 1;

  cb.onPhase?.('listening');

  recognition.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      const txt = res?.[0]?.transcript || '';
      if (res?.isFinal) finalTranscript += `${txt} `;
      else interim += txt;
    }
    interimTranscript = interim;
    cb.onInterim?.((finalTranscript + interim).trim());
  };

  recognition.onerror = (event) => {
    if (cancelled || fellBack) return;
    const err = event.error || '';
    if (err === 'no-speech') return;
    if (err === 'not-allowed' || err === 'service-not-allowed') {
      cb.onError(
        language === 'ne'
          ? 'माइक्रोफोन अनुमति बन्द छ। ब्राउजरमा अनुमति दिनुहोस्।'
          : 'Microphone permission was blocked. Allow microphone access in your browser.',
      );
      cancelled = true;
      return;
    }
    // In iframes/sandboxes, Chrome SpeechRecognition often throws 'network' or 'audio-capture' —
    // automatically switch to direct MediaRecorder + Gemini server transcription!
    if ((err === 'network' || err === 'aborted' || err === 'language-not-supported') && hasMediaRecorderMic()) {
      fellBack = true;
      recognition = null;
      activeFallback = startRecorder();
    }
  };

  recognition.onend = () => {
    if (cancelled || fellBack) return;
    const combined = (finalTranscript || interimTranscript).trim();
    cb.onFinal(combined);
  };

  try {
    recognition.start();
  } catch {
    if (hasMediaRecorderMic()) {
      fellBack = true;
      recognition = null;
      activeFallback = startRecorder();
    } else {
      cb.onError(
        language === 'ne'
          ? 'माइक्रोफोन सुरु गर्न सकिएन।'
          : 'Could not start microphone.',
      );
    }
  }

  return {
    mode: fellBack ? 'recorder' : 'speech_api',
    stopAndFinish: () => {
      if (activeFallback) {
        activeFallback.stopAndFinish();
        return;
      }
      try {
        recognition?.stop();
      } catch {
        // ignore
      }
    },
    cancel: () => {
      cancelled = true;
      if (activeFallback) {
        activeFallback.cancel();
        return;
      }
      if (recognition) {
        try {
          recognition.onend = null;
          recognition.onerror = null;
          recognition.abort();
        } catch {
          // ignore
        }
        recognition = null;
      }
    },
  };
}

/**
 * Pure semantic end-of-turn silence hangover calculator (ms):
 * - Short (950ms) when speech ends with terminal punctuation or forms a complete 5+ word question.
 * - Longer (1650ms) when user appears mid-thought (trailing conjunction/preposition or very short fragment)
 *   so cognitive pauses never cut them off prematurely.
 */
export function computeSilenceWaitMs(text: string): number {
  const clean = String(text || '').trim();
  if (!clean) return 1500;
  if (/[.?!।]["'”’)]*$/.test(clean)) return 900;
  const words = clean.split(/\s+/).filter(Boolean);
  const lastWord = words[words.length - 1]?.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || '';
  const trailingConnectives = new Set([
    'and', 'or', 'but', 'because', 'if', 'when', 'with', 'about', 'for', 'to', 'the', 'a', 'my',
    'like', 'um', 'uh', 'so', 'then', 'that', 'is', 'should', 'can', 'what', 'which',
    'र', 'वा', 'तर', 'किनभने', 'मेरो', 'यो', 'कुन', 'कहिले', 'कि', 'म',
  ]);
  if (trailingConnectives.has(lastWord) || words.length <= 2) return 1650;
  if (words.length >= 6) return 1050;
  return 1300;
}

export interface LiveHandsFreeCallbacks {
  onInterim?: (text: string) => void;
  onPhase?: (phase: 'listening' | 'transcribing' | 'paused') => void;
  /** Called automatically when the user finishes speaking a turn (after silence hangover). */
  onTurnComplete: (text: string) => void;
  /** Called if the user starts speaking while the AI is talking (barge-in). */
  onSpeechDetected?: () => void;
  onError: (message: string) => void;
}

export interface LiveHandsFreeSession {
  mode: 'speech_api' | 'vad_recorder';
  /** Temporarily pause listening (e.g. while AI thinks or speaks). */
  pause: () => void;
  /** Automatically resume listening for the next conversational turn. */
  resume: () => void;
  /** Force-send whatever has been heard so far immediately. */
  flushTurnNow: () => void;
  /** Fully terminate the live session and release microphone resources. */
  stop: () => void;
}

/**
 * Hands-free continuous conversational voice session:
 *  - Tap ONCE to begin talking naturally.
 *  - Automatically detects speech onset and end-of-speech silence (~0.9–1.6s hangover).
 *  - Calls onTurnComplete(text) with zero manual Stop taps.
 *  - Supports pause()/resume() around AI thinking/speaking turns.
 *  - Automatically uses Web Audio high-pass RMS Voice Activity Detection + MediaRecorder
 *    -> /api/voice/transcribe whenever Web Speech API is absent or blocked.
 */
export function startLiveHandsFreeSession(
  language: Language,
  cb: LiveHandsFreeCallbacks,
): LiveHandsFreeSession {
  let stopped = false;
  let paused = false;
  let activeMode: 'speech_api' | 'vad_recorder' = 'speech_api';

  // ---- Engine B: Web Audio High-Pass RMS VAD + MediaRecorder ----
  let vadStream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let rafId: number | null = null;
  let vadRecorder: MediaRecorder | null = null;
  let vadChunks: BlobPart[] = [];
  let vadSpeaking = false;
  let vadSpeechStartAt = 0;
  let vadLastVoiceAt = 0;
  let vadCalibStartAt = 0;
  let vadNoiseSamples: number[] = [];
  let vadThreshold = 0.025;
  let vadStarted = false;

  const stopVad = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (vadRecorder && vadRecorder.state === 'recording') {
      try {
        vadRecorder.onstop = null;
        vadRecorder.stop();
      } catch {
        // ignore
      }
    }
    vadRecorder = null;
    if (audioCtx) {
      void audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    if (vadStream) {
      vadStream.getTracks().forEach((t) => t.stop());
      vadStream = null;
    }
    vadStarted = false;
    vadSpeaking = false;
  };

  const finalizeVadUtterance = () => {
    const rec = vadRecorder;
    if (!rec || rec.state !== 'recording') return;
    vadSpeaking = false;
    const chunksCopy = vadChunks;
    vadChunks = [];
    const mime = rec.mimeType || 'audio/webm';
    rec.onstop = () => {
      if (stopped || paused || chunksCopy.length === 0) return;
      const blob = new Blob(chunksCopy, { type: mime });
      if (blob.size < 1200) {
        // Too tiny (cough/click) — stay listening seamlessly
        return;
      }
      paused = true;
      cb.onPhase?.('transcribing');
      transcribeViaServer(blob, language)
        .then((txt) => {
          if (stopped) return;
          if (txt.trim()) {
            cb.onTurnComplete(txt.trim());
          } else {
            // Nothing meaningful heard — resume listening automatically
            paused = false;
            cb.onPhase?.('listening');
          }
        })
        .catch(() => {
          if (stopped) return;
          paused = false;
          cb.onPhase?.('listening');
        });
    };
    try {
      rec.stop();
    } catch {
      // ignore
    }
  };

  const beginVadUtterance = () => {
    if (!vadStream || stopped || paused || vadSpeaking) return;
    if (vadRecorder && vadRecorder.state === 'recording') return;
    const preferredMime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) =>
      MediaRecorder.isTypeSupported?.(m),
    );
    try {
      const rec = preferredMime ? new MediaRecorder(vadStream, { mimeType: preferredMime }) : new MediaRecorder(vadStream);
      vadChunks = [];
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) vadChunks.push(ev.data);
      };
      vadRecorder = rec;
      rec.start(180);
      vadSpeaking = true;
      vadSpeechStartAt = performance.now();
      vadLastVoiceAt = vadSpeechStartAt;
      cb.onSpeechDetected?.();
      cb.onInterim?.(language === 'ne' ? 'सुन्दैछु…' : 'Hearing you…');
    } catch {
      // ignore transient start error
    }
  };

  const startVadLoop = async () => {
    if (vadStarted || stopped) return;
    if (!hasMediaRecorderMic()) {
      cb.onError(
        language === 'ne'
          ? 'माइक्रोफोन यस ब्राउजरमा उपलब्ध छैन।'
          : 'Microphone is not available in this browser.',
      );
      return;
    }
    activeMode = 'vad_recorder';
    vadStarted = true;
    try {
      vadStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      vadStarted = false;
      cb.onError(
        language === 'ne'
          ? 'माइक्रोफोन अनुमति बन्द छ। ब्राउजरमा अनुमति दिनुहोस्।'
          : 'Microphone permission was blocked. Allow microphone access in your browser.',
      );
      return;
    }
    if (stopped) {
      stopVad();
      return;
    }
    try {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx = new AudioCtor();
      const src = audioCtx.createMediaStreamSource(vadStream);
      // 90 Hz high-pass filter removes low-frequency room/HVAC rumble & table thumps
      const hp = audioCtx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 90;
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(hp);
      hp.connect(analyser);

      const data = new Float32Array(analyser.fftSize);
      vadCalibStartAt = performance.now();
      vadNoiseSamples = [];
      cb.onPhase?.('listening');

      const tick = () => {
        if (stopped) return;
        analyser.getFloatTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i++) sumSq += data[i]! * data[i]!;
        const rms = Math.sqrt(sumSq / data.length);
        const now = performance.now();

        // Adaptive ambient noise calibration during first 550ms
        if (now - vadCalibStartAt < 550) {
          vadNoiseSamples.push(rms);
          if (vadNoiseSamples.length > 0) {
            const avg = vadNoiseSamples.reduce((a, b) => a + b, 0) / vadNoiseSamples.length;
            vadThreshold = Math.min(0.08, Math.max(0.018, avg * 2.8 + 0.009));
          }
          rafId = window.requestAnimationFrame(tick);
          return;
        }

        if (!paused) {
          if (rms >= vadThreshold) {
            if (!vadSpeaking) {
              beginVadUtterance();
            } else {
              vadLastVoiceAt = now;
            }
          } else if (vadSpeaking) {
            const silenceMs = now - vadLastVoiceAt;
            const totalMs = now - vadSpeechStartAt;
            // Send automatically after 950ms silence (or 18s safety cap)
            if ((silenceMs >= 950 && totalMs >= 450) || totalMs >= 18_000) {
              finalizeVadUtterance();
            }
          }
        }
        rafId = window.requestAnimationFrame(tick);
      };

      rafId = window.requestAnimationFrame(tick);
    } catch {
      cb.onError(
        language === 'ne'
          ? 'माइक्रोफोन अडियो सुरु गर्न सकिएन।'
          : 'Could not start voice detection.',
      );
    }
  };

  // ---- Engine A: Continuous Web Speech API + Smart Semantic Silence Hangover ----
  let recognition: SpeechRecognitionLike | null = null;
  let committed = '';
  let interim = '';
  let silenceTimer: number | null = null;

  const clearSilenceTimer = () => {
    if (silenceTimer !== null) {
      window.clearTimeout(silenceTimer);
      silenceTimer = null;
    }
  };

  const commitSpeechTurn = () => {
    clearSilenceTimer();
    const combined = `${committed} ${interim}`.trim();
    committed = '';
    interim = '';
    if (!combined || paused || stopped) return;
    paused = true;
    try {
      recognition?.stop();
    } catch {
      // ignore
    }
    cb.onInterim?.(combined);
    cb.onTurnComplete(combined);
  };

  const scheduleSilenceTimer = (currentText: string) => {
    clearSilenceTimer();
    const waitMs = computeSilenceWaitMs(currentText);
    silenceTimer = window.setTimeout(() => {
      commitSpeechTurn();
    }, waitMs);
  };

  const startSpeechEngine = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      void startVadLoop();
      return;
    }
    activeMode = 'speech_api';
    const rec = new Ctor();
    rec.lang = language === 'ne' ? 'ne-NP' : 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      if (paused || stopped) return;
      let nextInterim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const txt = res?.[0]?.transcript || '';
        if (res?.isFinal) committed += `${txt} `;
        else nextInterim += txt;
      }
      interim = nextInterim;
      const combined = `${committed} ${interim}`.trim();
      if (combined) {
        cb.onSpeechDetected?.();
        cb.onInterim?.(combined);
        scheduleSilenceTimer(combined);
      }
    };

    rec.onerror = (event) => {
      if (stopped) return;
      const err = event.error || '';
      if (err === 'no-speech' || err === 'aborted') return;
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        stopped = true;
        cb.onError(
          language === 'ne'
            ? 'माइक्रोफोन अनुमति बन्द छ। ब्राउजरमा अनुमति दिनुहोस्।'
            : 'Microphone permission was blocked. Allow microphone access in your browser.',
        );
        return;
      }
      // Seamlessly fall back to high-pass Web Audio RMS VAD + Gemini transcription!
      if (err === 'network' || err === 'language-not-supported' || err === 'audio-capture') {
        try {
          rec.onend = null;
          rec.onerror = null;
          rec.abort();
        } catch {
          // ignore
        }
        recognition = null;
        void startVadLoop();
      }
    };

    rec.onend = () => {
      if (stopped || paused || activeMode !== 'speech_api') return;
      // If user spoke right as browser stopped its session, send it immediately!
      const leftover = `${committed} ${interim}`.trim();
      if (leftover) {
        commitSpeechTurn();
        return;
      }
      // Otherwise keep listening continuously with zero manual taps!
      window.setTimeout(() => {
        if (stopped || paused || activeMode !== 'speech_api') return;
        try {
          rec.start();
        } catch {
          // ignore restart race
        }
      }, 120);
    };

    recognition = rec;
    try {
      cb.onPhase?.('listening');
      rec.start();
    } catch {
      recognition = null;
      void startVadLoop();
    }
  };

  startSpeechEngine();

  return {
    get mode() {
      return activeMode;
    },
    pause: () => {
      paused = true;
      clearSilenceTimer();
      committed = '';
      interim = '';
      if (activeMode === 'speech_api' && recognition) {
        try {
          recognition.stop();
        } catch {
          // ignore
        }
      } else if (activeMode === 'vad_recorder' && vadRecorder && vadRecorder.state === 'recording') {
        try {
          vadRecorder.onstop = null;
          vadRecorder.stop();
        } catch {
          // ignore
        }
        vadSpeaking = false;
        vadChunks = [];
      }
      cb.onPhase?.('paused');
    },
    resume: () => {
      if (stopped) return;
      paused = false;
      committed = '';
      interim = '';
      clearSilenceTimer();
      cb.onPhase?.('listening');
      if (activeMode === 'speech_api' && recognition) {
        window.setTimeout(() => {
          if (stopped || paused || activeMode !== 'speech_api' || !recognition) return;
          try {
            recognition.start();
          } catch {
            // already started
          }
        }, 180);
      }
    },
    flushTurnNow: () => {
      if (activeMode === 'speech_api') {
        commitSpeechTurn();
      } else if (activeMode === 'vad_recorder' && vadSpeaking) {
        finalizeVadUtterance();
      }
    },
    stop: () => {
      stopped = true;
      paused = true;
      clearSilenceTimer();
      if (recognition) {
        try {
          recognition.onend = null;
          recognition.onerror = null;
          recognition.abort();
        } catch {
          // ignore
        }
        recognition = null;
      }
      stopVad();
    },
  };
}
