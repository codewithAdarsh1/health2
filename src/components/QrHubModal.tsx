import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import {
  Camera,
  CheckCircle2,
  ClipboardCopy,
  ImagePlus,
  Loader2,
  MessageCircle,
  QrCode,
  ScanLine,
  Smartphone,
  X,
} from 'lucide-react';
import { useHealth, type QrHubTab } from '../context/HealthContext';
import {
  buildCardShareUrl,
  buildCardSpeechText,
  buildPhoneUploadUrl,
  parseSwasthyaQrPayload,
  type SharedHealthCard,
} from '../lib/qrSync';
import { SpeakButton } from './SpeakButton';

interface WaStatus {
  status: 'disconnected' | 'connecting' | 'qr' | 'connected';
  qrDataUrl: string | null;
  pairingCode: string | null;
  phone: string | null;
  name: string | null;
  lastError: string | null;
}

interface QrHubModalProps {
  open: boolean;
  initialTab?: QrHubTab;
  onClose: () => void;
}

export function QrHubModal({ open, initialTab = 'whatsapp', onClose }: QrHubModalProps) {
  const { state, language, billEvaluations, updateProfile, notify, openUploadWithSyncedFiles } = useHealth();

  const [tab, setTab] = useState<QrHubTab>(initialTab);

  // Real Baileys WhatsApp connection state
  const [waStatus, setWaStatus] = useState<WaStatus>({
    status: 'disconnected',
    qrDataUrl: null,
    pairingCode: null,
    phone: null,
    name: null,
    lastError: null,
  });
  const [waMode, setWaMode] = useState<'qr' | 'code'>('qr');
  const [pairingPhone, setPairingPhone] = useState(state.profile.phone || '');
  const [waBusy, setWaBusy] = useState(false);

  const [cardQrData, setCardQrData] = useState<string>('');
  const [cardUrl, setCardUrl] = useState<string>('');
  const [cardLoading, setCardLoading] = useState(false);

  const [syncSessionId, setSyncSessionId] = useState<string>('');
  const [syncQrData, setSyncQrData] = useState<string>('');
  const [syncUrl, setSyncUrl] = useState<string>('');
  const [syncLoading, setSyncLoading] = useState(false);

  const [scanError, setScanError] = useState<string | null>(null);
  const [scannedRaw, setScannedRaw] = useState<string | null>(null);
  const [scannedCard, setScannedCard] = useState<SharedHealthCard | null>(null);
  const [scanCameraActive, setScanCameraActive] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  const fetchWaStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/whatsapp/status');
      if (res.ok) {
        const data = (await res.json()) as WaStatus;
        setWaStatus(data);
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

  const handleWaConnect = useCallback(
    async (withPairingPhone?: string) => {
      setWaBusy(true);
      try {
        const res = await fetch('/api/whatsapp/connect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withPairingPhone ? { phone: withPairingPhone } : {}),
        });
        if (res.ok) {
          const data = (await res.json()) as WaStatus;
          setWaStatus(data);
        }
      } catch {
        notify('Could not start WhatsApp pairing.');
      } finally {
        setWaBusy(false);
      }
    },
    [notify],
  );

  const handleWaDisconnect = useCallback(async () => {
    setWaBusy(true);
    try {
      const res = await fetch('/api/whatsapp/disconnect', { method: 'POST' });
      if (res.ok) {
        const data = (await res.json()) as WaStatus;
        setWaStatus(data);
        notify('WhatsApp disconnected');
      }
    } finally {
      setWaBusy(false);
    }
  }, [notify]);

  const stopScanCamera = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setScanCameraActive(false);
  }, []);

  const handleDecodedPayload = useCallback(
    async (raw: string) => {
      stopScanCamera();
      setScannedRaw(raw);
      setScanError(null);
      setScannedCard(null);
      const parsed = parseSwasthyaQrPayload(raw);
      if (parsed.type === 'card') {
        try {
          const res = await fetch(`/api/share/card/${encodeURIComponent(parsed.token)}`);
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Could not open card.');
          setScannedCard(data.card as SharedHealthCard);
        } catch (err) {
          setScanError(err instanceof Error ? err.message : 'Health card expired.');
        }
      } else if (parsed.type === 'upload') {
        window.location.href = parsed.url;
      }
    },
    [stopScanCamera],
  );

  const generateCardQr = useCallback(async () => {
    setCardLoading(true);
    try {
      const usedAnnual =
        state.policy.priorUsedAnnual +
        state.bills.reduce((acc, b) => acc + (billEvaluations.get(b.id)?.policyPays ?? 0), 0);
      const payload: SharedHealthCard = {
        fullName: state.profile.fullName,
        patientId: state.profile.patientId,
        ageYears: state.profile.ageYears,
        bloodGroup: state.profile.bloodGroup,
        hospitalName: state.profile.hospitalName,
        phone: state.profile.phone,
        allergies: state.allergies.map((a) => a.substance),
        medicines: state.medicines.map((m) => ({
          name: `${m.brand || m.genericName}${m.strength ? ` ${m.strength}` : ''}`,
          genericName: m.genericName,
          dose: m.dose,
          times: m.schedule.times,
          days: m.schedule.days === 'daily' ? 'Daily' : m.schedule.days.join(', '),
        })),
        insurance: {
          providerName: state.policy.providerName,
          policyNumber: state.policy.policyNumber,
          remainingAnnual: Math.max(0, state.policy.annualLimit - usedAnnual),
          currency: state.policy.currency,
        },
        updatedAt: new Date().toISOString().slice(0, 10),
      };

      const res = await fetch('/api/share/card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ card: payload }),
      });
      const data = await res.json();
      if (!res.ok || !data.token) throw new Error(data.error || 'Could not create QR link.');
      const url = buildCardShareUrl(window.location.origin, data.token);
      const qrPng = await QRCode.toDataURL(url, { width: 220, margin: 2, color: { dark: '#1d1d1f', light: '#ffffff' } });
      setCardUrl(url);
      setCardQrData(qrPng);
    } catch {
      notify('Could not generate Health Card QR');
    } finally {
      setCardLoading(false);
    }
  }, [billEvaluations, notify, state]);

  const startPhoneSyncSession = useCallback(async () => {
    setSyncLoading(true);
    try {
      const res = await fetch('/api/sync/session', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.sessionId) throw new Error('Could not start phone link.');
      const url = buildPhoneUploadUrl(window.location.origin, data.sessionId);
      const qrPng = await QRCode.toDataURL(url, { width: 220, margin: 2, color: { dark: '#1d1d1f', light: '#ffffff' } });
      setSyncSessionId(data.sessionId);
      setSyncUrl(url);
      setSyncQrData(qrPng);
    } catch {
      notify('Could not start phone upload link');
    } finally {
      setSyncLoading(false);
    }
  }, [notify]);

  const startQrScanner = useCallback(async () => {
    stopScanCamera();
    setScanError(null);
    setScannedRaw(null);
    setScannedCard(null);

    if (!navigator.mediaDevices?.getUserMedia) {
      setScanError('Live camera scanner unavailable here. Upload a photo of the QR code below.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setScanCameraActive(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      });

      const tick = () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (video && canvas && video.videoWidth > 0 && video.videoHeight > 0) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(imgData.data, imgData.width, imgData.height);
            if (code?.data) {
              void handleDecodedPayload(code.data);
              return;
            }
          }
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      setScanError('Camera blocked or unavailable. Upload a screenshot or photo of the QR code below.');
    }
  }, [handleDecodedPayload, stopScanCamera]);

  async function handleDecodeQrImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setScanError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imgData.data, imgData.width, imgData.height);
        if (code?.data) {
          void handleDecodedPayload(code.data);
        } else {
          setScanError('No QR code detected in that image. Try a clearer, closer shot.');
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }

  useEffect(() => {
    if (!open) {
      stopScanCamera();
      return;
    }
    setTab(initialTab);
    void fetchWaStatus();
    if (initialTab === 'card') void generateCardQr();
    if (initialTab === 'phone') void startPhoneSyncSession();
    if (initialTab === 'scan') void startQrScanner();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab]);

  // Poll WhatsApp Baileys QR/connection state while the WhatsApp tab is open
  useEffect(() => {
    if (!open || tab !== 'whatsapp') return;
    const timer = window.setInterval(() => {
      void fetchWaStatus();
    }, 1800);
    return () => window.clearInterval(timer);
  }, [open, tab, fetchWaStatus]);

  // Poll Phone-to-Web upload session
  useEffect(() => {
    if (!open || tab !== 'phone' || !syncSessionId) return;
    const interval = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/sync/session/${encodeURIComponent(syncSessionId)}?consume=1`);
        if (!res.ok) return;
        const data = await res.json();
        if (data.status === 'uploaded' && Array.isArray(data.files)) {
          window.clearInterval(interval);
          notify('Photo received from phone — analyzing automatically…');
          onClose();
          openUploadWithSyncedFiles(data.files, data.notes || '');
        }
      } catch {
        // ignore transient poll failure
      }
    }, 2200);
    return () => window.clearInterval(interval);
  }, [open, tab, syncSessionId, notify, onClose, openUploadWithSyncedFiles]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopScanCamera();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, stopScanCamera]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#1d1d1f]/40 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Connect WhatsApp and QR"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          stopScanCamera();
          onClose();
        }
      }}
    >
      <div className="panel-enter flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-[24px] border border-[#d6d6d6] bg-white sm:rounded-[24px]">
        <div className="flex items-center justify-between gap-3 border-b border-[#e6e6e8] px-5 py-3.5">
          <div>
            <h2 className="text-[18px] font-semibold leading-[1.2] tracking-[-0.015em] text-[#1d1d1f]">
              {language === 'ne' ? 'WhatsApp र QR जडान' : 'Connect WhatsApp & QR'}
            </h2>
            <p className="text-[12px] text-[#707070]">
              {language === 'ne'
                ? 'एकपटक WhatsApp जोड्नुहोस् — डाक्टरको नम्बर बारम्बार लेख्नु पर्दैन।'
                : 'Link WhatsApp once, save your doctor, and share records safely.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              stopScanCamera();
              onClose();
            }}
            aria-label="Close"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#f5f5f7] text-[#1d1d1f] hover:bg-[#e6e6e8]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Clean 4-way switch */}
        <div className="border-b border-[#e6e6e8] px-5 py-2.5">
          <div className="grid grid-cols-4 gap-1 rounded-full bg-[#f5f5f7] p-1">
            {([
              { id: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
              { id: 'card', label: 'My Card', icon: QrCode },
              { id: 'phone', label: 'Phone', icon: Smartphone },
              { id: 'scan', label: 'Scan QR', icon: ScanLine },
            ] as const).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  stopScanCamera();
                  setTab(id);
                  if (id === 'card' && !cardQrData) void generateCardQr();
                  if (id === 'phone' && !syncQrData) void startPhoneSyncSession();
                  if (id === 'scan') void startQrScanner();
                }}
                className={`flex items-center justify-center gap-1 rounded-full py-1.5 text-[11px] font-medium transition-colors sm:text-[12px] ${
                  tab === id ? 'bg-white text-[#1d1d1f]' : 'text-[#707070] hover:text-[#1d1d1f]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {tab === 'whatsapp' && (
            <div className="space-y-4">
              {/* Saved doctor contact ONCE */}
              <div className="grid grid-cols-1 gap-2.5 rounded-[18px] bg-[#f5f5f7] p-3.5 sm:grid-cols-2">
                <div>
                  <label htmlFor="hub-doc-name" className="block text-[11px] font-medium text-[#707070]">
                    {language === 'ne' ? 'डाक्टरको नाम' : 'Saved doctor name'}
                  </label>
                  <input
                    id="hub-doc-name"
                    value={state.profile.doctorName || ''}
                    onChange={(e) => updateProfile({ doctorName: e.target.value })}
                    placeholder="Dr. Anil Koirala"
                    className="mt-1 w-full rounded-[10px] border border-[#d6d6d6] bg-white px-3 py-1.5 text-[13px] focus:border-[#0071e3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="hub-doc-wa" className="block text-[11px] font-medium text-[#707070]">
                    {language === 'ne' ? 'डाक्टरको WhatsApp नम्बर' : 'Saved doctor WhatsApp'}
                  </label>
                  <input
                    id="hub-doc-wa"
                    value={state.profile.doctorWhatsapp || ''}
                    onChange={(e) => updateProfile({ doctorWhatsapp: e.target.value })}
                    placeholder="+977 9841000000"
                    className="mt-1 w-full rounded-[10px] border border-[#d6d6d6] bg-white px-3 py-1.5 text-[13px] focus:border-[#0071e3] focus:outline-none"
                  />
                </div>
              </div>

              {/* Baileys Connection Status */}
              {waStatus.status === 'connected' ? (
                <div className="space-y-3 rounded-[20px] border border-[#15803d]/30 bg-[#f0fdf4] p-5 text-center">
                  <CheckCircle2 className="mx-auto h-8 w-8 text-[#15803d]" aria-hidden="true" />
                  <div>
                    <p className="text-[16px] font-semibold text-[#1d1d1f]">
                      {language === 'ne' ? 'WhatsApp जोडियो!' : 'WhatsApp connected'}
                    </p>
                    <p className="mt-0.5 text-[13px] text-[#707070]">
                      +{waStatus.phone || 'linked device'} · Direct sending & auto-saved doctor replies active.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={waBusy}
                    onClick={() => void handleWaDisconnect()}
                    className="rounded-full border border-[#d6d6d6] bg-white px-4 py-1.5 text-[12px] font-medium text-[#1d1d1f] hover:border-[#b64400] hover:text-[#b64400]"
                  >
                    Disconnect
                  </button>
                </div>
              ) : (
                <div className="space-y-3 text-center">
                  <div className="inline-flex rounded-full bg-[#f5f5f7] p-0.5">
                    <button
                      type="button"
                      onClick={() => setWaMode('qr')}
                      className={`rounded-full px-3.5 py-1 text-[12px] font-medium ${
                        waMode === 'qr' ? 'bg-white text-[#1d1d1f]' : 'text-[#707070]'
                      }`}
                    >
                      QR Code
                    </button>
                    <button
                      type="button"
                      onClick={() => setWaMode('code')}
                      className={`rounded-full px-3.5 py-1 text-[12px] font-medium ${
                        waMode === 'code' ? 'bg-white text-[#1d1d1f]' : 'text-[#707070]'
                      }`}
                    >
                      Pairing Code
                    </button>
                  </div>

                  {waMode === 'qr' ? (
                    <>
                      <p className="text-[13px] text-[#707070]">
                        {language === 'ne'
                          ? 'WhatsApp → Linked Devices खोलेर यो QR स्क्यान गर्नुहोस्।'
                          : 'Open WhatsApp → Linked Devices → Link a Device, then scan this QR.'}
                      </p>
                      <div className="mx-auto flex h-[220px] w-[220px] items-center justify-center rounded-[22px] bg-[#f5f5f7] p-3">
                        {waStatus.qrDataUrl ? (
                          <img src={waStatus.qrDataUrl} alt="WhatsApp Linked Devices QR" className="h-full w-full rounded-[14px]" />
                        ) : waBusy || waStatus.status === 'connecting' ? (
                          <div className="flex flex-col items-center gap-2 text-[12px] text-[#707070]">
                            <Loader2 className="h-6 w-6 animate-spin text-[#15803d]" aria-hidden="true" />
                            Generating QR…
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleWaConnect()}
                            className="inline-flex items-center gap-1.5 rounded-full bg-[#15803d] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#166534]"
                          >
                            <MessageCircle className="h-4 w-4" aria-hidden="true" />
                            {language === 'ne' ? 'WhatsApp QR देखाउनुहोस्' : 'Generate WhatsApp QR'}
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="space-y-3">
                      <p className="text-[13px] text-[#707070]">
                        Enter your own WhatsApp number to get an 8-digit Linked Devices pairing code.
                      </p>
                      <div className="flex gap-2">
                        <input
                          value={pairingPhone}
                          onChange={(e) => setPairingPhone(e.target.value)}
                          placeholder="+977 9841000000"
                          className="flex-1 rounded-full border border-[#d6d6d6] px-4 py-2 text-[13px] focus:border-[#0071e3] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={waBusy || !pairingPhone.trim()}
                          onClick={() => void handleWaConnect(pairingPhone.trim())}
                          className="shrink-0 rounded-full bg-[#15803d] px-4 py-2 text-[12px] font-medium text-white hover:bg-[#166534] disabled:opacity-45"
                        >
                          {waBusy ? 'Loading…' : 'Get code'}
                        </button>
                      </div>
                      {waStatus.pairingCode && (
                        <div className="rounded-[16px] bg-[#f5f5f7] py-4">
                          <p className="text-[11px] font-medium text-[#707070]">Enter in WhatsApp → Link with phone number</p>
                          <p className="mt-1 font-mono text-[26px] font-semibold tracking-[0.14em] text-[#1d1d1f]">
                            {waStatus.pairingCode}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {waStatus.lastError && (
                    <p className="text-[12px] font-medium text-[#b64400]">{waStatus.lastError}</p>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'card' && (
            <div className="space-y-4 text-center">
              <p className="text-[14px] text-[#707070]">
                Point any phone camera at this QR code to open {state.profile.fullName}&apos;s read-only emergency & medicine card.
              </p>
              <div className="mx-auto flex h-[220px] w-[220px] items-center justify-center rounded-[22px] bg-[#f5f5f7] p-3">
                {cardLoading ? (
                  <Loader2 className="h-6 w-6 animate-spin text-[#0071e3]" aria-hidden="true" />
                ) : cardQrData ? (
                  <img src={cardQrData} alt="Scannable Health Card QR Code" className="h-full w-full rounded-[14px]" />
                ) : (
                  <button
                    type="button"
                    onClick={() => void generateCardQr()}
                    className="rounded-full bg-[#0071e3] px-4 py-2 text-[13px] text-white"
                  >
                    Generate QR
                  </button>
                )}
              </div>
              {cardUrl && (
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(cardUrl);
                      notify('Health card link copied');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#86868b] px-4 py-1.5 text-[12px] text-[#1d1d1f] hover:border-[#1d1d1f]"
                  >
                    <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy link
                  </button>
                  <a
                    href={cardUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#0071e3] px-4 py-1.5 text-[12px] text-white hover:bg-[#0066cc]"
                  >
                    Preview card
                  </a>
                </div>
              )}
              <p className="text-[11px] text-[#707070]">Link expires automatically in 24 hours.</p>
            </div>
          )}

          {tab === 'phone' && (
            <div className="space-y-4 text-center">
              <p className="text-[14px] text-[#707070]">
                Scan with your phone camera, snap a prescription or bill, and it appears here automatically.
              </p>
              <div className="mx-auto flex h-[220px] w-[220px] items-center justify-center rounded-[22px] bg-[#f5f5f7] p-3">
                {syncLoading ? (
                  <Loader2 className="h-6 w-6 animate-spin text-[#0071e3]" aria-hidden="true" />
                ) : syncQrData ? (
                  <img src={syncQrData} alt="Scannable Phone Upload QR Code" className="h-full w-full rounded-[14px]" />
                ) : null}
              </div>
              <div className="inline-flex items-center gap-2 rounded-full bg-[#f5f5f7] px-4 py-1.5 text-[12px] font-medium text-[#1d1d1f]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0071e3]" aria-hidden="true" />
                Waiting for phone photo…
              </div>
              {syncUrl && (
                <div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(syncUrl);
                      notify('Phone upload link copied');
                    }}
                    className="text-[12px] text-[#0066cc] hover:underline"
                  >
                    Copy upload link
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'scan' && (
            <div className="space-y-3 text-center">
              <div className="relative h-[220px] overflow-hidden rounded-[20px] bg-[#1d1d1f]">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`h-full w-full object-cover ${scanCameraActive ? 'opacity-100' : 'opacity-0'}`}
                />
                <canvas ref={canvasRef} className="hidden" />
                {!scanCameraActive && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center text-white">
                    <Camera className="h-7 w-7 text-white/80" aria-hidden="true" />
                    <p className="mt-2 max-w-sm text-[13px] text-white/90">
                      {scanError || 'Point your camera at a SwasthyaSathi QR code.'}
                    </p>
                    <label className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#0071e3] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[#0066cc]">
                      <ImagePlus className="h-4 w-4" aria-hidden="true" />
                      <span>Upload QR photo</span>
                      <input type="file" accept="image/*" onChange={(e) => void handleDecodeQrImage(e)} className="sr-only" />
                    </label>
                  </div>
                )}
              </div>

              {scannedCard && (
                <div className="space-y-2 rounded-[18px] bg-[#f5f5f7] p-4 text-left">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#15803d]">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Health Card scanned
                      </p>
                      <h3 className="mt-0.5 text-[18px] font-semibold text-[#1d1d1f]">{scannedCard.fullName}</h3>
                      {scannedCard.allergies.length > 0 && (
                        <p className="text-[12px] font-semibold text-[#b64400]">
                          Allergy: {scannedCard.allergies.join(', ')}
                        </p>
                      )}
                    </div>
                    <SpeakButton id="scanned-qr-card" text={buildCardSpeechText(scannedCard, language)} language={language} compact />
                  </div>
                </div>
              )}

              {scannedRaw && !scannedCard && (
                <div className="rounded-[16px] bg-[#f5f5f7] p-3.5 text-left text-[13px]">
                  <p className="font-semibold text-[#1d1d1f]">Scanned value</p>
                  <p className="mt-1 break-all text-[#707070]">{scannedRaw}</p>
                </div>
              )}

              {scanError && scanCameraActive && <p className="text-[12px] text-[#b64400]">{scanError}</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
