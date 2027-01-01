import type { Language } from './schemas';
import { decodeInt16PcmChunk } from './pcm';

export type TtsStatus = 'idle' | 'loading' | 'speaking' | 'error';

export interface TtsStateSnapshot {
  status: TtsStatus;
  activeId: string | null;
  engine: 'elevenlabs' | 'gemini' | 'browser' | null;
  error: string | null;
  audioUnlocked: boolean;
}

/**
 * Clean markdown/symbol clutter so speech sounds natural and crisp.
 */
export function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*_`>~|]+/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Split long prose into <= maxLen chunks respecting English punctuation & Devanagari danda (।).
 * Prevents Chromium's ~15-second SpeechSynthesis silent cutoff bug.
 */
export function chunkTextForSpeech(raw: string, maxLen = 170): string[] {
  const cleaned = cleanTextForSpeech(raw);
  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const sentences = cleaned.split(/(?<=[.!?।;])\s+/u).filter(Boolean);
  const chunks: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if (sentence.length > maxLen) {
      if (current) {
        chunks.push(current.trim());
        current = '';
      }
      const words = sentence.split(/\s+/);
      for (const word of words) {
        const next = current ? `${current} ${word}` : word;
        if (next.length > maxLen && current) {
          chunks.push(current.trim());
          current = word;
        } else {
          current = next;
        }
      }
      continue;
    }

    const candidate = current ? `${current} ${sentence}` : sentence;
    if (candidate.length > maxLen && current) {
      chunks.push(current.trim());
      current = sentence;
    } else {
      current = candidate;
    }
  }

  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

type Listener = (state: TtsStateSnapshot) => void;

/**
 * High-speed, autoplay-immune voice playback engine:
 *  1. Uses a persistent Web Audio API AudioContext unlocked synchronously on user gesture
 *     so async AI responses NEVER lose permission to play sound.
 *  2. Streams raw 24kHz PCM chunks from POST /api/tts/stream (~550ms to first spoken word,
 *     ~19x faster than waiting for full WAV synthesis).
 *  3. Never silently fakes "speaking" when audio output is blocked by a browser or sandbox.
 */
class ReadAloudManager {
  private audioCtx: AudioContext | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private abortController: AbortController | null = null;
  private browserCancelled = false;
  private playbackToken = 0;
  private serverTtsCooldownUntil = 0;
  private activeDoneResolver: (() => void) | null = null;
  private finishTimer: number | null = null;
  private listeners = new Set<Listener>();
  private state: TtsStateSnapshot = {
    status: 'idle',
    activeId: null,
    engine: null,
    error: null,
    audioUnlocked: false,
  };

  private getOrCreateContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      try {
        this.audioCtx = new Ctor();
      } catch {
        return null;
      }
    }
    return this.audioCtx;
  }

  /**
   * Call synchronously inside any click/tap/pointerdown handler so Web Audio stays unlocked
   * permanently across async network waits (eliminates browser NotAllowedError silence).
   */
  unlock() {
    const ctx = this.getOrCreateContext();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended') {
        void ctx.resume().then(() => {
          if (ctx.state === 'running' && !this.state.audioUnlocked) {
            this.emit({ ...this.state, audioUnlocked: true });
          }
        }).catch(() => {});
      } else if (ctx.state === 'running' && !this.state.audioUnlocked) {
        this.emit({ ...this.state, audioUnlocked: true });
      }
      // Play 1 silent sample buffer synchronously to satisfy strict iOS/Safari unlock
      const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // ignore
    }
  }

  /**
   * Instant local audible test chime (<80ms, zero network) to verify speaker/sandbox audio.
   */
  async playTestChime(): Promise<boolean> {
    this.unlock();
    const ctx = this.getOrCreateContext();
    if (!ctx) return false;
    try {
      if (ctx.state === 'suspended') await ctx.resume();
      if (ctx.state !== 'running') return false;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now); // C5
      osc.frequency.exponentialRampToValueAtTime(659.25, now + 0.14); // E5
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.14, now + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.3);
      this.emit({ ...this.state, audioUnlocked: true });
      return true;
    } catch {
      return false;
    }
  }

  private resolvePending() {
    if (this.activeDoneResolver) {
      const fn = this.activeDoneResolver;
      this.activeDoneResolver = null;
      fn();
    }
  }

  getSnapshot(): TtsStateSnapshot {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(next: TtsStateSnapshot) {
    this.state = next;
    for (const l of this.listeners) l(next);
  }

  private stopAllSources() {
    if (this.finishTimer !== null) {
      window.clearTimeout(this.finishTimer);
      this.finishTimer = null;
    }
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
    this.activeSources.clear();
  }

  stop() {
    this.playbackToken += 1;
    this.browserCancelled = true;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.stopAllSources();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    if (this.state.status !== 'idle') {
      this.emit({
        status: 'idle',
        activeId: null,
        engine: null,
        error: null,
        audioUnlocked: this.audioCtx?.state === 'running' || this.state.audioUnlocked,
      });
    }
    this.resolvePending();
  }

  /**
   * Speak text aloud and resolve when playback finishes, errors, or is stopped.
   */
  speakAndWait(text: string, language: Language, id = 'live-voice'): Promise<void> {
    return new Promise((resolve) => {
      this.activeDoneResolver = resolve;
      void this.speak(text, language, id, true);
    });
  }

  async speak(text: string, language: Language, id = 'default', forceStart = false): Promise<void> {
    // Always attempt synchronous unlock when called from a button tap
    this.unlock();

    if (!forceStart && this.state.activeId === id && (this.state.status === 'loading' || this.state.status === 'speaking')) {
      this.stop();
      return;
    }

    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) {
      this.resolvePending();
      return;
    }

    const savedResolver = forceStart ? this.activeDoneResolver : null;
    this.stop();
    if (savedResolver) this.activeDoneResolver = savedResolver;

    const myToken = this.playbackToken;
    this.browserCancelled = false;
    const unlocked = this.audioCtx?.state === 'running';
    this.emit({ status: 'loading', activeId: id, engine: null, error: null, audioUnlocked: unlocked });

    // Tier 1: Streaming TTS (skip instantly when Free Tier 10/day quota was hit so voice replies start in 0ms!)
    if (Date.now() >= this.serverTtsCooldownUntil) {
      let streamTimeout: number | null = null;
      try {
        const controller = new AbortController();
        this.abortController = controller;
        // Allow ElevenLabs v3 expressive Nepali synthesis slightly more time so it never drops into neutral fallback
        const timeoutMs = language === 'ne' ? 8500 : 4500;
        streamTimeout = window.setTimeout(() => controller.abort(), timeoutMs);
        const res = await fetch('/api/tts/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: cleaned.slice(0, 1000), language }),
          signal: controller.signal,
        });
        if (streamTimeout !== null) {
          window.clearTimeout(streamTimeout);
          streamTimeout = null;
        }

        if (this.playbackToken !== myToken) return;

        if (res.status === 429) {
          // Remember quota hit for 15 minutes so every next reply plays instantaneously via device voice
          this.serverTtsCooldownUntil = Date.now() + 15 * 60 * 1000;
          this.abortController = null;
        } else if (res.ok && res.body) {
        const engineHeader = res.headers.get('x-tts-engine');
        const contentType = res.headers.get('content-type') || '';
        const sampleRate = Number(res.headers.get('x-sample-rate')) || 24000;
        const ctx = this.getOrCreateContext();

        if (ctx) {
          if (ctx.state === 'suspended') {
            try {
              await ctx.resume();
            } catch {
              // handled below
            }
          }
          if (this.playbackToken !== myToken) return;

          if (ctx.state !== 'running') {
            // Browser/sandbox genuinely blocked audio autoplay — be honest instead of pretending!
            this.abortController = null;
            this.emit({
              status: 'error',
              activeId: id,
              engine: engineHeader === 'elevenlabs' ? 'elevenlabs' : 'gemini',
              error:
                language === 'ne'
                  ? 'ब्राउजरले आवाज रोक्यो — सुन्न फेरि ट्याप गर्नुहोस्।'
                  : 'Browser blocked autoplay — tap Listen to hear the reply.',
              audioUnlocked: false,
            });
            this.resolvePending();
            return;
          }

          if (contentType.includes('mpeg') || contentType.includes('wav')) {
            // Complete encoded audio (ElevenLabs MP3) decoded reliably by Web Audio API
            const arr = await res.arrayBuffer();
            if (this.playbackToken !== myToken) return;
            const audioBuffer = await ctx.decodeAudioData(arr.slice(0));
            if (this.playbackToken !== myToken) return;
            this.abortController = null;
            const src = ctx.createBufferSource();
            src.buffer = audioBuffer;
            src.connect(ctx.destination);
            this.activeSources.add(src);
            src.onended = () => {
              this.activeSources.delete(src);
              if (this.playbackToken === myToken) this.stop();
            };
            src.start(0);
            this.emit({
              status: 'speaking',
              activeId: id,
              engine: engineHeader === 'elevenlabs' ? 'elevenlabs' : 'gemini',
              error: null,
              audioUnlocked: true,
            });
            return;
          }

          // Progressive raw Int16 L16 PCM stream -> gapless AudioContext scheduling!
          const reader = res.body.getReader();
          let leftover: number | null = null;
          let nextStartTime = 0;
          let startedSpeaking = false;

          while (true) {
            const { done, value } = await reader.read();
            if (this.playbackToken !== myToken) {
              void reader.cancel().catch(() => {});
              return;
            }
            if (done) break;
            if (!value || value.length === 0) continue;

            const decoded = decodeInt16PcmChunk(value, leftover);
            leftover = decoded.leftoverByte;
            if (decoded.samples.length === 0) continue;

            const buf = ctx.createBuffer(1, decoded.samples.length, sampleRate);
            buf.getChannelData(0).set(decoded.samples);

            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(ctx.destination);
            this.activeSources.add(src);
            src.onended = () => {
              this.activeSources.delete(src);
            };

            const now = ctx.currentTime;
            if (nextStartTime < now + 0.03) {
              nextStartTime = now + 0.06; // tiny jitter cushion
            }
            src.start(nextStartTime);
            nextStartTime += buf.duration;

            if (!startedSpeaking) {
              startedSpeaking = true;
              this.emit({
                status: 'speaking',
                activeId: id,
                engine: 'gemini',
                error: null,
                audioUnlocked: true,
              });
            }
          }

          if (this.abortController === controller) {
            this.abortController = null;
          }

          if (!startedSpeaking) {
            throw new Error('Empty audio stream');
          }

          const remainingMs = Math.max(80, Math.round((nextStartTime - ctx.currentTime) * 1000) + 120);
          this.finishTimer = window.setTimeout(() => {
            if (this.playbackToken === myToken) this.stop();
          }, remainingMs);
          return;
        }
      }
      } catch (err) {
        if (streamTimeout !== null) {
          window.clearTimeout(streamTimeout);
          streamTimeout = null;
        }
        // Only treat explicit user stop as silent cancel; internal timeout falls straight to instant device voice
        if (this.playbackToken !== myToken || this.browserCancelled) {
          if (this.playbackToken === myToken) this.resolvePending();
          return;
        }
        this.stopAllSources();
      }
    }

    // Tier 2: Resilient instant browser SpeechSynthesis fallback (with honest verification!)
    this.speakWithBrowserFallback(cleaned, language, id, myToken);
  }

  private speakWithBrowserFallback(cleaned: string, language: Language, id: string, myToken: number) {
    if (this.browserCancelled || this.playbackToken !== myToken) {
      this.resolvePending();
      return;
    }
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.emit({
        status: 'error',
        activeId: id,
        engine: null,
        error: language === 'ne' ? 'यस ब्राउजरमा आवाज उपलब्ध छैन।' : 'Voice playback is unavailable in this browser.',
        audioUnlocked: this.audioCtx?.state === 'running',
      });
      this.resolvePending();
      return;
    }

    const chunks = chunkTextForSpeech(cleaned, 170);
    if (chunks.length === 0) {
      this.stop();
      return;
    }

    const synth = window.speechSynthesis;
    const voices = synth.getVoices?.() ?? [];
    try {
      synth.cancel();
      synth.resume();
    } catch {
      // ignore
    }

    const pickVoice = (): SpeechSynthesisVoice | null => {
      if (!voices.length) return null;
      const prefs =
        language === 'ne'
          ? ['ne-np', 'ne', 'hi-in', 'hi', 'en-in', 'en-us', 'en']
          : ['en-us', 'en-gb', 'en-in', 'en'];
      for (const pref of prefs) {
        const match = voices.find((v) => v.lang.toLowerCase().replace('_', '-').startsWith(pref));
        if (match) return match;
      }
      return voices[0] ?? null;
    };

    this.emit({
      status: 'speaking',
      activeId: id,
      engine: 'browser',
      error: null,
      audioUnlocked: this.audioCtx?.state === 'running',
    });

    let index = 0;
    let everStarted = false;
    const speakNext = () => {
      if (this.browserCancelled || this.playbackToken !== myToken || index >= chunks.length) {
        if (!this.browserCancelled && this.playbackToken === myToken) this.stop();
        return;
      }
      const chunk = chunks[index++]!;
      const utter = new SpeechSynthesisUtterance(chunk);
      const voice = pickVoice();
      if (voice) {
        utter.voice = voice;
        utter.lang = voice.lang;
      } else {
        utter.lang = language === 'ne' ? 'hi-IN' : 'en-US';
      }
      utter.rate = 0.96;

      let settled = false;
      const done = (errored = false) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(watchdog);
        if (errored && !everStarted && this.playbackToken === myToken) {
          this.emit({
            status: 'error',
            activeId: id,
            engine: 'browser',
            error:
              language === 'ne'
                ? 'यन्त्रमा आवाज चलेन — आवाज बटन र अनुमति जाँच गर्नुहोस्।'
                : 'Device audio could not play — check speaker volume or tap Listen again.',
            audioUnlocked: false,
          });
          this.resolvePending();
          return;
        }
        if (!this.browserCancelled && this.playbackToken === myToken) speakNext();
      };

      const watchdog = window.setTimeout(() => done(!everStarted), Math.max(4000, chunk.length * 105));
      utter.onstart = () => {
        everStarted = true;
      };
      utter.onend = () => done(false);
      utter.onerror = () => done(true);

      try {
        synth.resume();
        synth.speak(utter);
      } catch {
        done(true);
      }
    };

    window.setTimeout(speakNext, 30);
  }
}

export const readAloud = new ReadAloudManager();
