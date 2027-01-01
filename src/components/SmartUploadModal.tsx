import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  FileText,
  ImagePlus,
  Loader2,
  MessageCircle,
  Mic,
  MicOff,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { useHealth } from '../context/HealthContext';
import { SAMPLE_COMBINED_DOCUMENT } from '../lib/seedData';
import { evaluateAllergies, getHighRiskEntry } from '../lib/safety';
import { detectEmergencyRedFlags } from '../lib/safetyGuard';
import { evaluateBillAgainstPolicy, formatMoney } from '../lib/insurance';
import { buildFullPatientContext, chunksToSourceLabels, retrieveRagContext } from '../lib/rag';
import { readAloud } from '../lib/tts';
import { startResilientVoiceCapture, type ActiveVoiceSession } from '../lib/voiceInput';
import { buildDoctorWhatsappUrl, buildEscalationMessage } from '../lib/whatsapp';
import type { BillingRecord, DocumentAnalysisResult } from '../lib/types';
import { SpeakButton } from './SpeakButton';
import { t } from '../lib/copy';

interface CameraAskResult {
  replyType: 'answered' | 'clarify' | 'escalate' | 'emergency';
  answered: boolean;
  confidence: 'high' | 'low';
  answer: string;
  reason?: string;
  doctorMessageDraft?: string;
  matchedSources: string[];
  question: string;
  emergency?: boolean;
  hotlines?: string[];
}

interface SelectedFile {
  name: string;
  mimeType: string;
  data: string;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

async function compressImageIfNeeded(file: File): Promise<SelectedFile> {
  const raw = await readFileAsDataUrl(file);
  if (!file.type.startsWith('image/') || file.size < 600_000) {
    return { name: file.name, mimeType: file.type || 'image/jpeg', data: raw };
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({ name: file.name, mimeType: file.type || 'image/jpeg', data: raw });
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve({
        name: file.name.replace(/\.[^.]+$/, '.jpg'),
        mimeType: 'image/jpeg',
        data: canvas.toDataURL('image/jpeg', 0.85),
      });
    };
    img.onerror = () => resolve({ name: file.name, mimeType: file.type || 'image/jpeg', data: raw });
    img.src = raw;
  });
}

function describeCameraError(err: unknown, language: 'en' | 'ne'): string {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return language === 'ne'
      ? 'क्यामेरा अनुमति बन्द छ। ब्राउजरमा अनुमति दिनुहोस् वा तल "फोटो खिच्नुहोस् / छान्नुहोस्" प्रयोग गर्नुहोस्।'
      : 'Camera access was blocked by the browser or frame. Allow camera permission, or use "Take photo" below.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return language === 'ne'
      ? 'यो उपकरणमा क्यामेरा भेटिएन। कृपया "फोटो खिच्नुहोस् / छान्नुहोस्" प्रयोग गर्नुहोस्।'
      : 'No camera device was found. Use "Take photo" or upload an image file below.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return language === 'ne'
      ? 'क्यामेरा अर्को एपमा प्रयोग भइरहेको छ। अन्य एप बन्द गरेर फेरि प्रयास गर्नुहोस्।'
      : 'Your camera is currently busy in another app. Close it and retry, or use "Take photo".';
  }
  if (name === 'SecurityError') {
    return language === 'ne'
      ? 'सुरक्षा कारणले लाइभ क्यामेरा रोकिएको छ। "फोटो खिच्नुहोस् / छान्नुहोस्" प्रयोग गर्नुहोस्।'
      : 'Live camera requires HTTPS camera permission. Use "Take photo" below to scan directly.';
  }
  return language === 'ne'
    ? 'लाइभ क्यामेरा खोल्न सकिएन। कृपया "फोटो खिच्नुहोस् / छान्नुहोस्" प्रयोग गर्नुहोस्।'
    : 'Could not open the live camera stream. Try again or use "Take photo" below.';
}

export function SmartUploadModal() {
  const {
    state,
    language,
    todaySlots,
    billEvaluations,
    uploadModalOpen,
    uploadInitialMode,
    closeUploadModal,
    applyDocumentDivision,
    addDoctorConversation,
    setActiveTab,
    syncedUploadPayload,
    consumeSyncedUploadPayload,
  } = useHealth();

  const [mode, setMode] = useState<'upload' | 'camera'>(uploadInitialMode);
  const [files, setFiles] = useState<SelectedFile[]>([]);
  const [notes, setNotes] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<DocumentAnalysisResult | null>(null);
  const [packetTitle, setPacketTitle] = useState('Uploaded Health Packet');

  const [includePatient, setIncludePatient] = useState(true);
  const [includeMeds, setIncludeMeds] = useState<number[]>([]);
  const [includeLabs, setIncludeLabs] = useState<number[]>([]);
  const [includeVisit, setIncludeVisit] = useState(true);
  const [includeBill, setIncludeBill] = useState(true);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraStartSeqRef = useRef(0);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [capturedFrame, setCapturedFrame] = useState<string | null>(null);
  const [cameraQuestion, setCameraQuestion] = useState('');
  const [cameraInputMode, setCameraInputMode] = useState<'voice' | 'type'>('voice');
  const [cameraAnswer, setCameraAnswer] = useState<CameraAskResult | null>(null);
  const [cameraAsking, setCameraAsking] = useState(false);
  const [cameraListening, setCameraListening] = useState(false);
  const [cameraTranscribing, setCameraTranscribing] = useState(false);
  const [audioTestStatus, setAudioTestStatus] = useState<'idle' | 'ok' | 'blocked'>('idle');
  const cameraVoiceRef = useRef<ActiveVoiceSession | null>(null);
  const cameraAbortRef = useRef<AbortController | null>(null);
  const cameraAnswerRef = useRef<HTMLDivElement | null>(null);

  const stopCameraAsk = useCallback(() => {
    if (cameraAbortRef.current) {
      cameraAbortRef.current.abort();
      cameraAbortRef.current = null;
    }
    setCameraAsking(false);
  }, []);

  const stopCamera = useCallback(() => {
    cameraStartSeqRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (cameraVoiceRef.current) {
      cameraVoiceRef.current.cancel();
      cameraVoiceRef.current = null;
    }
    stopCameraAsk();
    setCameraListening(false);
    setCameraTranscribing(false);
    setCameraStarting(false);
    setCameraActive(false);
    setCameraReady(false);
  }, [stopCameraAsk]);

  const attachStreamToVideo = useCallback(() => {
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    const playPromise = video.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      void playPromise.catch(() => {
        // Browsers may delay play until metadata is ready; onLoadedMetadata handles readiness
      });
    }
  }, []);

  const startCamera = useCallback(
    async (facing: 'environment' | 'user' = cameraFacing) => {
      stopCamera();
      const seq = cameraStartSeqRef.current;
      setCameraError(null);
      setCapturedFrame(null);
      setCameraAnswer(null);

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          language === 'ne'
            ? 'यो ब्राउजरमा लाइभ क्यामेरा उपलब्ध छैन। "फोटो खिच्नुहोस् / छान्नुहोस्" प्रयोग गर्नुहोस्।'
            : 'Live camera streaming is unavailable in this browser. Use "Take photo" below instead.',
        );
        return;
      }

      setCameraStarting(true);
      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch (firstErr) {
        const errName = firstErr && typeof firstErr === 'object' && 'name' in firstErr ? String((firstErr as { name: unknown }).name) : '';
        if (errName === 'OverconstrainedError' || errName === 'ConstraintNotSatisfiedError') {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          } catch (fallbackErr) {
            if (seq !== cameraStartSeqRef.current) return;
            setCameraStarting(false);
            setCameraError(describeCameraError(fallbackErr, language));
            return;
          }
        } else {
          if (seq !== cameraStartSeqRef.current) return;
          setCameraStarting(false);
          setCameraError(describeCameraError(firstErr, language));
          return;
        }
      }

      if (seq !== cameraStartSeqRef.current || !stream) {
        stream?.getTracks().forEach((tr) => tr.stop());
        return;
      }

      streamRef.current = stream;
      setCameraStarting(false);
      setCameraActive(true);
      attachStreamToVideo();
    },
    [attachStreamToVideo, cameraFacing, language, stopCamera],
  );

  // Attach stream whenever videoRef mounts or cameraActive flips true
  useEffect(() => {
    if (cameraActive && !capturedFrame) {
      attachStreamToVideo();
    }
  }, [cameraActive, capturedFrame, attachStreamToVideo]);

  // Auto-start camera when modal opens directly into Live Camera mode
  useEffect(() => {
    if (uploadModalOpen) {
      setMode(uploadInitialMode);
      setError(null);
      if (uploadInitialMode === 'camera') {
        void startCamera('environment');
      }
    } else {
      stopCamera();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploadModalOpen, uploadInitialMode]);

  // Cleanup camera stream on unmount
  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  // Auto-analyze photos pushed live from Phone-to-Web QR upload
  useEffect(() => {
    if (!uploadModalOpen || !syncedUploadPayload) return;
    const { files: incomingFiles, notes: incomingNotes } = syncedUploadPayload;
    consumeSyncedUploadPayload();
    setMode('upload');
    setFiles(incomingFiles);
    setNotes(incomingNotes);
    if (incomingFiles[0]) {
      setPacketTitle(incomingFiles[0].name.replace(/\.[^.]+$/, ''));
    }
    void runDocumentDivision(incomingFiles, incomingNotes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploadModalOpen, syncedUploadPayload]);

  // Escape key closes modal and stops camera
  useEffect(() => {
    if (!uploadModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopCamera();
        closeUploadModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uploadModalOpen, closeUploadModal, stopCamera]);

  function captureCameraFrame(): string | null {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) return null;
    const canvas = document.createElement('canvas');
    // Keep camera frames compact (960px max) for fast ~1s AI vision analysis while staying crisp
    const maxW = 960;
    const scale = video.videoWidth > maxW ? maxW / video.videoWidth : 1;
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
    setCapturedFrame(dataUrl);
    stopCamera();
    return dataUrl;
  }

  async function handleCameraPhotoFallback(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCameraError(null);
    setCameraAnswer(null);
    try {
      const processed = await compressImageIfNeeded(file);
      stopCamera();
      setCapturedFrame(processed.data);
    } catch {
      setCameraError('Could not load the selected photo.');
    }
  }

  async function handleAskCamera(overrideQuestion?: string) {
    readAloud.unlock();
    const img = capturedFrame || captureCameraFrame();
    if (!img) {
      setCameraError(
        language === 'ne'
          ? 'पहिले क्यामेराबाट तस्वीर खिच्नुहोस् वा फोटो छान्नुहोस्।'
          : 'Capture a live frame or take a photo first.',
      );
      return;
    }
    const qText = (overrideQuestion !== undefined ? overrideQuestion : cameraQuestion).trim() ||
      (language === 'ne'
        ? 'यो कुन औषधि हो? कहिले र खाना अघि वा पछि खाने हो?'
        : 'Which medicine is this? When should I take it—before or after food?');

    // Instant client-side Emergency Red-Flag check (<1ms, zero AI wait)
    const emergency = detectEmergencyRedFlags(qText);
    if (emergency.isEmergency) {
      const msg = language === 'ne'
        ? `${emergency.titleNe}: ${emergency.guidanceNe} (${emergency.hotlines.join(' · ')})`
        : `${emergency.titleEn}: ${emergency.guidanceEn} (${emergency.hotlines.join(' · ')})`;
      const result: CameraAskResult = {
        replyType: 'emergency',
        answered: false,
        confidence: 'low',
        answer: msg,
        reason: emergency.titleEn,
        doctorMessageDraft: `URGENT: Patient asked "${qText.slice(0, 200)}". Emergency warning shown immediately.`,
        matchedSources: ['Emergency Safety Guard'],
        question: qText,
        emergency: true,
        hotlines: emergency.hotlines,
      };
      setCameraAnswer(result);
      window.setTimeout(() => cameraAnswerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 60);
      void readAloud.speak(msg, language, 'camera-answer', true);
      return;
    }

    stopCameraAsk();
    const controller = new AbortController();
    cameraAbortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 25_000);

    setCameraAsking(true);
    setCameraError(null);
    setCameraAnswer(null);
    try {
      const ragChunks = retrieveRagContext(state, qText, 6);
      const ragContext = buildFullPatientContext(state, billEvaluations, todaySlots);
      const fallbackSources = chunksToSourceLabels(ragChunks);

      const mimeMatch = img.match(/^data:([^;]+);/);
      const detectedMime = mimeMatch?.[1] || 'image/jpeg';

      const res = await fetch('/api/ai/camera-ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageData: img,
          mimeType: detectedMime,
          question: qText,
          language,
          ragContext,
          context: {
            allergies: state.allergies.map((a) => a.substance),
            medicines: state.medicines.map((m) => `${m.brand || m.genericName} ${m.strength || ''}`.trim()),
          },
        }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not inspect the image.');

      const replyType: CameraAskResult['replyType'] = data.emergency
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

      const result: CameraAskResult = {
        replyType,
        answered: replyType !== 'escalate' && replyType !== 'emergency',
        confidence: replyType === 'escalate' || replyType === 'emergency' ? 'low' : 'high',
        answer: String(
          data.answer ||
            (language === 'ne'
              ? 'कृपया औषधिको पाता वा प्रेस्क्रिप्शन क्यामेराको नजिक राखेर फेरि प्रयास गर्नुहोस्।'
              : 'Please hold the medicine strip or prescription closer to the camera so I can read it clearly.'),
        ),
        reason: replyType === 'escalate' && data.reason ? String(data.reason) : '',
        doctorMessageDraft:
          replyType === 'escalate' && data.doctorMessageDraft ? String(data.doctorMessageDraft) : '',
        matchedSources:
          replyType === 'answered'
            ? Array.isArray(data.matchedSources) && data.matchedSources.length > 0
              ? data.matchedSources
              : fallbackSources
            : [],
        question: qText,
        emergency: replyType === 'emergency',
        hotlines: Array.isArray(data.hotlines) ? data.hotlines.map(String) : undefined,
      };
      setCameraAnswer(result);
      window.setTimeout(() => {
        cameraAnswerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 60);
      // Automatically stream-speak reply aloud (~550ms to first spoken word)
      void readAloud.speak(result.answer, language, 'camera-answer', true);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setCameraError(
          language === 'ne'
            ? 'प्रतिक्रिया रोकियो वा ढिलो भयो। फेरि प्रयास गर्नुहोस्।'
            : 'Stopped or took too long. Tap Ask to try again.',
        );
      } else {
        setCameraError(err instanceof Error ? err.message : 'Camera analysis failed.');
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (cameraAbortRef.current === controller) {
        cameraAbortRef.current = null;
      }
      setCameraAsking(false);
    }
  }

  function handleCameraVoiceAsk() {
    readAloud.unlock();
    if (cameraListening && cameraVoiceRef.current) {
      // Tap again to stop recording and immediately send question
      cameraVoiceRef.current.stopAndFinish();
      return;
    }
    if (!capturedFrame && !cameraReady) {
      setCameraError(
        language === 'ne'
          ? 'पहिले क्यामेरा खोल्नुहोस् वा फोटो खिच्नुहोस्।'
          : 'Start the camera or take a photo first.',
      );
      return;
    }
    setCameraError(null);
    setCameraQuestion('');
    setCameraListening(true);
    setCameraTranscribing(false);

    cameraVoiceRef.current = startResilientVoiceCapture(language, {
      onInterim: (txt) => setCameraQuestion(txt),
      onPhase: (phase) => {
        if (phase === 'transcribing') {
          setCameraListening(false);
          setCameraTranscribing(true);
        } else {
          setCameraListening(true);
          setCameraTranscribing(false);
        }
      },
      onFinal: (spoken) => {
        cameraVoiceRef.current = null;
        setCameraListening(false);
        setCameraTranscribing(false);
        if (spoken.trim()) {
          setCameraQuestion(spoken.trim());
          void handleAskCamera(spoken.trim());
        }
      },
      onError: (msg) => {
        cameraVoiceRef.current = null;
        setCameraListening(false);
        setCameraTranscribing(false);
        setCameraError(msg);
      },
    });
  }

  function hydrateAnalysis(result: DocumentAnalysisResult, title: string) {
    setAnalysis(result);
    setPacketTitle(title);
    setIncludePatient(Boolean(result.patient?.fullName || result.patient?.patientId || result.patient?.allergies?.length));
    setIncludeMeds((result.medicines ?? []).map((_, i) => i));
    setIncludeLabs((result.labReports ?? []).map((_, i) => i));
    setIncludeVisit(Boolean(result.visit?.diagnosis || result.visit?.doctorName));
    setIncludeBill(Boolean(result.billing?.items?.length));
  }

  async function ingestFiles(fileList: File[]) {
    if (fileList.length === 0) return;
    setError(null);
    try {
      const loaded = await Promise.all(fileList.slice(0, 6).map((f) => compressImageIfNeeded(f)));
      setFiles((prev) => [...prev, ...loaded].slice(0, 6));
      if (loaded[0]) setPacketTitle(loaded[0].name.replace(/\.[^.]+$/, ''));
    } catch {
      setError('Could not read one of the selected files.');
    }
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const list = Array.from(e.target.files ?? []);
    e.target.value = '';
    await ingestFiles(list);
  }

  async function handleDrop(e: React.DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setDragOver(false);
    const list = Array.from(e.dataTransfer.files ?? []);
    await ingestFiles(list);
  }

  async function runDocumentDivision(overrideFiles?: SelectedFile[], overrideNotes?: string) {
    const activeFiles = overrideFiles ?? files;
    const activeNotes = overrideNotes !== undefined ? overrideNotes : notes;
    if (activeFiles.length === 0 && !activeNotes.trim()) {
      setError(
        language === 'ne'
          ? 'कम्तीमा एउटा फोटो/PDF अपलोड गर्नुहोस् वा विवरण लेख्नुहोस्।'
          : 'Upload at least one file (prescription, report, or bill) or paste notes.',
      );
      return;
    }
    setAnalyzing(true);
    setError(null);
    setCameraError(null);
    try {
      const res = await fetch('/api/documents/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: activeFiles, notes: activeNotes, language }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Document analysis failed.');
      hydrateAnalysis(
        data.result as DocumentAnalysisResult,
        activeFiles[0]?.name.replace(/\.[^.]+$/, '') || 'Analyzed Health Packet',
      );
      setMode('upload');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not analyze documents.';
      setError(msg);
      setCameraError(msg);
    } finally {
      setAnalyzing(false);
    }
  }

  function handleLoadSample() {
    setError(null);
    hydrateAnalysis(SAMPLE_COMBINED_DOCUMENT, 'Patan Hospital Combined Packet (Sample)');
    setMode('upload');
  }

  function handleSendCameraToDivide() {
    const frame = capturedFrame || captureCameraFrame();
    if (!frame) return;
    const mimeMatch = frame.match(/^data:([^;]+);/);
    const detectedMime = mimeMatch?.[1] || 'image/jpeg';
    const ext = detectedMime === 'image/png' ? 'png' : detectedMime === 'image/webp' ? 'webp' : 'jpg';
    const cameraFile: SelectedFile = {
      name: `camera-scan-${Date.now()}.${ext}`,
      mimeType: detectedMime,
      data: frame,
    };
    setFiles([cameraFile]);
    void runDocumentDivision([cameraFile]);
  }

  function handleSaveAll() {
    if (!analysis) return;
    applyDocumentDivision({
      title: packetTitle,
      analysis,
      includePatient,
      includeMedicineIndexes: includeMeds,
      includeLabIndexes: includeLabs,
      includeVisit,
      includeBill,
    });
    const dest =
      includeBill && analysis.billing?.items?.length
        ? 'billing'
        : includeLabs.length
          ? 'reports'
          : includeMeds.length
            ? 'medicines'
            : 'today';
    setAnalysis(null);
    setFiles([]);
    setNotes('');
    setCapturedFrame(null);
    setCameraAnswer(null);
    stopCamera();
    closeUploadModal();
    setActiveTab(dest);
  }

  const previewBillEval = useMemo(() => {
    if (!analysis?.billing?.items?.length) return null;
    const b = analysis.billing;
    const items = b.items!.map((it, idx) => ({
      id: `prev-${idx}`,
      description: it.description,
      category: it.category,
      quantity: Math.max(1, it.quantity || 1),
      unitPrice: it.unitPrice || it.amount,
      amount: it.amount,
    }));
    const sum = items.reduce((s, it) => s + it.amount, 0);
    const bill: BillingRecord = {
      id: 'preview-bill',
      providerName: b.providerName || 'Hospital',
      invoiceNumber: b.invoiceNumber || 'PREVIEW',
      billDate: b.billDate || new Date().toISOString().slice(0, 10),
      currency: b.currency || state.policy.currency,
      encounterType: b.encounterType || 'opd',
      diagnosisMentioned: b.diagnosisMentioned || analysis.visit?.diagnosis || '',
      hasItemizedReceipt: Boolean(b.hasItemizedReceipt ?? true),
      hasDoctorStamp: Boolean(b.hasDoctorStamp ?? false),
      hasPrescriptionAttached: includeMeds.length > 0,
      preAuthObtained: false,
      taxAmount: b.taxAmount || 0,
      discountAmount: b.discountAmount || 0,
      totalAmount: b.totalAmount || sum,
      claimStatus: 'draft',
      items,
    };
    return evaluateBillAgainstPolicy(bill, state.policy);
  }, [analysis, includeMeds.length, state.policy]);

  if (!uploadModalOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#1d1d1f]/40 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Smart upload and live camera"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          stopCamera();
          closeUploadModal();
        }
      }}
    >
      <div className="panel-enter flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-[24px] border border-[#d6d6d6] bg-white sm:rounded-[24px]">
        {/* Compact Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#e6e6e8] px-5 py-3">
          <div className="min-w-0">
            <h2 className="truncate text-[18px] font-semibold leading-[1.2] tracking-[-0.015em] text-[#1d1d1f]">
              {analysis
                ? language === 'ne'
                  ? 'विभाजित विवरण जाँच गर्नुहोस्'
                  : 'Review divided records'
                : mode === 'camera'
                  ? language === 'ne'
                    ? 'लाइभ क्यामेरा स्क्यानर'
                    : 'Camera scanner'
                  : language === 'ne'
                    ? 'जुनसुकै कागज अपलोड गर्नुहोस्'
                    : 'Upload any paper'}
            </h2>
            <p className="truncate text-[12px] text-[#707070]">
              {analysis
                ? 'Sorted into patient file, prescriptions, labs, visit note, and bill.'
                : mode === 'camera'
                  ? language === 'ne'
                    ? 'औषधि देखाएर सीधै सोध्नुहोस् वा फोटो सेभ गर्नुहोस्।'
                    : 'Show a medicine and ask anything freely.'
                  : 'Bill, lab report, prescription, or card — sorted automatically.'}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!analysis && mode === 'upload' && (
              <button
                type="button"
                onClick={handleLoadSample}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#d6d6d6] px-3 py-1 text-[12px] font-medium text-[#0066cc] hover:border-[#0066cc]"
              >
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                {language === 'ne' ? 'नमुना' : 'Sample'}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                stopCamera();
                closeUploadModal();
              }}
              aria-label={t('close', language)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#f5f5f7] text-[#1d1d1f] transition-colors hover:bg-[#e6e6e8]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className={`flex-1 overflow-y-auto ${mode === 'camera' && !analysis ? 'px-5 py-3.5' : 'px-5 py-5 sm:px-6'}`}>
          {analysis ? (
            <div className="space-y-6">
              <div className="flex flex-col gap-3 rounded-[20px] bg-[#f5f5f7] p-5 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1">
                  <p className="text-[12px] font-semibold tracking-[-0.12px] text-[#0066cc]">
                    Detected: {analysis.documentTypes.map((d) => d.replace('_', ' ')).join(' · ')}
                  </p>
                  <p className="text-[15px] leading-[1.45] tracking-[-0.22px] text-[#1d1d1f]">{analysis.summary}</p>
                </div>
                <SpeakButton id="upload-summary" text={analysis.summary} language={language} compact />
              </div>

              {analysis.patient && (analysis.patient.fullName || analysis.patient.patientId || analysis.patient.allergies?.length) && (
                <section className="border-b border-[#e6e6e8] pb-5">
                  <label className="flex items-center gap-2.5 text-[15px] font-semibold text-[#1d1d1f]">
                    <input
                      type="checkbox"
                      checked={includePatient}
                      onChange={(e) => setIncludePatient(e.target.checked)}
                      className="h-4 w-4 rounded accent-[#0071e3]"
                    />
                    <span>Patient Profile</span>
                  </label>
                  <p className="mt-1.5 pl-6 text-[14px] text-[#707070]">
                    {[
                      analysis.patient.fullName,
                      analysis.patient.ageYears ? `${analysis.patient.ageYears} yrs` : null,
                      analysis.patient.sex,
                      analysis.patient.bloodGroup,
                      analysis.patient.patientId ? `ID ${analysis.patient.patientId}` : null,
                      analysis.patient.hospitalName,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {analysis.patient.allergies && analysis.patient.allergies.length > 0 && (
                    <p className="mt-1 pl-6 text-[12px] font-semibold tracking-[-0.12px] text-[#b64400]">
                      Allergies noted: {analysis.patient.allergies.join(', ')}
                    </p>
                  )}
                </section>
              )}

              {analysis.medicines && analysis.medicines.length > 0 && (
                <section className="border-b border-[#e6e6e8] pb-5">
                  <h3 className="text-[15px] font-semibold text-[#1d1d1f]">
                    Prescriptions & Medicines ({includeMeds.length}/{analysis.medicines.length})
                  </h3>
                  <div className="mt-3 divide-y divide-[#e6e6e8]">
                    {analysis.medicines.map((m, idx) => {
                      const checked = includeMeds.includes(idx);
                      const allergyEval = evaluateAllergies(m.genericName, [m.genericName], state.allergies, m.brand);
                      const highRisk = getHighRiskEntry(m.genericName);
                      return (
                        <div key={idx} className="flex items-start gap-3 py-3">
                          <input
                            type="checkbox"
                            checked={checked}
                            aria-label={`Include ${m.brand || m.genericName}`}
                            onChange={(e) =>
                              setIncludeMeds((prev) =>
                                e.target.checked ? [...prev, idx] : prev.filter((i) => i !== idx),
                              )
                            }
                            className="mt-1 h-4 w-4 rounded accent-[#0071e3]"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-[15px] font-medium text-[#1d1d1f]">
                              {m.brand || m.genericName}
                              {m.strength && !(m.brand || '').includes(m.strength.split(' ')[0] || '') ? ` ${m.strength}` : ''}
                            </p>
                            <p className="text-[13px] text-[#707070]">
                              {m.genericName} · {m.dose}
                              {m.times?.length ? ` · ${m.times.join(', ')}` : ''}
                              {m.durationDays ? ` · ${m.durationDays} days` : ''}
                              {` · ${Math.round((m.confidence || 0.8) * 100)}% read confidence`}
                            </p>
                            {allergyEval.result === 'conflict' && (
                              <p className="mt-1 inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#b64400]">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                Allergy conflict with {allergyEval.matchedAllergies.join(', ')} — confirm with doctor
                              </p>
                            )}
                            {highRisk && (
                              <p className="mt-1 text-[13px] text-[#707070]">
                                High-risk medicine: {highRisk.riskNoteEn}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {analysis.labReports && analysis.labReports.length > 0 && (
                <section className="border-b border-[#e6e6e8] pb-5">
                  <h3 className="text-[15px] font-semibold text-[#1d1d1f]">
                    Lab Report Card ({includeLabs.length}/{analysis.labReports.length})
                  </h3>
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-left text-[13px]">
                      <thead>
                        <tr className="border-b border-[#d6d6d6] text-[#707070]">
                          <th className="py-2 pr-2 font-medium">Keep</th>
                          <th className="py-2 pr-3 font-medium">Test</th>
                          <th className="py-2 pr-3 font-medium">Result</th>
                          <th className="py-2 pr-3 font-medium">Range</th>
                          <th className="py-2 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#e6e6e8]">
                        {analysis.labReports.map((r, idx) => (
                          <tr key={idx}>
                            <td className="py-2.5 pr-2">
                              <input
                                type="checkbox"
                                checked={includeLabs.includes(idx)}
                                aria-label={`Include ${r.testName}`}
                                onChange={(e) =>
                                  setIncludeLabs((prev) =>
                                    e.target.checked ? [...prev, idx] : prev.filter((i) => i !== idx),
                                  )
                                }
                                className="h-4 w-4 rounded accent-[#0071e3]"
                              />
                            </td>
                            <td className="py-2.5 pr-3 font-medium text-[#1d1d1f]">{r.testName}</td>
                            <td className="py-2.5 pr-3 tabular-nums text-[#1d1d1f]">
                              {r.value} {r.unit}
                            </td>
                            <td className="py-2.5 pr-3 tabular-nums text-[#707070]">{r.referenceRange || '—'}</td>
                            <td
                              className={`py-2.5 text-[12px] font-semibold ${
                                r.status === 'normal'
                                  ? 'text-[#15803d]'
                                  : r.status === 'critical'
                                    ? 'text-[#b64400]'
                                    : 'text-[#1d1d1f]'
                              }`}
                            >
                              {r.status.charAt(0).toUpperCase() + r.status.slice(1)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {analysis.visit && (analysis.visit.diagnosis || analysis.visit.doctorName) && (
                <section className="border-b border-[#e6e6e8] pb-5">
                  <label className="flex items-center gap-2.5 text-[15px] font-semibold text-[#1d1d1f]">
                    <input
                      type="checkbox"
                      checked={includeVisit}
                      onChange={(e) => setIncludeVisit(e.target.checked)}
                      className="h-4 w-4 rounded accent-[#0071e3]"
                    />
                    <span>Doctor Visit Note</span>
                  </label>
                  <p className="mt-1.5 pl-6 text-[13px] text-[#707070]">
                    {[analysis.visit.doctorName, analysis.visit.clinicName, analysis.visit.visitDate]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {analysis.visit.diagnosis && (
                    <p className="mt-1 pl-6 text-[15px] text-[#1d1d1f]">{analysis.visit.diagnosis}</p>
                  )}
                </section>
              )}

              {analysis.billing && previewBillEval && (
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2.5 text-[15px] font-semibold text-[#1d1d1f]">
                      <input
                        type="checkbox"
                        checked={includeBill}
                        onChange={(e) => setIncludeBill(e.target.checked)}
                        className="h-4 w-4 rounded accent-[#0071e3]"
                      />
                      <span>Billing & Insurance Check</span>
                    </label>
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#0066cc]">
                      <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                      {previewBillEval.staysInsidePolicy ? 'Within policy limits' : `${previewBillEval.risks.length} policy note(s)`}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-4 rounded-[20px] bg-[#f5f5f7] p-5 text-[13px]">
                    <div>
                      <p className="text-[12px] text-[#707070]">Total billed</p>
                      <p className="mt-1 text-[20px] font-semibold tabular-nums text-[#1d1d1f]">
                        {formatMoney(previewBillEval.totalBilled, state.policy.currency)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[12px] text-[#707070]">Policy pays</p>
                      <p className="mt-1 text-[20px] font-semibold tabular-nums text-[#15803d]">
                        {formatMoney(previewBillEval.policyPays, state.policy.currency)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[12px] text-[#707070]">Out-of-pocket</p>
                      <p className="mt-1 text-[20px] font-semibold tabular-nums text-[#1d1d1f]">
                        {formatMoney(previewBillEval.outOfPocketTotal, state.policy.currency)}
                      </p>
                    </div>
                  </div>
                </section>
              )}
            </div>
          ) : mode === 'upload' ? (
            <div className="space-y-5">
              <label
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => void handleDrop(e)}
                className={`flex cursor-pointer flex-col items-center justify-center rounded-[28px] border border-dashed px-6 py-12 text-center transition-colors ${
                  dragOver
                    ? 'border-[#0071e3] bg-[#0071e3]/[0.04]'
                    : 'border-[#d6d6d6] bg-[#f5f5f7] hover:border-[#0066cc]'
                }`}
              >
                <Upload className="h-7 w-7 text-[#0071e3]" aria-hidden="true" />
                <span className="mt-3 text-[17px] font-semibold tracking-[-0.01em] text-[#1d1d1f]">
                  {language === 'ne' ? 'तस्वीर वा PDF यहाँ राख्नुहोस्' : 'Choose or drop photos & PDFs'}
                </span>
                <span className="mt-1 text-[14px] tracking-[-0.22px] text-[#707070]">
                  Prescriptions, lab reports, patient ID cards, discharge summaries & hospital bills (up to 6 files)
                </span>
                <input
                  type="file"
                  accept="image/*,application/pdf,.txt"
                  multiple
                  onChange={(e) => void handleFileChange(e)}
                  className="sr-only"
                />
              </label>

              {files.length > 0 && (
                <ul className="divide-y divide-[#e6e6e8] overflow-hidden rounded-[20px] bg-[#f5f5f7]">
                  {files.map((f, idx) => (
                    <li key={idx} className="flex items-center justify-between px-4 py-3 text-[14px]">
                      <span className="flex min-w-0 items-center gap-2 text-[#1d1d1f]">
                        <FileText className="h-4 w-4 shrink-0 text-[#0066cc]" aria-hidden="true" />
                        <span className="truncate font-medium">{f.name}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label={`Remove ${f.name}`}
                        className="ml-2 text-[#707070] hover:text-[#1d1d1f]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div>
                <label htmlFor="doc-notes" className="block text-[13px] font-medium text-[#1d1d1f]">
                  {language === 'ne' ? 'वा यहाँ रिपोर्ट/प्रिस्क्रिप्शन पाठ टाँस्नुहोस् (ऐच्छिक)' : 'Or paste prescription, report, or bill text (optional)'}
                </label>
                <textarea
                  id="doc-notes"
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Example: Tab Metformin 500mg ER OD, Fasting glucose 134 mg/dL, OPD bill Rs 4500..."
                  className="mt-1.5 w-full rounded-[20px] border border-[#d6d6d6] bg-white px-4 py-3 text-[14px] text-[#1d1d1f] placeholder:text-[#86868b] focus:border-[#0071e3] focus:outline-none"
                />
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-[20px] bg-[#f5f5f7] px-4 py-3 text-[13px] text-[#1d1d1f]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#b64400]" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="relative h-[220px] overflow-hidden rounded-[20px] bg-[#1d1d1f] sm:h-[260px]">
                {capturedFrame ? (
                  <img src={capturedFrame} alt="Captured document frame" className="h-full w-full object-contain" />
                ) : (
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    onLoadedMetadata={() => setCameraReady(true)}
                    onPlaying={() => setCameraReady(true)}
                    className={`h-full w-full object-cover transition-opacity ${cameraActive ? 'opacity-100' : 'opacity-0'}`}
                  />
                )}
                {!cameraActive && !capturedFrame && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center text-white">
                    {cameraStarting ? (
                      <Loader2 className="h-7 w-7 animate-spin text-white/80" aria-hidden="true" />
                    ) : (
                      <Camera className="h-8 w-8 text-white/80" aria-hidden="true" />
                    )}
                    <p className="mt-3 max-w-md text-[14px] leading-[1.45] text-white/90">
                      {cameraStarting
                        ? language === 'ne'
                          ? 'क्यामेरा खुल्दैछ…'
                          : 'Opening live camera…'
                        : cameraError ||
                          (language === 'ne'
                            ? 'औषधि प्याक, प्रेस्क्रिप्शन, रिपोर्ट वा बिलतर्फ क्यामेरा राख्नुहोस्'
                            : 'Point at a medicine pack, prescription, report, or bill')}
                    </p>
                    {!cameraStarting && (
                      <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => void startCamera(cameraFacing)}
                          className="rounded-full bg-[#0071e3] px-4 py-2 text-[12px] font-medium text-white hover:bg-[#0066cc]"
                        >
                          {cameraError ? 'Retry live camera' : language === 'ne' ? 'क्यामेरा सुरु गर्नुहोस्' : 'Start camera'}
                        </button>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/60 bg-white/10 px-4 py-2 text-[12px] font-medium text-white hover:bg-white/20">
                          <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{language === 'ne' ? 'फोटो खिच्नुहोस् / छान्नुहोस्' : 'Take photo'}</span>
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            onChange={(e) => void handleCameraPhotoFallback(e)}
                            className="sr-only"
                          />
                        </label>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {cameraActive && (
                  <>
                    <button
                      type="button"
                      onClick={captureCameraFrame}
                      disabled={!cameraReady}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[#0071e3] px-4 py-2 text-[12px] font-medium text-white hover:bg-[#0066cc] disabled:opacity-50"
                    >
                      <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                      {cameraReady ? 'Capture frame' : 'Warming up…'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = cameraFacing === 'environment' ? 'user' : 'environment';
                        setCameraFacing(next);
                        void startCamera(next);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#86868b] px-3.5 py-2 text-[12px] text-[#1d1d1f] hover:border-[#1d1d1f]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Flip camera
                    </button>
                  </>
                )}
                {capturedFrame && (
                  <>
                    <button
                      type="button"
                      onClick={handleSendCameraToDivide}
                      disabled={analyzing}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[#0071e3] px-4 py-2 text-[12px] font-medium text-white hover:bg-[#0066cc] disabled:opacity-60"
                    >
                      {analyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                      {analyzing ? 'Saving…' : 'Save photo to records'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCapturedFrame(null);
                        setCameraAnswer(null);
                        void startCamera(cameraFacing);
                      }}
                      className="rounded-full border border-[#86868b] px-3.5 py-2 text-[12px] text-[#1d1d1f] hover:border-[#1d1d1f]"
                    >
                      Retake
                    </button>
                  </>
                )}
                {(cameraActive || capturedFrame) && (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#86868b] px-3.5 py-2 text-[12px] text-[#1d1d1f] hover:border-[#1d1d1f]">
                    <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{language === 'ne' ? 'उपकरणबाट फोटो' : 'Use photo'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={(e) => void handleCameraPhotoFallback(e)}
                      className="sr-only"
                    />
                  </label>
                )}
              </div>

              {/* Compact Voice-First helper — zero static prompt chips */}
              <div className="space-y-2.5 rounded-[18px] bg-[#f5f5f7] p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex rounded-full bg-white p-0.5">
                    <button
                      type="button"
                      onClick={() => setCameraInputMode('voice')}
                      className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                        cameraInputMode === 'voice' ? 'bg-[#1d1d1f] text-white' : 'text-[#707070] hover:text-[#1d1d1f]'
                      }`}
                    >
                      <Mic className="h-3 w-3" aria-hidden="true" />
                      {language === 'ne' ? 'आवाज' : 'Voice'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCameraInputMode('type')}
                      className={`rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                        cameraInputMode === 'type' ? 'bg-[#1d1d1f] text-white' : 'text-[#707070] hover:text-[#1d1d1f]'
                      }`}
                    >
                      {language === 'ne' ? 'लेखेर' : 'Type'}
                    </button>
                  </div>
                  {audioTestStatus === 'blocked' && (
                    <button
                      type="button"
                      onClick={() => {
                        void readAloud.playTestChime().then((ok) => setAudioTestStatus(ok ? 'ok' : 'blocked'));
                      }}
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-[#0066cc] hover:underline"
                    >
                      <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                      {language === 'ne' ? 'आवाज चालु' : 'Enable sound'}
                    </button>
                  )}
                </div>

                {cameraInputMode === 'voice' ? (
                  <>
                    <button
                      type="button"
                      onClick={handleCameraVoiceAsk}
                      disabled={cameraAsking || cameraTranscribing || (!cameraReady && !capturedFrame)}
                      className={`flex min-h-[46px] w-full items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold transition-colors disabled:opacity-45 ${
                        cameraListening
                          ? 'bg-[#b64400] text-white ring-4 ring-[#b64400]/20'
                          : 'bg-[#0071e3] text-white hover:bg-[#0066cc]'
                      }`}
                    >
                      {cameraTranscribing ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          {language === 'ne' ? 'बुझ्दैछु…' : 'Hearing you…'}
                        </>
                      ) : cameraListening ? (
                        <>
                          <MicOff className="h-4 w-4" aria-hidden="true" />
                          {language === 'ne' ? 'सुन्दैछु… पठाउन ट्याप गर्नुहोस्' : 'Listening… tap to send'}
                        </>
                      ) : (
                        <>
                          <Mic className="h-4 w-4" aria-hidden="true" />
                          {language === 'ne' ? 'बोलेर सोध्नुहोस्' : 'Tap to speak'}
                        </>
                      )}
                    </button>

                    {cameraQuestion && cameraListening && (
                      <p className="text-center text-[13px] italic text-[#1d1d1f]">“{cameraQuestion}”</p>
                    )}
                  </>
                ) : (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={cameraQuestion}
                      onChange={(e) => setCameraQuestion(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (cameraReady || capturedFrame)) {
                          e.preventDefault();
                          void handleAskCamera();
                        }
                      }}
                      placeholder={language === 'ne' ? 'यहाँ जुनसुकै प्रश्न लेख्नुहोस्…' : 'Ask anything about this medicine or label…'}
                      aria-label="Ask about camera image"
                      className="flex-1 rounded-full border border-[#d6d6d6] bg-white px-4 py-2 text-[14px] text-[#1d1d1f] placeholder:text-[#86868b] focus:border-[#0071e3] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleAskCamera()}
                      disabled={cameraAsking || (!cameraReady && !capturedFrame)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#0071e3] px-5 py-2 text-[13px] font-medium text-white hover:bg-[#0066cc] disabled:opacity-40"
                    >
                      {cameraAsking && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {language === 'ne' ? 'सोध्नुहोस्' : 'Ask'}
                    </button>
                  </div>
                )}
              </div>

              {cameraAsking && (
                <div className="flex items-center justify-between gap-3 rounded-[20px] bg-[#f5f5f7] px-5 py-4">
                  <div className="flex items-center gap-2.5 text-[14px] font-medium text-[#1d1d1f]">
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#0071e3]" aria-hidden="true" />
                    <span>
                      {language === 'ne' ? 'तस्वीर र रेकर्ड जाँच हुँदैछ…' : 'Checking your photo and saved records…'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={stopCameraAsk}
                    className="shrink-0 rounded-full border border-[#86868b] bg-white px-3.5 py-1.5 text-[12px] font-medium text-[#1d1d1f] hover:border-[#1d1d1f]"
                  >
                    {language === 'ne' ? 'रोक्नुहोस्' : 'Stop'}
                  </button>
                </div>
              )}

              {cameraError && (cameraActive || capturedFrame) && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[18px] bg-[#fff4ed] px-4 py-3 text-[13px] font-medium text-[#b64400]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{cameraError}</span>
                </div>
              )}

              {cameraAnswer && (
                <div
                  ref={cameraAnswerRef}
                  className={`space-y-3 rounded-[22px] p-5 ${
                    cameraAnswer.emergency ? 'border border-[#b64400] bg-[#fff4ed]' : 'bg-[#f5f5f7]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 text-[13px] font-semibold ${
                        cameraAnswer.replyType === 'escalate' || cameraAnswer.replyType === 'emergency'
                          ? 'text-[#b64400]'
                          : cameraAnswer.replyType === 'clarify'
                            ? 'text-[#0066cc]'
                            : 'text-[#15803d]'
                      }`}
                    >
                      {cameraAnswer.replyType === 'escalate' || cameraAnswer.replyType === 'emergency' ? (
                        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                      ) : cameraAnswer.replyType === 'answered' ? (
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      ) : null}
                      {cameraAnswer.replyType === 'emergency'
                        ? language === 'ne' ? 'आपत्कालीन चेतावनी' : 'Emergency warning'
                        : cameraAnswer.replyType === 'escalate'
                          ? language === 'ne'
                            ? 'डाक्टरसँग पुष्टि गर्नुहोस्'
                            : 'Check with your doctor'
                          : cameraAnswer.replyType === 'clarify'
                            ? language === 'ne'
                              ? 'औषधि देखाउनुहोस्'
                              : 'Show a medicine label'
                            : language === 'ne'
                              ? 'रेकर्डबाट पुष्टि भयो'
                              : 'Confirmed from your file'}
                    </span>
                    <SpeakButton id="camera-answer" text={cameraAnswer.answer} language={language} compact />
                  </div>
                  <p className="whitespace-pre-line text-[15px] leading-[1.55] text-[#1d1d1f]">{cameraAnswer.answer}</p>

                  {cameraAnswer.hotlines && cameraAnswer.hotlines.length > 0 && (
                    <p className="text-[13px] font-semibold text-[#b64400]">{cameraAnswer.hotlines.join(' · ')}</p>
                  )}

                  {cameraAnswer.replyType === 'answered' && cameraAnswer.matchedSources.length > 0 && (
                    <p className="text-[12px] text-[#707070]">
                      <span className="font-medium text-[#1d1d1f]">From your file:</span>{' '}
                      {cameraAnswer.matchedSources.join(' · ')}
                    </p>
                  )}

                  {cameraAnswer.replyType === 'escalate' && (() => {
                    const waText = buildEscalationMessage({
                      language,
                      patientName: state.profile.fullName,
                      patientId: state.profile.patientId,
                      bloodGroup: state.profile.bloodGroup,
                      allergies: state.allergies.map((a) => a.substance),
                      medicines: state.medicines.map((m) => m.brand || m.genericName),
                      question: cameraAnswer.question,
                      aiReason: cameraAnswer.reason,
                      draftFromAi: cameraAnswer.doctorMessageDraft,
                    });
                    const waUrl = buildDoctorWhatsappUrl(state.profile.doctorWhatsapp || '', waText);
                    return waUrl ? (
                      <a
                        href={waUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => {
                          addDoctorConversation({
                            doctorName: state.profile.doctorName || 'Doctor',
                            doctorWhatsapp: state.profile.doctorWhatsapp || '',
                            question: cameraAnswer.question,
                            messageSent: waText,
                            channel: 'whatsapp',
                          });
                        }}
                        className="inline-flex min-h-[40px] items-center gap-2 rounded-full bg-[#15803d] px-5 py-2 text-[13px] font-medium text-white hover:bg-[#166534]"
                      >
                        <MessageCircle className="h-4 w-4" aria-hidden="true" />
                        {language === 'ne' ? 'डाक्टरलाई WhatsApp पठाउनुहोस्' : 'Send to doctor on WhatsApp'}
                      </a>
                    ) : (
                      <p className="text-[12px] text-[#b64400]">
                        Save your doctor’s WhatsApp number in Connect to send directly.
                      </p>
                    );
                  })()}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Compact Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-[#e6e6e8] bg-white px-5 py-2.5">
          {analysis ? (
            <>
              <button
                type="button"
                onClick={() => setAnalysis(null)}
                className="rounded-full border border-[#86868b] bg-transparent px-4 py-2 text-[12px] font-normal text-[#1d1d1f] hover:border-[#1d1d1f]"
              >
                Back
              </button>
              <button
                type="button"
                onClick={handleSaveAll}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#0071e3] px-5 py-2 text-[12px] font-medium text-white hover:bg-[#0066cc]"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Save all to records
              </button>
            </>
          ) : (
            <>
              <span className="text-[11px] tracking-[-0.1px] text-[#707070]">{t('disclaimer', language)}</span>
              {mode === 'upload' && (
                <button
                  type="button"
                  onClick={() => void runDocumentDivision()}
                  disabled={analyzing}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#0071e3] px-5 py-2 text-[12px] font-medium text-white hover:bg-[#0066cc] disabled:opacity-60"
                >
                  {analyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  {analyzing ? 'Analyzing…' : 'Analyze & divide'}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
