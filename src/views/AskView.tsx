import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  MessageCircle,
  QrCode,
  Send,
  Trash2,
} from 'lucide-react';
import { useHealth } from '../context/HealthContext';
import { SpeakButton } from '../components/SpeakButton';
import { readAloud } from '../lib/tts';
import { buildDoctorQuestionSuggestions, detectEmergencyRedFlags } from '../lib/safetyGuard';
import { buildCardShareUrl, type SharedHealthCard } from '../lib/qrSync';
import {
  buildFullPatientContext,
  buildOfflineFallbackAnswer,
  chunksToSourceLabels,
  retrieveRagContext,
} from '../lib/rag';
import {
  buildDoctorWhatsappUrl,
  buildEscalationMessage,
  normalizeWhatsappNumber,
} from '../lib/whatsapp';
import type { ChatMessage } from '../lib/types';

type AskMode = 'chat' | 'doctor';

interface AssistantApiReply {
  replyType?: 'answered' | 'clarify' | 'escalate' | 'emergency';
  answered: boolean;
  confidence: 'high' | 'low';
  reply: string;
  reason?: string;
  doctorMessageDraft?: string;
  suggestedDoctorQuestions?: string[];
  emergency?: boolean;
  hotlines?: string[];
}

interface IncomingWaReply {
  id: string;
  from: string;
  text: string;
  timestamp: string;
}

export function AskView() {
  const {
    state,
    language,
    todaySlots,
    billEvaluations,
    askInitialMode,
    openQrModal,
    addChatMessage,
    markChatMessageEscalated,
    clearChatMessages,
    addDoctorConversation,
    updateDoctorConversationReply,
    removeDoctorConversation,
    notify,
  } = useHealth();

  const [mode, setMode] = useState<AskMode>(askInitialMode === 'doctor' ? 'doctor' : 'chat');
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  // Saved WhatsApp status
  const [waConnected, setWaConnected] = useState(false);
  const [waPhone, setWaPhone] = useState<string | null>(null);
  const [sendingWaId, setSendingWaId] = useState<string | null>(null);

  // Optional 24h QR card link
  const [includeQrLink, setIncludeQrLink] = useState(false);
  const [qrShareCache, setQrShareCache] = useState<Record<string, string>>({});
  const [qrGeneratingId, setQrGeneratingId] = useState<string | null>(null);

  // Doctor Log reply draft state
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [manualDoctorQuestion, setManualDoctorQuestion] = useState('');
  const [msgSources, setMsgSources] = useState<Record<string, string[]>>({});

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const processedReplyIdsRef = useRef<Set<string>>(new Set());

  const savedDoctorName = state.profile.doctorName || 'Doctor';
  const savedDoctorPhone = (state.profile.doctorWhatsapp || '').trim();
  const normalizedDoctorDigits = normalizeWhatsappNumber(savedDoctorPhone);
  const hasSavedDoctorPhone = Boolean(normalizedDoctorDigits);

  useEffect(() => {
    setMode(askInitialMode === 'doctor' ? 'doctor' : 'chat');
  }, [askInitialMode]);

  useEffect(() => {
    if (mode === 'chat') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [state.chatMessages.length, mode]);

  // Check Baileys WhatsApp connection status
  useEffect(() => {
    let active = true;
    const checkStatus = () => {
      fetch('/api/whatsapp/status')
        .then((r) => r.json())
        .then((d) => {
          if (!active) return;
          setWaConnected(d?.status === 'connected');
          setWaPhone(d?.phone || null);
        })
        .catch(() => {});
    };
    checkStatus();
    const timer = window.setInterval(checkStatus, 8000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // Auto-attach incoming WhatsApp doctor replies when on Doctor tab
  useEffect(() => {
    if (mode !== 'doctor' || !normalizedDoctorDigits) return;
    let active = true;
    const tail = normalizedDoctorDigits.slice(-8);

    const pollReplies = async () => {
      try {
        const res = await fetch('/api/whatsapp/replies');
        if (!res.ok) return;
        const data = (await res.json()) as { replies?: IncomingWaReply[] };
        if (!active || !Array.isArray(data.replies)) return;

        for (const r of data.replies) {
          if (!r?.id || processedReplyIdsRef.current.has(r.id)) continue;
          const fromDigits = String(r.from || '').replace(/\D+/g, '');
          if (!fromDigits.endsWith(tail)) continue;

          // Match to newest unanswered conversation
          const openConv = state.doctorConversations.find((c) => !c.doctorReply);
          if (openConv) {
            processedReplyIdsRef.current.add(r.id);
            updateDoctorConversationReply(openConv.id, r.text);
          }
        }
      } catch {
        // ignore transient network errors
      }
    };

    void pollReplies();
    const timer = window.setInterval(() => void pollReplies(), 6000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [mode, normalizedDoctorDigits, state.doctorConversations, updateDoctorConversationReply]);

  const doctorSuggestions = useMemo(
    () => buildDoctorQuestionSuggestions(state, language),
    [state, language],
  );

  const usedAnnual = useMemo(
    () =>
      state.policy.priorUsedAnnual +
      state.bills.reduce((acc, b) => acc + (billEvaluations.get(b.id)?.policyPays ?? 0), 0),
    [state.policy.priorUsedAnnual, state.bills, billEvaluations],
  );
  const remainingAnnual = Math.max(0, state.policy.annualLimit - usedAnnual);

  const createQrCardUrl = useCallback(
    async (cacheKey: string): Promise<string> => {
      if (qrShareCache[cacheKey]) return qrShareCache[cacheKey]!;
      setQrGeneratingId(cacheKey);
      try {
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
            remainingAnnual,
            currency: state.policy.currency,
          },
          updatedAt: new Date().toISOString().slice(0, 10),
        };
        const res = await fetch('/api/share/card', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ card: payload }),
        });
        const data = (await res.json()) as { token?: string; error?: string };
        if (!res.ok || !data.token) throw new Error(data.error || 'Could not create QR link.');
        const url = buildCardShareUrl(window.location.origin, data.token);
        setQrShareCache((prev) => ({ ...prev, [cacheKey]: url }));
        return url;
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Could not attach QR link');
        return '';
      } finally {
        setQrGeneratingId(null);
      }
    },
    [qrShareCache, state, remainingAnnual, notify],
  );

  const sendViaWhatsAppOrFallback = useCallback(
    async (
      key: string,
      questionText: string,
      messageText: string,
      qrUrl?: string,
      msgIdToMark?: string,
    ): Promise<boolean> => {
      if (!hasSavedDoctorPhone) {
        openQrModal('whatsapp');
        return false;
      }
      setSendingWaId(key);
      try {
        const res = await fetch('/api/whatsapp/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ to: savedDoctorPhone, text: messageText }),
        });
        const data = await res.json();

        const record = addDoctorConversation({
          doctorName: savedDoctorName,
          doctorWhatsapp: savedDoctorPhone,
          question: questionText,
          messageSent: messageText,
          qrCardUrl: qrUrl,
          channel: 'whatsapp',
        });
        if (msgIdToMark) {
          markChatMessageEscalated(msgIdToMark, record.id);
        }

        if (res.ok && data.ok) {
          setWaConnected(true);
          notify(
            language === 'ne'
              ? `${savedDoctorName} लाई सिधै WhatsApp पठाइयो`
              : `Sent directly to ${savedDoctorName} on WhatsApp`,
          );
          return true;
        }

        const url = data.fallbackUrl || buildDoctorWhatsappUrl(savedDoctorPhone, messageText);
        if (url) {
          window.open(url, '_blank', 'noopener,noreferrer');
          return true;
        }
        openQrModal('whatsapp');
        return false;
      } catch {
        const url = buildDoctorWhatsappUrl(savedDoctorPhone, messageText);
        if (url) {
          window.open(url, '_blank', 'noopener,noreferrer');
          return true;
        }
        openQrModal('whatsapp');
        return false;
      } finally {
        setSendingWaId(null);
      }
    },
    [
      addDoctorConversation,
      hasSavedDoctorPhone,
      language,
      markChatMessageEscalated,
      notify,
      openQrModal,
      savedDoctorName,
      savedDoctorPhone,
    ],
  );

  const askAssistant = useCallback(
    async (question: string, source: 'text' | 'voice'): Promise<ChatMessage | null> => {
      const trimmed = question.trim();
      if (!trimmed) return null;

      setChatError(null);
      setSending(true);
      addChatMessage({ role: 'user', text: trimmed, source });

      // Instant Emergency Red-Flag Shield (<1ms)
      const emergency = detectEmergencyRedFlags(trimmed);
      if (emergency.isEmergency) {
        const msg =
          language === 'ne'
            ? `${emergency.titleNe}: ${emergency.guidanceNe} (${emergency.hotlines.join(' · ')})`
            : `${emergency.titleEn}: ${emergency.guidanceEn} (${emergency.hotlines.join(' · ')})`;
        const aiMsg = addChatMessage({
          role: 'assistant',
          text: msg,
          source,
          replyType: 'emergency',
          answered: false,
          confidence: 'low',
          reason: emergency.titleEn,
          doctorMessageDraft: `URGENT: Patient reported "${trimmed.slice(0, 200)}". Emergency warning shown immediately.`,
          originalQuestion: trimmed,
        });
        setMsgSources((prev) => ({ ...prev, [aiMsg.id]: ['Emergency Safety Guard'] }));
        setSending(false);
        return aiMsg;
      }

      const historyPayload = state.chatMessages.slice(-8).map((m) => ({
        role: m.role,
        text: m.text,
      }));

      const ragChunks = retrieveRagContext(state, trimmed, 6);
      const summaryContext = buildFullPatientContext(state, billEvaluations, todaySlots);
      const sourceLabels = chunksToSourceLabels(ragChunks);

      try {
        const res = await fetch('/api/ai/assistant', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: trimmed,
            language,
            summaryContext,
            history: historyPayload,
          }),
        });
        const data = (await res.json()) as AssistantApiReply & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || 'Assistant could not answer right now.');
        }

        const replyType = data.emergency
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

        const shouldEscalate = replyType === 'escalate';
        const suggestedDoctorQuestions =
          shouldEscalate && Array.isArray(data.suggestedDoctorQuestions)
            ? data.suggestedDoctorQuestions.map(String).filter(Boolean).slice(0, 3)
            : undefined;

        const aiMsg = addChatMessage({
          role: 'assistant',
          text:
            data.reply ||
            (language === 'ne'
              ? 'कृपया आफ्नो प्रश्न अलि स्पष्टसँग भन्नुहोस्।'
              : 'Could you share a little more detail so I can help?'),
          source,
          replyType,
          answered: !shouldEscalate && replyType !== 'emergency',
          confidence: shouldEscalate ? 'low' : 'high',
          reason: shouldEscalate ? data.reason : undefined,
          doctorMessageDraft: shouldEscalate ? data.doctorMessageDraft : undefined,
          suggestedDoctorQuestions,
          originalQuestion: trimmed,
        });
        if (sourceLabels.length > 0 && replyType === 'answered') {
          setMsgSources((prev) => ({ ...prev, [aiMsg.id]: sourceLabels }));
        }
        return aiMsg;
      } catch {
        const fallback = buildOfflineFallbackAnswer(trimmed, state, language, billEvaluations);
        const aiMsg = addChatMessage({
          role: 'assistant',
          text: fallback.reply,
          source,
          replyType: fallback.answered ? 'answered' : 'clarify',
          answered: true,
          confidence: fallback.confidence,
          originalQuestion: trimmed,
        });
        if (fallback.sources.length > 0) {
          setMsgSources((prev) => ({ ...prev, [aiMsg.id]: ['Offline', ...fallback.sources] }));
        }
        return aiMsg;
      } finally {
        setSending(false);
      }
    },
    [addChatMessage, billEvaluations, language, state, todaySlots],
  );

  async function handleSubmitText(e: React.FormEvent) {
    e.preventDefault();
    readAloud.unlock();
    const q = input.trim();
    if (!q || sending) return;
    setInput('');
    await askAssistant(q, 'text');
  }

  function buildWhatsappTextForMsg(msg: ChatMessage, qrUrl?: string): string {
    return buildEscalationMessage({
      language,
      patientName: state.profile.fullName,
      patientId: state.profile.patientId,
      bloodGroup: state.profile.bloodGroup,
      allergies: state.allergies.map((a) => a.substance),
      medicines: state.medicines.map((m) => `${m.brand || m.genericName}${m.strength ? ` ${m.strength}` : ''}`),
      question: msg.originalQuestion || msg.text,
      aiReason: msg.reason,
      draftFromAi: msg.doctorMessageDraft,
      qrCardUrl: qrUrl,
    });
  }

  function renderEscalationCard(msg: ChatMessage) {
    const qrUrl = includeQrLink ? qrShareCache[msg.id] : undefined;
    const whatsappText = buildWhatsappTextForMsg(msg, qrUrl);
    const isSendingThis = sendingWaId === msg.id;

    return (
      <div className="mt-3 space-y-3 rounded-[20px] bg-[#f5f5f7] p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="text-[12px] font-semibold text-[#b64400]">
              {language === 'ne' ? 'डाक्टरसँग पुष्टि गर्नुहोस्' : 'Confirm with your doctor'}
            </p>
            {msg.reason && <p className="mt-0.5 text-[12px] text-[#707070]">{msg.reason}</p>}
          </div>
          {msg.whatsappSentId && (
            <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#15803d]">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              {language === 'ne' ? 'पठाइयो' : 'Logged'}
            </span>
          )}
        </div>

        {/* Saved doctor summary — no redundant empty number box */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-white px-3.5 py-2.5 text-[13px]">
          <div className="min-w-0 truncate">
            {hasSavedDoctorPhone ? (
              <span className="text-[#1d1d1f]">
                <span className="text-[#707070]">{language === 'ne' ? 'पठाउने:' : 'To:'}</span>{' '}
                <span className="font-medium">{savedDoctorName}</span> · {savedDoctorPhone}
              </span>
            ) : (
              <span className="text-[#b64400]">
                {language === 'ne' ? 'डाक्टरको नम्बर Connect बाट सुरक्षित गर्नुहोस्' : 'Save doctor number once in Connect'}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => openQrModal('whatsapp')}
            className="shrink-0 text-[12px] font-medium text-[#0066cc] hover:underline"
          >
            {waConnected
              ? language === 'ne' ? 'परिवर्तन' : 'Change'
              : language === 'ne' ? 'WhatsApp जोड्नुहोस्' : 'Link WhatsApp'}
          </button>
        </div>

        {msg.suggestedDoctorQuestions && msg.suggestedDoctorQuestions.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-[11px] font-medium text-[#707070]">
              {language === 'ne' ? 'डाक्टरलाई सोध्न सकिने प्रश्नहरू:' : 'Suggested questions to ask your doctor:'}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {msg.suggestedDoctorQuestions.map((sq) => (
                <button
                  key={sq}
                  type="button"
                  onClick={() => {
                    setManualDoctorQuestion(sq);
                    setMode('doctor');
                  }}
                  className="rounded-full border border-[#d6d6d6] bg-white px-3 py-1 text-left text-[12px] text-[#1d1d1f] transition-colors hover:border-[#15803d] hover:text-[#15803d]"
                >
                  {sq}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={isSendingThis}
            onClick={() =>
              void sendViaWhatsAppOrFallback(
                msg.id,
                msg.originalQuestion || msg.text,
                whatsappText,
                qrUrl,
                msg.id,
              )
            }
            className="inline-flex min-h-[38px] items-center gap-2 rounded-full bg-[#15803d] px-5 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#166534] disabled:opacity-60"
          >
            {isSendingThis ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <MessageCircle className="h-4 w-4" aria-hidden="true" />
            )}
            {waConnected
              ? language === 'ne' ? 'सिधै WhatsApp पठाउनुहोस्' : 'Send directly on WhatsApp'
              : language === 'ne' ? 'WhatsApp मा पठाउनुहोस्' : 'Send on WhatsApp'}
          </button>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-[#707070]">
            <input
              type="checkbox"
              checked={includeQrLink}
              onChange={(e) => {
                setIncludeQrLink(e.target.checked);
                if (e.target.checked && !qrShareCache[msg.id]) {
                  void createQrCardUrl(msg.id);
                }
              }}
              className="h-3.5 w-3.5 accent-[#0071e3]"
            />
            {qrGeneratingId === msg.id ? 'Creating link…' : language === 'ne' ? 'QR कार्ड जोड्नुहोस्' : 'Attach QR card'}
          </label>
        </div>
      </div>
    );
  }

  async function handleSendManualDoctorMessage() {
    const q = manualDoctorQuestion.trim();
    if (!q) return;
    const text = buildEscalationMessage({
      language,
      patientName: state.profile.fullName,
      patientId: state.profile.patientId,
      bloodGroup: state.profile.bloodGroup,
      allergies: state.allergies.map((a) => a.substance),
      medicines: state.medicines.map((m) => `${m.brand || m.genericName}${m.strength ? ` ${m.strength}` : ''}`),
      question: q,
      qrCardUrl: qrShareCache.manual,
    });
    const ok = await sendViaWhatsAppOrFallback('manual', q, text, qrShareCache.manual);
    if (ok) setManualDoctorQuestion('');
  }

  return (
    <div className="bg-white">
      {/* Compact Top Bar — Chat | Doctor */}
      <section className="border-b border-[#e6e6e8] bg-white px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-[920px] items-center justify-between gap-3">
          <h1 className="text-[18px] font-semibold tracking-[-0.015em] text-[#1d1d1f] sm:text-[20px]">
            {language === 'ne' ? 'च्याट र डाक्टर' : 'Chat & doctor'}
          </h1>

          <div className="inline-flex shrink-0 rounded-full bg-[#f5f5f7] p-0.5" role="tablist" aria-label="Assistant mode">
            {([
              { id: 'chat', label: language === 'ne' ? 'च्याट' : 'Chat' },
              {
                id: 'doctor',
                label: language === 'ne' ? `डाक्टर (${state.doctorConversations.length})` : `Doctor (${state.doctorConversations.length})`,
              },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={mode === tab.id}
                onClick={() => setMode(tab.id)}
                className={`whitespace-nowrap rounded-full px-4 py-1.5 text-[12px] font-medium transition-colors ${
                  mode === tab.id ? 'bg-white text-[#1d1d1f]' : 'text-[#707070] hover:text-[#1d1d1f]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Studio Mist Workspace */}
      <section className="bg-[#f5f5f7] px-3 py-3 sm:px-6 sm:py-5">
        <div className="mx-auto max-w-[920px]">
          {/* ================= CHAT MODE ================= */}
          {mode === 'chat' && (
            <div className="flex h-[calc(100dvh-180px)] min-h-[380px] flex-col overflow-hidden rounded-[24px] bg-white md:h-[calc(100dvh-140px)]">
              <div className="flex items-center justify-between border-b border-[#e6e6e8] px-4 py-2.5 sm:px-6">
                <p className="text-[12px] text-[#707070]">
                  {language === 'ne'
                    ? 'औषधि, मात्रा, रिपोर्ट वा बीमाबारे जुनसुकै प्रश्न सोध्नुहोस्'
                    : 'Ask freely about medicines, doses, swaps, reports, or bills'}
                </p>
                {state.chatMessages.length > 0 && (
                  <button
                    type="button"
                    onClick={clearChatMessages}
                    className="text-[12px] text-[#707070] hover:text-[#1d1d1f]"
                  >
                    Clear
                  </button>
                )}
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
                {state.chatMessages.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center text-center">
                    <p className="max-w-[380px] text-[15px] leading-[1.55] text-[#707070]">
                      {language === 'ne'
                        ? 'आफ्नो औषधि, मात्रा, रिपोर्ट वा बिलबारे जुनसुकै प्रश्न लेख्नुहोस्। साँच्चै डाक्टरको सल्लाह चाहिने बेला मात्र WhatsApp बाट सोध्न सुझाव आउँछ।'
                        : 'Ask anything about your medicines, doses, reports, or bills. We answer directly and only suggest WhatsApp when a doctor truly needs to confirm.'}
                    </p>
                  </div>
                ) : (
                  state.chatMessages.map((msg) => {
                    const shouldShowEscalation =
                      msg.role === 'assistant' &&
                      (msg.replyType === 'escalate' || (!msg.replyType && msg.answered === false));

                    return (
                      <div
                        key={msg.id}
                        className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[88%] rounded-[22px] px-5 py-3.5 sm:max-w-[78%] ${
                            msg.role === 'user'
                              ? 'bg-[#0071e3] text-white'
                              : 'border border-[#e6e6e8] bg-white text-[#1d1d1f]'
                          }`}
                        >
                          <p className="whitespace-pre-wrap text-[15px] leading-[1.5]">{msg.text}</p>
                          <div className="mt-2 flex flex-wrap items-center gap-3">
                            <span
                              className={`text-[11px] ${
                                msg.role === 'user' ? 'text-white/80' : 'text-[#707070]'
                              }`}
                            >
                              {msg.source === 'voice' ? 'Voice · ' : ''}
                              {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                            {msg.role === 'assistant' && (
                              <SpeakButton
                                id={`chat-${msg.id}`}
                                text={msg.text}
                                language={language}
                                label={language === 'ne' ? 'सुन्नुहोस्' : 'Listen'}
                                compact
                              />
                            )}
                          </div>
                          {msg.role === 'assistant' && msgSources[msg.id]?.length ? (
                            <p className="mt-2 text-[11px] text-[#707070]">
                              <span className="font-medium text-[#1d1d1f]">From your file:</span>{' '}
                              {msgSources[msg.id]!.join(' · ')}
                            </p>
                          ) : null}
                          {shouldShowEscalation && renderEscalationCard(msg)}
                        </div>
                      </div>
                    );
                  })
                )}

                {sending && (
                  <div className="flex items-center gap-2 text-[13px] text-[#707070]">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    {language === 'ne' ? 'रेकर्ड जाँच हुँदैछ…' : 'Checking your records…'}
                  </div>
                )}

                {chatError && (
                  <p className="text-[13px] font-medium text-[#b64400]">{chatError}</p>
                )}
                <div ref={chatEndRef} />
              </div>

              <form onSubmit={handleSubmitText} className="flex items-center gap-2.5 border-t border-[#e6e6e8] bg-[#fafafc] px-4 py-3.5 sm:px-6">
                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={
                    language === 'ne'
                      ? 'औषधि, रिपोर्ट वा बीमाबारे लेख्नुहोस्…'
                      : 'Ask about your medicines, reports, or insurance…'
                  }
                  className="flex-1 rounded-full border border-[#d6d6d6] bg-white px-4 py-2.5 text-[15px] text-[#1d1d1f] focus:border-[#0071e3] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || !input.trim()}
                  aria-label="Send message"
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#0071e3] text-white transition-colors hover:bg-[#0066cc] disabled:opacity-40"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
            </div>
          )}

          {/* ================= DOCTOR CONVERSATIONS & SMART SUGGESTIONS ================= */}
          {mode === 'doctor' && (
            <div className="space-y-5">
              <div className="rounded-[24px] bg-white p-5 sm:p-6">
                {/* Compact Saved Doctor + WhatsApp Connection Row */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[15px] font-semibold text-[#1d1d1f]">{savedDoctorName}</p>
                    <p className="text-[13px] text-[#707070]">
                      {hasSavedDoctorPhone
                        ? savedDoctorPhone
                        : language === 'ne'
                          ? 'डाक्टरको WhatsApp नम्बर सुरक्षित छैन'
                          : 'No doctor WhatsApp number saved yet'}
                      {waConnected && waPhone ? ` · Linked (${waPhone})` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openQrModal('whatsapp')}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-[12px] font-medium transition-colors ${
                      waConnected
                        ? 'border border-[#d6d6d6] bg-[#f5f5f7] text-[#15803d] hover:bg-white'
                        : 'bg-[#0071e3] text-white hover:bg-[#0066cc]'
                    }`}
                  >
                    <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                    {waConnected
                      ? language === 'ne' ? 'WhatsApp जोडियो' : 'WhatsApp linked'
                      : language === 'ne' ? 'WhatsApp जोड्नुहोस्' : 'Connect WhatsApp'}
                  </button>
                </div>

                {/* Context-aware suggested questions ONLY inside the Doctor tab */}
                {doctorSuggestions.length > 0 && (
                  <div className="mt-5 border-t border-[#e6e6e8] pt-4">
                    <p className="text-[12px] font-medium text-[#707070]">
                      {language === 'ne'
                        ? 'तपाईंको रेकर्ड अनुसार डाक्टरलाई सोध्न सकिने प्रश्नहरू'
                        : 'Suggested questions for your doctor (from your records)'}
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {doctorSuggestions.map((sq) => (
                        <button
                          key={sq}
                          type="button"
                          onClick={() => setManualDoctorQuestion(sq)}
                          className="rounded-full border border-[#d6d6d6] bg-[#f5f5f7] px-3.5 py-1.5 text-left text-[13px] text-[#1d1d1f] transition-colors hover:border-[#0071e3] hover:bg-white"
                        >
                          {sq}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Direct message to saved doctor */}
                <div className="mt-5 flex flex-col gap-2.5 sm:flex-row">
                  <input
                    value={manualDoctorQuestion}
                    onChange={(e) => setManualDoctorQuestion(e.target.value)}
                    placeholder={
                      language === 'ne'
                        ? 'डाक्टरलाई WhatsApp मा सोध्नुहोस्…'
                        : 'Ask your doctor on WhatsApp…'
                    }
                    className="flex-1 rounded-full border border-[#d6d6d6] px-4 py-2.5 text-[14px] focus:border-[#0071e3] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!manualDoctorQuestion.trim() || sendingWaId === 'manual'}
                    onClick={() => void handleSendManualDoctorMessage()}
                    className="inline-flex shrink-0 items-center justify-center gap-2 rounded-full bg-[#15803d] px-5 py-2.5 text-[13px] font-medium text-white hover:bg-[#166534] disabled:opacity-40"
                  >
                    {sendingWaId === 'manual' ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <MessageCircle className="h-4 w-4" aria-hidden="true" />
                    )}
                    {waConnected ? 'Send directly' : 'Send on WhatsApp'}
                  </button>
                </div>
              </div>

              {/* Saved doctor threads */}
              <div className="space-y-4 rounded-[28px] bg-white p-6 sm:p-7">
                <h3 className="text-[19px] font-semibold text-[#1d1d1f]">
                  Saved doctor conversations ({state.doctorConversations.length})
                </h3>
                {state.doctorConversations.length === 0 ? (
                  <p className="py-6 text-[14px] text-[#707070]">
                    No WhatsApp doctor conversations or recorded visits yet. Link WhatsApp once above to send and receive replies automatically.
                  </p>
                ) : (
                  <ul className="divide-y divide-[#e6e6e8]">
                    {state.doctorConversations.map((conv) => (
                      <li key={conv.id} className="space-y-3 py-5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="text-[16px] font-semibold text-[#1d1d1f]">{conv.question}</p>
                            <p className="mt-0.5 text-[12px] text-[#707070]">
                              {conv.doctorName} · {conv.channel === 'note' ? 'Recorded visit' : conv.doctorWhatsapp || 'WhatsApp'} · {conv.createdAt.slice(0, 10)}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-[12px] font-semibold ${
                                conv.status === 'answered' ? 'text-[#15803d]' : 'text-[#b64400]'
                              }`}
                            >
                              {conv.channel === 'note'
                                ? 'Saved'
                                : conv.status === 'answered'
                                  ? 'Answered'
                                  : 'Sent on WhatsApp'}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeDoctorConversation(conv.id)}
                              aria-label="Delete conversation"
                              className="flex h-8 w-8 items-center justify-center rounded-full text-[#707070] hover:bg-[#f5f5f7] hover:text-[#1d1d1f]"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </div>

                        {conv.qrCardUrl && (
                          <p className="text-[12px] text-[#0066cc]">
                            Attached QR card:{' '}
                            <a href={conv.qrCardUrl} target="_blank" rel="noopener noreferrer" className="hover:underline">
                              {conv.qrCardUrl}
                            </a>
                          </p>
                        )}

                        {conv.doctorReply ? (
                          <div className="rounded-[16px] bg-[#f5f5f7] px-4 py-3">
                            <p className="text-[12px] font-medium text-[#707070]">Doctor reply</p>
                            <p className="mt-1 text-[14px] text-[#1d1d1f]">{conv.doctorReply}</p>
                            <div className="mt-2">
                              <SpeakButton
                                id={`docreply-${conv.id}`}
                                text={conv.doctorReply}
                                language={language}
                                label="Listen"
                                compact
                              />
                            </div>
                          </div>
                        ) : conv.channel !== 'note' ? (
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <input
                              value={replyDrafts[conv.id] || ''}
                              onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [conv.id]: e.target.value }))}
                              placeholder="Replies auto-save when linked, or paste doctor reply here…"
                              className="flex-1 rounded-full border border-[#d6d6d6] px-4 py-2 text-[13px] focus:border-[#0071e3] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const text = (replyDrafts[conv.id] || '').trim();
                                if (!text) return;
                                updateDoctorConversationReply(conv.id, text);
                                setReplyDrafts((prev) => ({ ...prev, [conv.id]: '' }));
                              }}
                              className="shrink-0 rounded-full bg-[#0071e3] px-4 py-2 text-[12px] font-medium text-white hover:bg-[#0066cc]"
                            >
                              Save reply
                            </button>
                          </div>
                        ) : (
                          <p className="line-clamp-3 rounded-[16px] bg-[#f5f5f7] px-4 py-3 text-[13px] text-[#707070]">
                            {conv.messageSent}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
