import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  Check,
  ChevronRight,
  ClipboardList,
  Loader2,
  MessageCircle,
  Mic,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  Volume2,
} from 'lucide-react';
import { useHealth } from '../context/HealthContext';
import { formatTimeDisplay } from '../lib/time';
import { formatMoney } from '../lib/insurance';
import {
  buildFullPatientContext,
  buildOfflineFallbackAnswer,
  chunksToSourceLabels,
  retrieveRagContext,
} from '../lib/rag';
import { detectEmergencyRedFlags, evaluateEcosystemSafety } from '../lib/safetyGuard';
import { readAloud } from '../lib/tts';
import {
  getSpeechRecognitionCtor,
  hasMediaRecorderMic,
  startLiveHandsFreeSession,
  type LiveHandsFreeSession,
} from '../lib/voiceInput';
import {
  buildDoctorWhatsappUrl,
  buildEscalationMessage,
  normalizeWhatsappNumber,
} from '../lib/whatsapp';
import { SpeakButton } from '../components/SpeakButton';

type ReplyType = 'answered' | 'clarify' | 'escalate' | 'emergency';

interface HomeVoiceReply {
  question: string;
  replyType: ReplyType;
  answered: boolean;
  text: string;
  reason?: string;
  doctorMessageDraft?: string;
  suggestedDoctorQuestions?: string[];
  sources: string[];
  offlineFallback?: boolean;
  emergency?: boolean;
  hotlines?: string[];
  fromCamera?: boolean;
  sentViaWa?: boolean;
}

interface VisitSummaryResult {
  summary: string;
  diagnosis: string;
  advice: string[];
  followUpDate: string;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read audio'));
    reader.readAsDataURL(blob);
  });
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function TodayView() {
  const {
    state,
    language,
    todaySlots,
    billEvaluations,
    logDose,
    setActiveTab,
    openQrModal,
    addChatMessage,
    addDoctorConversation,
    addVisitNote,
    notify,
  } = useHealth();

  // Live Voice + Camera state
  const [voicePhase, setVoicePhase] = useState<'idle' | 'listening' | 'hearing' | 'thinking' | 'speaking'>('idle');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [reply, setReply] = useState<HomeVoiceReply | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [quickText, setQuickText] = useState('');
  const [sendingWa, setSendingWa] = useState(false);
  const [safetyExpanded, setSafetyExpanded] = useState(false);

  // WhatsApp connection state
  const [waConnected, setWaConnected] = useState(false);

  // Doctor Visit Recorder state
  const [visitRecording, setVisitRecording] = useState(false);
  const [visitSeconds, setVisitSeconds] = useState(0);
  const [visitTranscript, setVisitTranscript] = useState('');
  const [visitSummarizing, setVisitSummarizing] = useState(false);
  const [visitSummary, setVisitSummary] = useState<VisitSummaryResult | null>(null);
  const [visitError, setVisitError] = useState<string | null>(null);

  const [liveModeActive, setLiveModeActive] = useState(false);
  const liveSessionRef = useRef<LiveHandsFreeSession | null>(null);
  const liveModeActiveRef = useRef(false);
  const askQuestionRef = useRef<(q: string, source?: 'voice' | 'text') => Promise<void>>(async () => {});
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);

  // Visit recorder refs
  const visitRecognitionRef = useRef<any>(null);
  const visitMediaRecorderRef = useRef<MediaRecorder | null>(null);
  const visitMicStreamRef = useRef<MediaStream | null>(null);
  const visitAudioChunksRef = useRef<BlobPart[]>([]);
  const visitTranscriptRef = useRef('');
  const visitActiveRef = useRef(false);

  const safetyReport = useMemo(
    () => evaluateEcosystemSafety(state, billEvaluations),
    [state, billEvaluations],
  );

  const takenCount = todaySlots.filter((s) => s.event?.status === 'taken').length;
  const totalSlots = todaySlots.length;
  const nextSlot = todaySlots.find((s) => !s.event) ?? null;

  const flaggedLabs = state.labReports.filter((r) => r.status !== 'normal');
  const flaggedBills = state.bills.filter((b) => {
    const ev = billEvaluations.get(b.id);
    return ev && !ev.claimReady;
  });

  const usedAnnual =
    state.policy.priorUsedAnnual +
    state.bills.reduce((acc, b) => acc + (billEvaluations.get(b.id)?.policyPays ?? 0), 0);
  const remainingAnnual = Math.max(0, state.policy.annualLimit - usedAnnual);
  const compactPolicy =
    remainingAnnual >= 1000
      ? `Rs. ${(remainingAnnual / 1000).toFixed(remainingAnnual % 1000 === 0 ? 0 : 1)}k`
      : formatMoney(remainingAnnual, state.policy.currency);

  const savedDoctorName = state.profile.doctorName || 'Doctor';
  const savedDoctorPhone = (state.profile.doctorWhatsapp || '').trim();
  const hasSavedDoctorPhone = Boolean(normalizeWhatsappNumber(savedDoctorPhone));

  // Poll WhatsApp status softly on mount
  useEffect(() => {
    let active = true;
    fetch('/api/whatsapp/status')
      .then((r) => r.json())
      .then((d) => {
        if (active) setWaConnected(d?.status === 'connected');
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Manage live camera stream lifecycle
  useEffect(() => {
    if (!cameraOn) {
      if (cameraStreamRef.current) {
        cameraStreamRef.current.getTracks().forEach((t) => t.stop());
        cameraStreamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      return;
    }

    let cancelled = false;
    setCameraError(null);

    async function openCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          language === 'ne'
            ? 'यस ब्राउजरमा क्यामेरा उपलब्ध छैन।'
            : 'Camera is not available in this browser.',
        );
        setCameraOn(false);
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: cameraFacing }, width: { ideal: 1280 }, height: { ideal: 960 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        cameraStreamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch {
        setCameraError(
          language === 'ne'
            ? 'क्यामेरा अनुमति बन्द छ। ब्राउजरमा अनुमति दिनुहोस्।'
            : 'Camera permission was blocked. Allow camera access and try again.',
        );
        setCameraOn(false);
      }
    }

    void openCamera();

    return () => {
      cancelled = true;
      if (cameraStreamRef.current) {
        cameraStreamRef.current.getTracks().forEach((t) => t.stop());
        cameraStreamRef.current = null;
      }
    };
  }, [cameraOn, cameraFacing, language]);

  // Elapsed timer for doctor visit recording
  useEffect(() => {
    if (!visitRecording) {
      setVisitSeconds(0);
      return;
    }
    const timer = window.setInterval(() => {
      setVisitSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [visitRecording]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      liveModeActiveRef.current = false;
      liveSessionRef.current?.stop();
      liveSessionRef.current = null;
      visitActiveRef.current = false;
      try {
        visitRecognitionRef.current?.abort();
      } catch {
        // ignore
      }
      if (visitMediaRecorderRef.current && visitMediaRecorderRef.current.state === 'recording') {
        try {
          visitMediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      visitMicStreamRef.current?.getTracks().forEach((t) => t.stop());
      cameraStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  function captureCurrentFrame(): string | null {
    const video = videoRef.current;
    if (!cameraOn || !video || video.videoWidth === 0 || video.videoHeight === 0) return null;
    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  }

  async function askQuestion(rawQuestion: string, source: 'voice' | 'text' = 'voice') {
    readAloud.unlock();
    const q = rawQuestion.trim();
    const frame = captureCurrentFrame();
    if (!q && !frame) return;

    const displayQuestion = q || (language === 'ne' ? 'यो के हो?' : 'What is this?');
    setVoiceError(null);
    setLiveTranscript(displayQuestion);

    // Tier 0: Emergency Red-Flag Shield (<1ms)
    if (q) {
      const emergency = detectEmergencyRedFlags(q);
      if (emergency.isEmergency) {
        const msg =
          language === 'ne'
            ? `${emergency.titleNe}: ${emergency.guidanceNe} (${emergency.hotlines.join(' · ')})`
            : `${emergency.titleEn}: ${emergency.guidanceEn} (${emergency.hotlines.join(' · ')})`;
        addChatMessage({ role: 'user', text: displayQuestion, source });
        addChatMessage({
          role: 'assistant',
          text: msg,
          source,
          replyType: 'emergency',
          answered: false,
          confidence: 'low',
          reason: emergency.titleEn,
          doctorMessageDraft: `URGENT: Patient reported "${q.slice(0, 200)}". Emergency warning shown immediately.`,
          originalQuestion: q,
        });
        setReply({
          question: q,
          replyType: 'emergency',
          answered: false,
          text: msg,
          reason: emergency.titleEn,
          doctorMessageDraft: `URGENT: Patient reported "${q.slice(0, 200)}". Emergency warning shown immediately.`,
          sources: ['Emergency Safety Guard'],
          emergency: true,
          hotlines: emergency.hotlines,
        });
        setVoicePhase('speaking');
        await readAloud.speak(msg, language, 'home-voice-reply', true);
        if (liveModeActiveRef.current && liveSessionRef.current) {
          setLiveTranscript('');
          setVoicePhase('listening');
          liveSessionRef.current.resume();
        } else {
          setVoicePhase('idle');
        }
        return;
      }
    }

    setVoicePhase('thinking');
    addChatMessage({
      role: 'user',
      text: frame ? `[Live camera] ${displayQuestion}` : displayQuestion,
      source,
    });

    try {
      const ragChunks = retrieveRagContext(state, q || 'medicine schedule allergy', 6);
      const summaryContext = buildFullPatientContext(state, billEvaluations, todaySlots);
      const sources = chunksToSourceLabels(ragChunks);

      let data: any;
      if (frame) {
        const res = await fetch('/api/ai/camera-ask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            imageData: frame,
            mimeType: 'image/jpeg',
            question: q,
            language,
            ragContext: summaryContext,
            context: {
              allergies: state.allergies.map((a) => a.substance),
              medicines: state.medicines
                .filter((m) => m.status !== 'stopped')
                .map((m) => `${m.brand || m.genericName}${m.strength ? ` ${m.strength}` : ''}`.trim()),
            },
          }),
        });
        data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not inspect the live camera frame.');
      } else {
        const res = await fetch('/api/ai/assistant', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: q,
            language,
            summaryContext,
            history: state.chatMessages.slice(-8).map((m) => ({ role: m.role, text: m.text })),
          }),
        });
        data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not reach assistant.');
      }

      const replyText = String((frame ? data.answer : data.reply) || '').trim();
      const rawType = data.emergency
        ? 'emergency'
        : data.replyType === 'escalate'
          ? 'escalate'
          : data.replyType === 'clarify'
            ? 'clarify'
            : data.replyType === 'answered'
              ? 'answered'
              : data.answered === false
                ? 'escalate'
                : 'answered';
      const replyType: ReplyType = rawType;
      const shouldEscalate = replyType === 'escalate';
      const suggestedDoctorQuestions =
        shouldEscalate && Array.isArray(data.suggestedDoctorQuestions)
          ? data.suggestedDoctorQuestions.map(String).filter(Boolean).slice(0, 3)
          : undefined;

      addChatMessage({
        role: 'assistant',
        text: replyText,
        source,
        replyType,
        answered: !shouldEscalate && replyType !== 'emergency',
        confidence: shouldEscalate ? 'low' : 'high',
        reason: shouldEscalate ? data.reason : undefined,
        doctorMessageDraft: shouldEscalate ? data.doctorMessageDraft : undefined,
        suggestedDoctorQuestions,
        originalQuestion: displayQuestion,
      });

      setReply({
        question: displayQuestion,
        replyType,
        answered: !shouldEscalate && replyType !== 'emergency',
        text: replyText,
        reason: shouldEscalate ? data.reason : undefined,
        doctorMessageDraft: shouldEscalate ? data.doctorMessageDraft : undefined,
        suggestedDoctorQuestions,
        sources:
          replyType === 'answered'
            ? Array.isArray(data.matchedSources) && data.matchedSources.length > 0
              ? data.matchedSources
              : sources
            : [],
        emergency: replyType === 'emergency',
        hotlines: Array.isArray(data.hotlines) ? data.hotlines.map(String) : undefined,
        fromCamera: Boolean(frame),
      });

      if (replyText) {
        setVoicePhase('speaking');
        await readAloud.speak(replyText, language, 'home-voice-reply', true);
      }

      // Hands-free loop: automatically resume listening for the next question!
      if (liveModeActiveRef.current && liveSessionRef.current) {
        setLiveTranscript('');
        setVoicePhase('listening');
        liveSessionRef.current.resume();
      } else {
        setVoicePhase('idle');
      }
    } catch {
      const fallback = buildOfflineFallbackAnswer(displayQuestion, state, language, billEvaluations);
      const replyType: ReplyType = fallback.answered ? 'answered' : 'clarify';
      addChatMessage({
        role: 'assistant',
        text: fallback.reply,
        source,
        replyType,
        answered: true,
        confidence: fallback.confidence,
        originalQuestion: displayQuestion,
      });
      setReply({
        question: displayQuestion,
        replyType,
        answered: true,
        text: fallback.reply,
        sources: fallback.sources,
        offlineFallback: true,
        fromCamera: Boolean(frame),
      });
      setVoicePhase('speaking');
      await readAloud.speak(fallback.reply, language, 'home-voice-reply', true);
      if (liveModeActiveRef.current && liveSessionRef.current) {
        setLiveTranscript('');
        setVoicePhase('listening');
        liveSessionRef.current.resume();
      } else {
        setVoicePhase('idle');
      }
    }
  }

  askQuestionRef.current = askQuestion;

  function endLiveConversation() {
    liveModeActiveRef.current = false;
    setLiveModeActive(false);
    readAloud.stop();
    liveSessionRef.current?.stop();
    liveSessionRef.current = null;
    setVoicePhase('idle');
  }

  function startLiveConversation() {
    readAloud.unlock();
    setVoiceError(null);
    setLiveTranscript('');
    liveModeActiveRef.current = true;
    setLiveModeActive(true);
    setVoicePhase('listening');

    liveSessionRef.current?.stop();
    liveSessionRef.current = startLiveHandsFreeSession(language, {
      onInterim: (txt) => setLiveTranscript(txt),
      onPhase: (phase) => {
        if (phase === 'transcribing') setVoicePhase('hearing');
        else if (phase === 'listening' && liveModeActiveRef.current) setVoicePhase('listening');
      },
      onTurnComplete: (spoken) => {
        if (!liveModeActiveRef.current) return;
        if (spoken.trim()) {
          void askQuestionRef.current(spoken.trim(), 'voice');
        } else {
          liveSessionRef.current?.resume();
        }
      },
      onError: (msg) => {
        liveModeActiveRef.current = false;
        setLiveModeActive(false);
        liveSessionRef.current = null;
        setVoicePhase('idle');
        setVoiceError(msg);
      },
    });
  }

  function handleOrbTap() {
    readAloud.unlock();
    if (visitRecording) {
      void stopAndSummarizeVisit();
      return;
    }
    // Barge-in while AI is speaking: interrupt and listen right away
    if (voicePhase === 'speaking') {
      readAloud.stop();
      if (liveModeActiveRef.current && liveSessionRef.current) {
        setLiveTranscript('');
        setVoicePhase('listening');
        liveSessionRef.current.resume();
      } else {
        setVoicePhase('idle');
      }
      return;
    }
    if (liveModeActiveRef.current) {
      endLiveConversation();
      return;
    }
    if (voicePhase === 'hearing' || voicePhase === 'thinking') return;
    startLiveConversation();
  }

  // ---- Doctor Visit Recorder (continuous SpeechRecognition OR MediaRecorder fallback) ----
  async function startVisitRecording() {
    readAloud.unlock();
    if (liveModeActiveRef.current) {
      endLiveConversation();
    }
    setVisitError(null);
    setVisitSummary(null);
    setVisitTranscript('');
    visitTranscriptRef.current = '';
    visitAudioChunksRef.current = [];
    visitActiveRef.current = true;

    const SpeechCtor = getSpeechRecognitionCtor();
    if (SpeechCtor) {
      try {
        const rec = new SpeechCtor();
        rec.lang = language === 'ne' ? 'ne-NP' : 'en-US';
        rec.continuous = true;
        rec.interimResults = true;
        rec.maxAlternatives = 1;

        let committed = '';
        rec.onresult = (event: any) => {
          let interim = '';
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const res = event.results[i];
            const txt = res?.[0]?.transcript || '';
            if (res?.isFinal) committed += `${txt} `;
            else interim += txt;
          }
          const combined = (committed + interim).trim();
          visitTranscriptRef.current = combined;
          setVisitTranscript(combined);
        };
        rec.onerror = (event: any) => {
          const err = event?.error || '';
          if (err === 'not-allowed' || err === 'service-not-allowed') {
            visitActiveRef.current = false;
            setVisitRecording(false);
            setVisitError(
              language === 'ne'
                ? 'माइक्रोफोन अनुमति बन्द छ।'
                : 'Microphone permission was blocked.',
            );
          } else if (err === 'network' || err === 'language-not-supported') {
            // Switch seamlessly to MediaRecorder
            visitRecognitionRef.current = null;
            void startVisitMediaRecorder();
          }
        };
        rec.onend = () => {
          if (visitActiveRef.current && visitRecognitionRef.current === rec) {
            try {
              rec.start();
            } catch {
              // ignore restart race
            }
          }
        };
        visitRecognitionRef.current = rec;
        rec.start();
        setVisitRecording(true);
        return;
      } catch {
        // fall through to MediaRecorder
      }
    }

    await startVisitMediaRecorder();
  }

  async function startVisitMediaRecorder() {
    if (!hasMediaRecorderMic()) {
      visitActiveRef.current = false;
      setVisitRecording(false);
      setVisitError(
        language === 'ne'
          ? 'यस ब्राउजरमा अडियो रेकर्डिङ उपलब्ध छैन।'
          : 'Audio recording is not available in this browser.',
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      visitMicStreamRef.current = stream;
      const preferredMime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) =>
        MediaRecorder.isTypeSupported?.(m),
      );
      const mr = preferredMime ? new MediaRecorder(stream, { mimeType: preferredMime }) : new MediaRecorder(stream);
      visitMediaRecorderRef.current = mr;
      visitAudioChunksRef.current = [];
      mr.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) visitAudioChunksRef.current.push(ev.data);
      };
      mr.start(1000);
      setVisitRecording(true);
    } catch {
      visitActiveRef.current = false;
      setVisitRecording(false);
      setVisitError(
        language === 'ne'
          ? 'माइक्रोफोन सुरु गर्न सकिएन।'
          : 'Could not access microphone for visit recording.',
      );
    }
  }

  async function stopAndSummarizeVisit() {
    visitActiveRef.current = false;
    setVisitRecording(false);
    setVisitSummarizing(true);
    setVisitError(null);

    try {
      let finalTranscript = visitTranscriptRef.current.trim();

      if (visitRecognitionRef.current) {
        try {
          visitRecognitionRef.current.onend = null;
          visitRecognitionRef.current.stop();
        } catch {
          // ignore
        }
        visitRecognitionRef.current = null;
      }

      if (visitMediaRecorderRef.current) {
        const mr = visitMediaRecorderRef.current;
        visitMediaRecorderRef.current = null;
        if (mr.state === 'recording') {
          await new Promise<void>((resolve) => {
            mr.onstop = () => resolve();
            try {
              mr.stop();
            } catch {
              resolve();
            }
          });
        }
        const mime = mr.mimeType || 'audio/webm';
        visitMicStreamRef.current?.getTracks().forEach((t) => t.stop());
        visitMicStreamRef.current = null;

        if (!finalTranscript && visitAudioChunksRef.current.length > 0) {
          const blob = new Blob(visitAudioChunksRef.current, { type: mime });
          const dataUrl = await blobToDataUrl(blob);
          const trRes = await fetch('/api/voice/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ audioData: dataUrl, mimeType: mime, language }),
          });
          const trData = await trRes.json();
          if (trRes.ok && trData.text) {
            finalTranscript = String(trData.text).trim();
            setVisitTranscript(finalTranscript);
          }
        }
      }

      if (!finalTranscript || finalTranscript.length < 10) {
        setVisitError(
          language === 'ne'
            ? 'कुराकानी धेरै छोटो भयो। अलिकति लामो रेकर्ड गर्नुहोस्।'
            : 'Recording was too short to summarize. Speak a little longer and try again.',
        );
        return;
      }

      const res = await fetch('/api/visit/summarize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript: finalTranscript, language }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not summarize visit.');

      const summaryObj: VisitSummaryResult = {
        summary: String(data.summary || '').trim(),
        diagnosis: String(data.diagnosis || 'Doctor consultation').trim(),
        advice: Array.isArray(data.advice) ? data.advice.map(String).filter(Boolean) : [],
        followUpDate: String(data.followUpDate || '').trim(),
      };
      setVisitSummary(summaryObj);

      addVisitNote({
        doctorName: savedDoctorName,
        diagnosis: summaryObj.diagnosis,
        advice: summaryObj.advice,
        followUpDate: summaryObj.followUpDate,
      });

      addDoctorConversation({
        doctorName: savedDoctorName,
        doctorWhatsapp: savedDoctorPhone,
        question:
          language === 'ne'
            ? `डाक्टर भेटघाट रेकर्ड (${new Date().toLocaleDateString()})`
            : `Recorded visit (${new Date().toLocaleDateString()})`,
        messageSent: finalTranscript.slice(0, 1200),
        channel: 'note',
      });

      if (summaryObj.summary) {
        void readAloud.speak(summaryObj.summary, language, 'visit-summary', true);
      }
    } catch (err) {
      setVisitError(err instanceof Error ? err.message : 'Could not summarize visit.');
    } finally {
      setVisitSummarizing(false);
    }
  }

  async function handleSendDoctorWhatsapp(item: HomeVoiceReply, overrideQuestion?: string) {
    if (!hasSavedDoctorPhone) {
      openQrModal('whatsapp');
      return;
    }

    const questionText = (overrideQuestion || item.question).trim();
    const waText = buildEscalationMessage({
      language,
      patientName: state.profile.fullName,
      patientId: state.profile.patientId,
      bloodGroup: state.profile.bloodGroup,
      allergies: state.allergies.map((a) => a.substance),
      medicines: state.medicines
        .filter((m) => m.status !== 'stopped')
        .map((m) => `${m.brand || m.genericName}${m.strength ? ` ${m.strength}` : ''}`.trim()),
      question: questionText,
      aiReason: item.reason,
      draftFromAi: overrideQuestion ? undefined : item.doctorMessageDraft,
    });

    setSendingWa(true);
    try {
      const res = await fetch('/api/whatsapp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: savedDoctorPhone, text: waText }),
      });
      const data = await res.json();

      if (res.ok && data.ok) {
        setWaConnected(true);
        addDoctorConversation({
          doctorName: savedDoctorName,
          doctorWhatsapp: savedDoctorPhone,
          question: questionText,
          messageSent: waText,
          channel: 'whatsapp',
        });
        setReply((prev) => (prev ? { ...prev, sentViaWa: true } : prev));
        notify(
          language === 'ne'
            ? `${savedDoctorName} लाई WhatsApp पठाइयो`
            : `Sent to ${savedDoctorName} on WhatsApp`,
        );
        return;
      }

      // Not linked yet (409) — open wa.me cleanly or show Connect modal
      const url = data.fallbackUrl || buildDoctorWhatsappUrl(savedDoctorPhone, waText);
      addDoctorConversation({
        doctorName: savedDoctorName,
        doctorWhatsapp: savedDoctorPhone,
        question: questionText,
        messageSent: waText,
        channel: 'whatsapp',
      });
      if (url) {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        openQrModal('whatsapp');
      }
    } catch {
      const url = buildDoctorWhatsappUrl(savedDoctorPhone, waText);
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
      else openQrModal('whatsapp');
    } finally {
      setSendingWa(false);
    }
  }

  function handleQuickTextSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!quickText.trim() && !cameraOn) return;
    const text = quickText;
    setQuickText('');
    void askQuestion(text, 'text');
  }

  return (
    <div className="bg-[#f5f5f7]">
      {/* Gemini Live-Style Unified Camera + Voice + Visit Recorder Hero */}
      <section className="bg-white px-4 pb-8 pt-6 sm:px-6 sm:pb-12 sm:pt-10">
        <div className="mx-auto max-w-[760px] text-center">
          <div className="flex flex-wrap items-center justify-center gap-2 text-[13px]">
            <span className="font-medium text-[#707070]">{state.profile.fullName}</span>
            {state.allergies.length > 0 && (
              <span className="font-medium text-[#b64400]">
                · {language === 'ne' ? 'एलर्जी:' : 'Allergy:'}{' '}
                {state.allergies.map((a) => a.substance).join(', ')}
              </span>
            )}
          </div>

          {/* Unified Stage: Live Camera Feed OR Breathing Voice Orb */}
          <div className="mt-5 flex justify-center">
            {cameraOn ? (
              <div className="relative w-full max-w-[520px] overflow-hidden rounded-[28px] bg-[#1d1d1f]">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="aspect-[4/3] w-full object-cover"
                />
                <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1 text-[12px] font-medium text-white backdrop-blur-sm">
                  <span className="h-2 w-2 rounded-full bg-[#34c759]" />
                  {language === 'ne' ? 'लाइभ क्यामेरा' : 'Live camera'}
                </div>
                <button
                  type="button"
                  onClick={() => setCameraFacing((f) => (f === 'environment' ? 'user' : 'environment'))}
                  aria-label="Flip camera"
                  className="absolute right-3 top-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm hover:bg-black/75"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                </button>
                <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
                  <span className="rounded-full bg-black/55 px-3.5 py-1 text-[12px] text-white backdrop-blur-sm">
                    {liveModeActive && voicePhase === 'listening'
                      ? language === 'ne' ? 'लाइभ सुन्दैछु — बोल्न सक्नुहुन्छ' : 'Live · just speak naturally'
                      : voicePhase === 'thinking'
                        ? language === 'ne' ? 'औषधि हेर्दैछु…' : 'Looking at camera…'
                        : language === 'ne' ? 'औषधि देखाएर बोल्नुहोस्' : 'Hold medicine up and speak'}
                  </span>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleOrbTap}
                aria-label={
                  visitRecording
                    ? 'Stop and summarize doctor visit'
                    : voicePhase === 'listening'
                      ? 'Send spoken question'
                      : voicePhase === 'speaking'
                        ? 'Stop speaking'
                        : 'Tap to talk'
                }
                className={`relative flex h-28 w-28 items-center justify-center rounded-full transition-all duration-300 sm:h-32 sm:w-32 ${
                  visitRecording
                    ? 'bg-[#b64400] text-white ring-[12px] ring-[#b64400]/15'
                    : voicePhase === 'listening'
                      ? 'bg-[#0071e3] text-white ring-[12px] ring-[#0071e3]/15'
                      : voicePhase === 'hearing' || voicePhase === 'thinking' || visitSummarizing
                        ? 'bg-[#1d1d1f] text-white ring-[10px] ring-[#1d1d1f]/10'
                        : voicePhase === 'speaking'
                          ? 'bg-[#15803d] text-white ring-[12px] ring-[#15803d]/15'
                          : 'bg-[#f5f5f7] text-[#1d1d1f] hover:bg-[#e6e6e8]'
                }`}
              >
                {visitRecording ? (
                  <Square className="h-8 w-8 fill-current" aria-hidden="true" />
                ) : voicePhase === 'hearing' || voicePhase === 'thinking' || visitSummarizing ? (
                  <Loader2 className="h-10 w-10 animate-spin" aria-hidden="true" />
                ) : voicePhase === 'speaking' ? (
                  <Volume2 className="h-10 w-10" aria-hidden="true" />
                ) : (
                  <Mic className="h-10 w-10" aria-hidden="true" />
                )}
              </button>
            )}
          </div>

          <h1 className="mt-5 text-[28px] font-semibold leading-[1.12] tracking-[-0.015em] text-[#1d1d1f] sm:text-[34px]">
            {visitRecording
              ? language === 'ne'
                ? `डाक्टर भेटघाट रेकर्डिङ… ${formatDuration(visitSeconds)}`
                : `Recording visit… ${formatDuration(visitSeconds)}`
              : visitSummarizing
                ? language === 'ne' ? 'सारांश बनाउँदैछु…' : 'Summarizing visit…'
                : voicePhase === 'listening'
                  ? language === 'ne' ? 'सुन्दैछु… सिधै बोल्नुहोस्' : 'Listening… just speak'
                  : voicePhase === 'hearing'
                    ? language === 'ne' ? 'बुझ्दैछु…' : 'Hearing you…'
                    : voicePhase === 'thinking'
                      ? cameraOn
                        ? language === 'ne' ? 'क्यामेरा र फाइल हेर्दैछु…' : 'Checking camera & records…'
                        : language === 'ne' ? 'तपाईंको सबै रेकर्ड हेर्दैछु…' : 'Checking your records…'
                      : voicePhase === 'speaking'
                        ? language === 'ne' ? 'बोल्दैछु… रोक्न ट्याप गर्नुहोस्' : 'Speaking… tap to interrupt'
                        : cameraOn
                          ? language === 'ne' ? 'लाइभ क्यामेरा तयार छ' : 'Show it and talk live'
                          : language === 'ne' ? 'लाइभ कुरा गर्न ट्याप गर्नुहोस्' : 'Start live voice'}
          </h1>

          <p className="mx-auto mt-1.5 max-w-[460px] text-[14px] text-[#707070] sm:text-[15px]">
            {visitRecording
              ? visitTranscript
                ? `“${visitTranscript.slice(-140)}”`
                : language === 'ne'
                  ? 'डाक्टरसँगको कुराकानी चुपचाप रेकर्ड हुँदैछ। सकिएपछि रोक्नुहोस् थिच्नुहोस्।'
                  : 'Recording your consultation quietly. Tap Stop & summarize when done.'
              : liveTranscript
                ? `“${liveTranscript}”`
                : liveModeActive
                  ? language === 'ne'
                    ? 'बोल्न रोक्दा आफैं पठाइन्छ र उत्तर आएपछि फेरि सुन्छ।'
                    : 'Auto-sends when you pause, then keeps listening hands-free.'
                  : language === 'ne'
                    ? 'एकपटक ट्याप गर्नुहोस् — बोल्न रोकेपछि AI आफैं बुझेर जवाफ दिन्छ।'
                    : 'Tap once and speak freely. Auto-detects when you finish and keeps listening.'}
          </p>

          {/* Unified Gemini Live Control Pill Row */}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                readAloud.unlock();
                setCameraOn((v) => !v);
              }}
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-full px-4 text-[14px] font-medium transition-colors ${
                cameraOn
                  ? 'bg-[#1d1d1f] text-white hover:bg-[#333336]'
                  : 'border border-[#d6d6d6] bg-white text-[#1d1d1f] hover:border-[#1d1d1f]'
              }`}
            >
              {cameraOn ? (
                <CameraOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Camera className="h-4 w-4" aria-hidden="true" />
              )}
              {cameraOn
                ? language === 'ne' ? 'क्यामेरा बन्द' : 'Camera off'
                : language === 'ne' ? 'क्यामेरा खोल्नुहोस्' : 'Camera'}
            </button>

            <button
              type="button"
              onClick={handleOrbTap}
              disabled={voicePhase === 'hearing' || voicePhase === 'thinking' || visitSummarizing}
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-full px-5 text-[14px] font-medium text-white transition-colors disabled:opacity-60 ${
                liveModeActive
                  ? voicePhase === 'speaking'
                    ? 'bg-[#15803d]'
                    : 'bg-[#1d1d1f] hover:bg-[#333336]'
                  : 'bg-[#0071e3] hover:bg-[#0066cc]'
              }`}
            >
              {liveModeActive ? (
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              ) : (
                <Mic className="h-4 w-4" aria-hidden="true" />
              )}
              {liveModeActive
                ? voicePhase === 'speaking'
                  ? language === 'ne' ? 'रोकेर बोल्नुहोस्' : 'Interrupt'
                  : language === 'ne' ? 'लाइभ बन्द' : 'End live'
                : language === 'ne' ? 'लाइभ बोल्नुहोस्' : 'Live voice'}
            </button>

            <button
              type="button"
              onClick={() => {
                if (visitRecording) {
                  void stopAndSummarizeVisit();
                } else {
                  void startVisitRecording();
                }
              }}
              disabled={visitSummarizing}
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-full px-4 text-[14px] font-medium transition-colors disabled:opacity-60 ${
                visitRecording
                  ? 'bg-[#b64400] text-white hover:opacity-90'
                  : 'border border-[#d6d6d6] bg-white text-[#1d1d1f] hover:border-[#1d1d1f]'
              }`}
            >
              {visitRecording ? (
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              ) : (
                <ClipboardList className="h-4 w-4" aria-hidden="true" />
              )}
              {visitRecording
                ? language === 'ne' ? 'रोकेर सारांश बनाउनुहोस्' : 'Stop & summarize'
                : language === 'ne' ? 'भेटघाट रेकर्ड' : 'Record visit'}
            </button>
          </div>

          {/* Optional inline question bar when Live Camera is ON (silent/quiet use) */}
          {cameraOn && (
            <form onSubmit={handleQuickTextSubmit} className="mx-auto mt-4 flex max-w-[460px] items-center gap-2">
              <input
                value={quickText}
                onChange={(e) => setQuickText(e.target.value)}
                placeholder={
                  language === 'ne'
                    ? 'अथवा यहाँ लेखेर सोध्नुहोस्…'
                    : 'Or type a quick question about what is shown…'
                }
                className="flex-1 rounded-full border border-[#d6d6d6] bg-[#fafafc] px-4 py-2 text-[14px] text-[#1d1d1f] focus:border-[#0071e3] focus:bg-white focus:outline-none"
              />
              <button
                type="submit"
                disabled={voicePhase === 'thinking'}
                aria-label="Ask about camera view"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0071e3] text-white hover:bg-[#0066cc] disabled:opacity-50"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
              </button>
            </form>
          )}

          {(voiceError || cameraError || visitError) && (
            <p role="alert" className="mx-auto mt-3 max-w-[460px] text-[13px] font-medium text-[#b64400]">
              {voiceError || cameraError || visitError}
            </p>
          )}

          {/* Visit Summary Card */}
          {visitSummary && (
            <div className="mx-auto mt-6 max-w-[600px] rounded-[24px] border border-[#e6e6e8] bg-[#f5f5f7] p-5 text-left">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-semibold text-[#15803d]">
                    {language === 'ne' ? 'भेटघाटको सारांश सुरक्षित भयो' : 'Visit summary saved to Reports'}
                  </p>
                  <p className="mt-1 text-[15px] font-semibold text-[#1d1d1f]">{visitSummary.diagnosis}</p>
                  {visitSummary.summary && (
                    <p className="mt-1 text-[14px] leading-[1.5] text-[#1d1d1f]">{visitSummary.summary}</p>
                  )}
                  {visitSummary.advice.length > 0 && (
                    <ul className="mt-2.5 space-y-1 text-[13px] text-[#1d1d1f]">
                      {visitSummary.advice.map((tip) => (
                        <li key={tip} className="flex items-start gap-2">
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#0071e3]" />
                          <span>{tip}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {visitSummary.followUpDate && (
                    <p className="mt-2 text-[12px] text-[#707070]">
                      {language === 'ne' ? 'अर्को जाँच:' : 'Follow-up:'} {visitSummary.followUpDate}
                    </p>
                  )}
                </div>
                <SpeakButton
                  id="visit-summary"
                  text={visitSummary.summary || visitSummary.diagnosis}
                  language={language}
                  label={language === 'ne' ? 'सुन्नुहोस्' : 'Listen'}
                  compact
                />
              </div>
            </div>
          )}

          {/* Instant Spoken Reply Card — Escalates ONLY for genuine replyType === 'escalate' */}
          {reply && (
            <div
              className={`mx-auto mt-6 max-w-[600px] rounded-[24px] p-5 text-left ${
                reply.replyType === 'emergency'
                  ? 'border border-[#b64400] bg-[#fff5f0]'
                  : 'border border-[#e6e6e8] bg-[#f5f5f7]'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  {reply.replyType === 'emergency' && (
                    <p className="mb-1 inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#b64400]">
                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                      {reply.reason}
                    </p>
                  )}
                  <p className="text-[15px] leading-[1.5] text-[#1d1d1f]">{reply.text}</p>
                  {reply.sources.length > 0 && (
                    <p className="mt-2 text-[12px] text-[#707070]">
                      {reply.fromCamera ? 'Camera · ' : ''}
                      {reply.offlineFallback ? 'Offline · ' : ''}
                      {reply.sources.slice(0, 2).join(' · ')}
                    </p>
                  )}
                </div>
                <SpeakButton
                  id="home-voice-reply"
                  text={reply.text}
                  language={language}
                  label={language === 'ne' ? 'सुन्नुहोस्' : 'Listen'}
                  compact
                />
              </div>

              {/* Doctor WhatsApp CTA appears ONLY when replyType === 'escalate' */}
              {reply.replyType === 'escalate' && (
                <div className="mt-3 space-y-2.5 border-t border-[#d6d6d6] pt-3">
                  {reply.suggestedDoctorQuestions && reply.suggestedDoctorQuestions.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[11px] font-medium text-[#707070]">
                        {language === 'ne' ? 'डाक्टरलाई सोध्न सकिने प्रश्नहरू:' : 'Suggested questions for your doctor:'}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {reply.suggestedDoctorQuestions.map((sq) => (
                          <button
                            key={sq}
                            type="button"
                            onClick={() => void handleSendDoctorWhatsapp(reply, sq)}
                            className="rounded-full border border-[#d6d6d6] bg-white px-3 py-1 text-left text-[12px] text-[#1d1d1f] hover:border-[#15803d] hover:text-[#15803d]"
                          >
                            {sq}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[12px] text-[#707070]">
                      {hasSavedDoctorPhone ? (
                        <span>
                          {language === 'ne' ? 'पठाउने:' : 'To:'}{' '}
                          <span className="font-medium text-[#1d1d1f]">{savedDoctorName}</span> · {savedDoctorPhone}
                        </span>
                      ) : (
                        <span>{language === 'ne' ? 'डाक्टरको नम्बर सुरक्षित छैन' : 'Doctor number not saved yet'}</span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {!waConnected && (
                        <button
                          type="button"
                          onClick={() => openQrModal('whatsapp')}
                          className="rounded-full border border-[#d6d6d6] bg-white px-3.5 py-1.5 text-[12px] font-medium text-[#1d1d1f] hover:border-[#1d1d1f]"
                        >
                          {language === 'ne' ? 'WhatsApp जोड्नुहोस्' : 'Link WhatsApp'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={sendingWa}
                        onClick={() => void handleSendDoctorWhatsapp(reply)}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#15803d] px-4 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-60"
                      >
                        {sendingWa ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : reply.sentViaWa ? (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {reply.sentViaWa
                          ? language === 'ne' ? 'पठाइयो' : 'Sent'
                          : language === 'ne' ? 'डाक्टरलाई पठाउनुहोस्' : 'Send to doctor'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Compact Glance Row + Quiet Safety + Today's Medicines */}
      <section className="mx-auto max-w-[920px] space-y-4 px-4 py-6 sm:px-6 sm:py-8">
        <div className="grid grid-cols-3 gap-2.5 sm:gap-4">
          <button
            type="button"
            onClick={() => setActiveTab('medicines')}
            className="flex flex-col rounded-[20px] bg-white p-3.5 text-left transition-colors hover:bg-[#fafafc] sm:rounded-[24px] sm:p-5"
          >
            <span className="text-[11px] font-medium text-[#707070] sm:text-[13px]">
              {language === 'ne' ? 'आज' : 'Today'}
            </span>
            <span className="mt-1 text-[22px] font-semibold leading-none tabular-nums text-[#1d1d1f] sm:text-[32px]">
              {takenCount}/{totalSlots}
            </span>
            <span className="mt-1.5 truncate text-[11px] text-[#707070] sm:text-[12px]">
              {nextSlot ? formatTimeDisplay(nextSlot.timeHHMM, language) : 'Done'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('billing')}
            className="flex flex-col rounded-[20px] bg-white p-3.5 text-left transition-colors hover:bg-[#fafafc] sm:rounded-[24px] sm:p-5"
          >
            <span className="text-[11px] font-medium text-[#707070] sm:text-[13px]">
              {language === 'ne' ? 'बीमा बाँकी' : 'Policy left'}
            </span>
            <span className="mt-1 truncate text-[18px] font-semibold leading-none tabular-nums text-[#1d1d1f] sm:text-[30px]">
              {compactPolicy}
            </span>
            <span className={`mt-1.5 truncate text-[11px] sm:text-[12px] ${flaggedBills.length > 0 ? 'font-medium text-[#0066cc]' : 'text-[#707070]'}`}>
              {flaggedBills.length > 0 ? `${flaggedBills.length} bill check` : 'All clear'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('reports')}
            className="flex flex-col rounded-[20px] bg-white p-3.5 text-left transition-colors hover:bg-[#fafafc] sm:rounded-[24px] sm:p-5"
          >
            <span className="text-[11px] font-medium text-[#707070] sm:text-[13px]">
              {language === 'ne' ? 'रिपोर्ट' : 'Reports'}
            </span>
            <span className="mt-1 text-[22px] font-semibold leading-none tabular-nums text-[#1d1d1f] sm:text-[32px]">
              {state.labReports.length}
            </span>
            <span className={`mt-1.5 truncate text-[11px] sm:text-[12px] ${flaggedLabs.length > 0 ? 'font-medium text-[#b64400]' : 'text-[#707070]'}`}>
              {flaggedLabs.length > 0 ? `${flaggedLabs.length} to check` : 'Normal'}
            </span>
          </button>
        </div>

        {/* Quiet 1-line Safety Summary */}
        <div className="rounded-[20px] bg-white px-4 py-3.5 sm:rounded-[24px] sm:px-6">
          <button
            type="button"
            onClick={() => setSafetyExpanded((v) => !v)}
            aria-expanded={safetyExpanded}
            className="flex w-full items-center justify-between gap-3 text-left"
          >
            <div className="flex items-center gap-2.5">
              <ShieldCheck
                className={`h-4 w-4 shrink-0 ${
                  safetyReport.status === 'critical'
                    ? 'text-[#b64400]'
                    : safetyReport.status === 'attention'
                      ? 'text-[#0066cc]'
                      : 'text-[#15803d]'
                }`}
                aria-hidden="true"
              />
              <p className="text-[14px] font-medium text-[#1d1d1f]">
                {language === 'ne' ? 'सुरक्षा' : 'Safety'}
                <span className="ml-2 font-normal text-[#707070]">
                  {safetyReport.issues.length === 0
                    ? language === 'ne' ? 'सबै ठिक छ' : 'All clear'
                    : language === 'ne'
                      ? `${safetyReport.issues.length} विषय हेर्न बाँकी`
                      : `${safetyReport.issues.length} to review`}
                </span>
              </p>
            </div>
            <span className="shrink-0 text-[13px] font-medium text-[#0066cc]">
              {safetyExpanded ? (language === 'ne' ? 'बन्द' : 'Hide') : (language === 'ne' ? 'हेर्नुहोस्' : 'View')}
            </span>
          </button>

          {safetyExpanded && safetyReport.issues.length > 0 && (
            <ul className="mt-3 divide-y divide-[#e6e6e8] border-t border-[#e6e6e8]">
              {safetyReport.issues.map((issue) => (
                <li key={issue.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-[13px] font-medium ${
                        issue.severity === 'critical' ? 'text-[#b64400]' : 'text-[#1d1d1f]'
                      }`}
                    >
                      {language === 'ne' ? issue.titleNe : issue.titleEn}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab(issue.targetTab)}
                    className="shrink-0 rounded-full border border-[#d6d6d6] bg-white px-3 py-1 text-[12px] font-medium text-[#1d1d1f] hover:border-[#1d1d1f]"
                  >
                    {language === 'ne' ? 'खोल्नुहोस्' : 'Open'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Today's Medicines List */}
        <div className="rounded-[24px] bg-white px-4 py-4 sm:px-6 sm:py-5">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[16px] font-semibold text-[#1d1d1f]">
              {language === 'ne' ? 'आजका औषधिहरू' : 'Today’s medicines'}
            </h2>
            <button
              type="button"
              onClick={() => setActiveTab('medicines')}
              className="inline-flex items-center gap-0.5 text-[13px] font-medium text-[#0066cc] hover:underline"
            >
              {language === 'ne' ? 'सबै' : 'See all'}
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {todaySlots.length === 0 ? (
            <p className="py-6 text-center text-[14px] text-[#707070]">
              {language === 'ne'
                ? 'कुनै औषधि छैन। माथिको Upload बाट प्रेस्क्रिप्शन हाल्नुहोस्।'
                : 'No medicines yet. Use Upload at the top to add them automatically.'}
            </p>
          ) : (
            <ul className="divide-y divide-[#e6e6e8]">
              {todaySlots.slice(0, 4).map((slot) => {
                const isTaken = slot.event?.status === 'taken';
                const label = `${slot.medicine.brand || slot.medicine.genericName}${
                  slot.medicine.strength ? ` ${slot.medicine.strength}` : ''
                }`.trim();
                return (
                  <li key={slot.slotKey} className="flex items-center justify-between gap-3 py-3.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14px] font-medium text-[#1d1d1f]">{label}</p>
                      <p className="text-[12px] text-[#707070]">
                        {formatTimeDisplay(slot.timeHHMM, language)} · {slot.medicine.dose}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <SpeakButton
                        id={`dose-${slot.slotKey}`}
                        text={`${label}, ${slot.medicine.dose} at ${formatTimeDisplay(slot.timeHHMM, language)}`}
                        language={language}
                        label={language === 'ne' ? 'सुन्नुहोस्' : 'Listen'}
                        compact
                      />
                      {isTaken ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#f5f5f7] px-3 py-1.5 text-[12px] font-medium text-[#15803d]">
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          {language === 'ne' ? 'खाइसकेँ' : 'Taken'}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => logDose(slot, 'taken')}
                          className="rounded-full bg-[#0071e3] px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-[#0066cc]"
                        >
                          {language === 'ne' ? 'खाएँ' : 'Mark taken'}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
