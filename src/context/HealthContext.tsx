import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { Allergy, Language, Medicine, PackCheckInput, PackCheckRecord, ReminderEvent } from '../lib/schemas';
import type {
  AppState,
  BillingRecord,
  ChatMessage,
  DoctorConversation,
  DocumentAnalysisResult,
  InsurancePolicy,
  LabReportItem,
  NavTab,
  PatientProfile,
  VisitNote,
} from '../lib/types';
import { createInitialAppState, makeId } from '../lib/seedData';
import { evaluateAllBills } from '../lib/insurance';
import { evaluatePackCheck, getHighRiskEntry } from '../lib/safety';
import { buildTodaySlots, getNepalParts, type TodayDoseSlot } from '../lib/time';

const STORAGE_KEY = 'swasthyasathi-clean-state-v1';

function loadState(): AppState {
  if (typeof window === 'undefined') return createInitialAppState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialAppState();
    const parsed = JSON.parse(raw) as AppState;
    if (!parsed?.profile || !parsed?.policy || !Array.isArray(parsed.medicines)) {
      return createInitialAppState();
    }
    return {
      ...parsed,
      profile: {
        ...parsed.profile,
        doctorName: parsed.profile.doctorName ?? 'Dr. Anil Koirala',
        doctorWhatsapp: parsed.profile.doctorWhatsapp ?? '',
      },
      chatMessages: Array.isArray(parsed.chatMessages)
        ? parsed.chatMessages.map((m) => {
            if (m.role !== 'assistant' || m.replyType) return m;
            const q = String(m.originalQuestion || '').trim();
            const r = String(m.reason || '');
            const t = String(m.text || '');
            const isNonClinicalNoise =
              m.answered === false &&
              (q.length < 12 ||
                /\b(can you see|my camera|hear me|cut off|incomplete|greeting|does not show any medicine)\b/i.test(
                  `${q} ${r} ${t}`,
                ));
            return isNonClinicalNoise
              ? { ...m, replyType: 'clarify' as const, answered: true, confidence: 'high' as const, reason: undefined }
              : m;
          })
        : [],
      doctorConversations: Array.isArray(parsed.doctorConversations) ? parsed.doctorConversations : [],
    };
  } catch {
    return createInitialAppState();
  }
}

export interface SaveDivisionPayload {
  title: string;
  analysis: DocumentAnalysisResult;
  includePatient: boolean;
  includeMedicineIndexes: number[];
  includeLabIndexes: number[];
  includeVisit: boolean;
  includeBill: boolean;
}

export type QrHubTab = 'whatsapp' | 'card' | 'phone' | 'scan';

export interface SyncedUploadPayload {
  files: Array<{ name: string; mimeType: string; data: string }>;
  notes: string;
}

interface HealthContextValue {
  state: AppState;
  language: Language;
  activeTab: NavTab;
  setActiveTab: (tab: NavTab) => void;
  simpleMode: boolean;
  setSimpleMode: (val: boolean) => void;
  uploadModalOpen: boolean;
  uploadInitialMode: 'upload' | 'camera';
  openUploadModal: (mode?: 'upload' | 'camera') => void;
  closeUploadModal: () => void;
  qrModalOpen: boolean;
  qrInitialTab: QrHubTab;
  openQrModal: (tab?: QrHubTab) => void;
  closeQrModal: () => void;
  syncedUploadPayload: SyncedUploadPayload | null;
  openUploadWithSyncedFiles: (files: SyncedUploadPayload['files'], notes: string) => void;
  consumeSyncedUploadPayload: () => void;
  todaySlots: TodayDoseSlot[];
  billEvaluations: ReturnType<typeof evaluateAllBills>;
  toastMessage: string | null;
  notify: (msg: string) => void;
  setLanguage: (lang: Language) => void;
  updateProfile: (patch: Partial<PatientProfile>) => void;
  addAllergy: (substance: string, reaction: string) => void;
  removeAllergy: (id: string) => void;
  logDose: (slot: TodayDoseSlot, status: ReminderEvent['status']) => void;
  addMedicine: (med: Omit<Medicine, 'id' | 'createdAt' | 'updatedAt'>) => void;
  removeMedicine: (id: string) => void;
  runPackCheck: (medicineId: string, input: PackCheckInput) => { record: PackCheckRecord; reasons: string[] } | null;
  addLabReport: (item: Omit<LabReportItem, 'id'>) => void;
  removeLabReport: (id: string) => void;
  updatePolicy: (patch: Partial<InsurancePolicy>) => void;
  updateBill: (id: string, patch: Partial<BillingRecord>) => void;
  addBill: (bill: Omit<BillingRecord, 'id'>) => void;
  removeBill: (id: string) => void;
  applyDocumentDivision: (payload: SaveDivisionPayload) => void;
  askInitialMode: 'chat' | 'live' | 'doctor';
  openAsk: (mode?: 'chat' | 'live' | 'doctor') => void;
  addChatMessage: (msg: Omit<ChatMessage, 'id' | 'timestamp'> & { id?: string }) => ChatMessage;
  markChatMessageEscalated: (messageId: string, doctorConvId: string) => void;
  clearChatMessages: () => void;
  addDoctorConversation: (conv: Omit<DoctorConversation, 'id' | 'createdAt' | 'status'>) => DoctorConversation;
  addVisitNote: (note: { diagnosis: string; advice: string[]; followUpDate?: string; doctorName?: string; clinicName?: string }) => void;
  updateDoctorConversationReply: (id: string, reply: string) => void;
  removeDoctorConversation: (id: string) => void;
  resetDemoData: () => void;
}

const HealthContext = createContext<HealthContextValue | null>(null);

export function HealthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AppState>(loadState);
  const [activeTab, setActiveTab] = useState<NavTab>('today');
  const [simpleMode, setSimpleMode] = useState(false);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadInitialMode, setUploadInitialMode] = useState<'upload' | 'camera'>('upload');
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrInitialTab, setQrInitialTab] = useState<QrHubTab>('whatsapp');
  const [syncedUploadPayload, setSyncedUploadPayload] = useState<SyncedUploadPayload | null>(null);
  const [askInitialMode, setAskInitialMode] = useState<'chat' | 'live' | 'doctor'>('chat');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
  }, [state]);

  const notify = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const openUploadModal = useCallback((mode: 'upload' | 'camera' = 'upload') => {
    setUploadInitialMode(mode);
    setUploadModalOpen(true);
  }, []);

  const closeUploadModal = useCallback(() => {
    setUploadModalOpen(false);
  }, []);

  const openQrModal = useCallback((tab: QrHubTab = 'whatsapp') => {
    setQrInitialTab(tab);
    setQrModalOpen(true);
  }, []);

  const closeQrModal = useCallback(() => {
    setQrModalOpen(false);
  }, []);

  const openUploadWithSyncedFiles = useCallback((files: SyncedUploadPayload['files'], notes: string) => {
    setSyncedUploadPayload({ files, notes });
    setUploadInitialMode('upload');
    setUploadModalOpen(true);
  }, []);

  const consumeSyncedUploadPayload = useCallback(() => {
    setSyncedUploadPayload(null);
  }, []);

  const language = state.profile.language;

  const todaySlots = useMemo(
    () => buildTodaySlots(state.medicines, state.reminderEvents),
    [state.medicines, state.reminderEvents],
  );

  const billEvaluations = useMemo(
    () => evaluateAllBills(state.bills, state.policy),
    [state.bills, state.policy],
  );

  const setLanguage = useCallback((lang: Language) => {
    setState((prev) => ({ ...prev, profile: { ...prev.profile, language: lang } }));
  }, []);

  const updateProfile = useCallback((patch: Partial<PatientProfile>) => {
    setState((prev) => ({ ...prev, profile: { ...prev.profile, ...patch } }));
  }, []);

  const addAllergy = useCallback((substance: string, reaction: string) => {
    const trimmed = substance.trim();
    if (!trimmed) return;
    setState((prev) => {
      if (prev.allergies.some((a) => a.substance.toLowerCase() === trimmed.toLowerCase())) return prev;
      const next: Allergy = {
        id: makeId('alg'),
        substance: trimmed,
        note: reaction.trim() || 'Recorded sensitivity',
        createdAt: new Date().toISOString(),
      };
      return { ...prev, allergies: [next, ...prev.allergies] };
    });
    notify(`Added allergy: ${trimmed}`);
  }, [notify]);

  const removeAllergy = useCallback((id: string) => {
    setState((prev) => ({ ...prev, allergies: prev.allergies.filter((a) => a.id !== id) }));
  }, []);

  const logDose = useCallback((slot: TodayDoseSlot, status: ReminderEvent['status']) => {
    setState((prev) => {
      const filtered = prev.reminderEvents.filter(
        (ev) => !(ev.medicineId === slot.medicine.id && ev.slotKey === slot.slotKey),
      );
      const nextEvent: ReminderEvent = {
        id: makeId('dose'),
        medicineId: slot.medicine.id,
        slotKey: slot.slotKey,
        dueAt: slot.dueAtUtc,
        status,
        respondedAt: new Date().toISOString(),
        idempotencyKey: makeId('idem'),
      };
      return { ...prev, reminderEvents: [nextEvent, ...filtered] };
    });
    notify(status === 'taken' ? `Marked ${slot.medicine.brand || slot.medicine.genericName} as taken` : `Skipped ${slot.medicine.brand || slot.medicine.genericName}`);
  }, [notify]);

  const addMedicine = useCallback((med: Omit<Medicine, 'id' | 'createdAt' | 'updatedAt'>) => {
    const now = new Date().toISOString();
    setState((prev) => ({
      ...prev,
      medicines: [{ ...med, id: makeId('med'), createdAt: now, updatedAt: now }, ...prev.medicines],
    }));
    notify(`Added ${med.brand || med.genericName}`);
  }, [notify]);

  const removeMedicine = useCallback((id: string) => {
    setState((prev) => ({ ...prev, medicines: prev.medicines.filter((m) => m.id !== id) }));
  }, []);

  const runPackCheck = useCallback((medicineId: string, input: PackCheckInput): { record: PackCheckRecord; reasons: string[] } | null => {
    const med = state.medicines.find((m) => m.id === medicineId);
    if (!med) return null;
    const evaluation = evaluatePackCheck(med, input, state.allergies);
    const record: PackCheckRecord = {
      id: makeId('chk'),
      medicineId: med.id,
      medicineName: med.brand || med.genericName,
      pack: input,
      result: evaluation.result,
      allergyCheck: evaluation.allergy.result,
      matchedAllergies: evaluation.allergy.matchedAllergies,
      sameMedicineDifferentCompany: evaluation.sameMedicineDifferentCompany,
      isHighRisk: evaluation.isHighRisk,
      ruleVersion: evaluation.ruleVersion,
      createdAt: new Date().toISOString(),
      idempotencyKey: makeId('pkidem'),
    };
    setState((prev) => ({ ...prev, packChecks: [record, ...prev.packChecks].slice(0, 40) }));
    return { record, reasons: evaluation.reasons };
  }, [state.allergies, state.medicines]);

  const addLabReport = useCallback((item: Omit<LabReportItem, 'id'>) => {
    setState((prev) => ({
      ...prev,
      labReports: [{ ...item, id: makeId('lab') }, ...prev.labReports],
    }));
    notify(`Added lab result: ${item.testName}`);
  }, [notify]);

  const removeLabReport = useCallback((id: string) => {
    setState((prev) => ({ ...prev, labReports: prev.labReports.filter((r) => r.id !== id) }));
  }, []);

  const updatePolicy = useCallback((patch: Partial<InsurancePolicy>) => {
    setState((prev) => ({ ...prev, policy: { ...prev.policy, ...patch } }));
    notify('Insurance policy updated');
  }, [notify]);

  const updateBill = useCallback((id: string, patch: Partial<BillingRecord>) => {
    setState((prev) => ({
      ...prev,
      bills: prev.bills.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    }));
  }, []);

  const addBill = useCallback((bill: Omit<BillingRecord, 'id'>) => {
    setState((prev) => ({
      ...prev,
      bills: [{ ...bill, id: makeId('bill') }, ...prev.bills],
    }));
    notify(`Added bill from ${bill.providerName}`);
  }, [notify]);

  const removeBill = useCallback((id: string) => {
    setState((prev) => ({ ...prev, bills: prev.bills.filter((b) => b.id !== id) }));
  }, []);

  const applyDocumentDivision = useCallback((payload: SaveDivisionPayload) => {
    const { analysis, includePatient, includeMedicineIndexes, includeLabIndexes, includeVisit, includeBill, title } = payload;
    const docId = makeId('doc');
    const nowIso = new Date().toISOString();
    const today = getNepalParts().dateKey;

    setState((prev) => {
      let nextProfile = prev.profile;
      let nextAllergies = prev.allergies;

      if (includePatient && analysis.patient) {
        const p = analysis.patient;
        nextProfile = {
          ...prev.profile,
          fullName: p.fullName?.trim() || prev.profile.fullName,
          ageYears: typeof p.ageYears === 'number' && p.ageYears > 0 ? p.ageYears : prev.profile.ageYears,
          sex: p.sex?.trim() || prev.profile.sex,
          patientId: p.patientId?.trim() || prev.profile.patientId,
          bloodGroup: p.bloodGroup?.trim() || prev.profile.bloodGroup,
          phone: p.phone?.trim() || prev.profile.phone,
          hospitalName: p.hospitalName?.trim() || prev.profile.hospitalName,
        };
        if (Array.isArray(p.allergies)) {
          for (const alg of p.allergies) {
            const clean = alg.trim();
            if (clean && !nextAllergies.some((a) => a.substance.toLowerCase() === clean.toLowerCase())) {
              nextAllergies = [
                { id: makeId('alg'), substance: clean, note: 'Detected from uploaded document', createdAt: nowIso },
                ...nextAllergies,
              ];
            }
          }
        }
      }

      const addedMeds: Medicine[] = [];
      if (Array.isArray(analysis.medicines)) {
        for (const idx of includeMedicineIndexes) {
          const item = analysis.medicines[idx];
          if (!item) continue;
          const isWeekly =
            (item.days || '').toLowerCase().includes('week') ||
            (item.days || '').toLowerCase() === 'sun' ||
            Boolean(getHighRiskEntry(item.genericName)?.weeklyOnlyWarning);
          const times = Array.isArray(item.times) && item.times.length > 0 ? item.times : ['08:00'];
          addedMeds.push({
            id: makeId('med'),
            visitId: null,
            genericName: item.genericName.toLowerCase().trim(),
            strength: item.strength?.trim() || 'unspecified',
            releaseType: item.releaseType || 'unknown',
            form: 'tablet',
            brand: item.brand?.trim() || null,
            company: null,
            purpose: item.purpose?.trim() || item.instructions?.trim() || null,
            dose: item.dose.trim(),
            schedule: {
              times,
              days: isWeekly ? ['sun'] : 'daily',
            },
            durationDays: typeof item.durationDays === 'number' ? item.durationDays : null,
            sideEffects: [],
            ingredients: [item.genericName.toLowerCase().trim()],
            source: 'prescription_confirmed',
            needsDoctorCheck: item.confidence < 0.75,
            status: 'active',
            stockCount: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
      }

      const addedLabs: LabReportItem[] = [];
      if (Array.isArray(analysis.labReports)) {
        for (const idx of includeLabIndexes) {
          const r = analysis.labReports[idx];
          if (!r) continue;
          addedLabs.push({
            id: makeId('lab'),
            panelName: r.panelName?.trim() || 'Lab Report',
            testName: r.testName.trim(),
            value: String(r.value).trim(),
            unit: r.unit?.trim() || '',
            referenceRange: r.referenceRange?.trim() || '—',
            status: r.status || 'normal',
            note: r.note?.trim() || '',
            reportDate: r.reportDate?.trim() || today,
            sourceDocId: docId,
          });
        }
      }

      let nextVisits = prev.visits;
      if (includeVisit && analysis.visit && (analysis.visit.diagnosis || analysis.visit.doctorName)) {
        const v: VisitNote = {
          id: makeId('visit'),
          visitDate: analysis.visit.visitDate?.trim() || today,
          doctorName: analysis.visit.doctorName?.trim() || 'Attending Physician',
          clinicName: analysis.visit.clinicName?.trim() || nextProfile.hospitalName || 'Clinic',
          diagnosis: analysis.visit.diagnosis?.trim() || 'Follow-up consultation',
          advice: Array.isArray(analysis.visit.advice) ? analysis.visit.advice : [],
          followUpDate: analysis.visit.followUpDate?.trim() || '',
          sourceDocId: docId,
        };
        nextVisits = [v, ...prev.visits];
      }

      let nextBills = prev.bills;
      if (includeBill && analysis.billing && Array.isArray(analysis.billing.items) && analysis.billing.items.length > 0) {
        const b = analysis.billing;
        const items = b.items!.map((it) => ({
          id: makeId('bi'),
          description: it.description,
          category: it.category,
          quantity: Math.max(1, it.quantity || 1),
          unitPrice: typeof it.unitPrice === 'number' && it.unitPrice > 0 ? it.unitPrice : it.amount,
          amount: it.amount,
        }));
        const sum = items.reduce((acc, it) => acc + it.amount, 0);
        const newBill: BillingRecord = {
          id: makeId('bill'),
          providerName: b.providerName?.trim() || nextProfile.hospitalName || 'Hospital',
          invoiceNumber: b.invoiceNumber?.trim() || `INV-${Date.now().toString().slice(-5)}`,
          billDate: b.billDate?.trim() || today,
          currency: b.currency?.trim() || prev.policy.currency,
          encounterType: b.encounterType || 'opd',
          diagnosisMentioned: b.diagnosisMentioned?.trim() || analysis.visit?.diagnosis?.trim() || '',
          hasItemizedReceipt: Boolean(b.hasItemizedReceipt ?? items.length > 0),
          hasDoctorStamp: Boolean(b.hasDoctorStamp ?? false),
          hasPrescriptionAttached: addedMeds.length > 0,
          preAuthObtained: false,
          taxAmount: b.taxAmount || 0,
          discountAmount: b.discountAmount || 0,
          totalAmount: typeof b.totalAmount === 'number' && b.totalAmount > 0 ? b.totalAmount : sum,
          claimStatus: 'draft',
          items,
          sourceDocId: docId,
        };
        nextBills = [newBill, ...prev.bills];
      }

      return {
        ...prev,
        profile: nextProfile,
        allergies: nextAllergies,
        medicines: [...addedMeds, ...prev.medicines],
        labReports: [...addedLabs, ...prev.labReports],
        visits: nextVisits,
        bills: nextBills,
        savedDocuments: [
          {
            id: docId,
            title: title || 'Uploaded Medical Packet',
            uploadedAt: today,
            documentTypes: analysis.documentTypes,
            summary: analysis.summary,
          },
          ...prev.savedDocuments,
        ],
      };
    });

    const parts: string[] = [];
    if (includeMedicineIndexes.length) parts.push(`${includeMedicineIndexes.length} meds`);
    if (includeLabIndexes.length) parts.push(`${includeLabIndexes.length} labs`);
    if (includeBill) parts.push('1 bill');
    if (includeVisit) parts.push('1 visit');
    notify(`Saved & divided: ${parts.join(', ') || 'patient record'}`);
  }, [notify]);

  const openAsk = useCallback((mode: 'chat' | 'live' | 'doctor' = 'chat') => {
    setAskInitialMode(mode);
    setActiveTab('ask');
  }, []);

  const addChatMessage = useCallback((msg: Omit<ChatMessage, 'id' | 'timestamp'> & { id?: string }): ChatMessage => {
    const entry: ChatMessage = {
      ...msg,
      id: msg.id || makeId('chat'),
      timestamp: new Date().toISOString(),
    };
    setState((prev) => ({
      ...prev,
      chatMessages: [...prev.chatMessages, entry].slice(-80),
    }));
    return entry;
  }, []);

  const markChatMessageEscalated = useCallback((messageId: string, doctorConvId: string) => {
    setState((prev) => ({
      ...prev,
      chatMessages: prev.chatMessages.map((m) =>
        m.id === messageId ? { ...m, whatsappSentId: doctorConvId } : m,
      ),
    }));
  }, []);

  const clearChatMessages = useCallback(() => {
    setState((prev) => ({ ...prev, chatMessages: [] }));
    notify('Chat cleared (doctor WhatsApp log kept safely)');
  }, [notify]);

  const addDoctorConversation = useCallback(
    (conv: Omit<DoctorConversation, 'id' | 'createdAt' | 'status'>): DoctorConversation => {
      const record: DoctorConversation = {
        ...conv,
        id: makeId('dconv'),
        createdAt: new Date().toISOString(),
        status: 'sent',
      };
      setState((prev) => ({
        ...prev,
        doctorConversations: [record, ...prev.doctorConversations].slice(0, 100),
      }));
      notify('Saved to Doctor Conversations log');
      return record;
    },
    [notify],
  );

  const updateDoctorConversationReply = useCallback((id: string, reply: string) => {
    const clean = reply.trim();
    if (!clean) return;
    setState((prev) => ({
      ...prev,
      doctorConversations: prev.doctorConversations.map((c) =>
        c.id === id
          ? {
              ...c,
              doctorReply: clean,
              status: 'answered',
              repliedAt: new Date().toISOString(),
            }
          : c,
      ),
    }));
    notify('Doctor reply saved');
  }, [notify]);

  const addVisitNote = useCallback(
    (note: { diagnosis: string; advice: string[]; followUpDate?: string; doctorName?: string; clinicName?: string }) => {
      setState((prev) => ({
        ...prev,
        visits: [
          {
            id: makeId('visit'),
            visitDate: new Date().toISOString().slice(0, 10),
            doctorName: note.doctorName || prev.profile.doctorName || 'Doctor',
            clinicName: note.clinicName || prev.profile.hospitalName || 'Clinic',
            diagnosis: note.diagnosis || 'Doctor consultation',
            advice: note.advice,
            followUpDate: note.followUpDate || '',
          },
          ...prev.visits,
        ].slice(0, 60),
      }));
      notify('Visit summary saved to Reports');
    },
    [notify],
  );

  const removeDoctorConversation = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      doctorConversations: prev.doctorConversations.filter((c) => c.id !== id),
    }));
  }, []);

  const resetDemoData = useCallback(() => {
    setState(createInitialAppState());
    notify('Sample records restored');
  }, [notify]);

  const value = useMemo<HealthContextValue>(
    () => ({
      state,
      language,
      activeTab,
      setActiveTab,
      simpleMode,
      setSimpleMode,
      uploadModalOpen,
      uploadInitialMode,
      openUploadModal,
      closeUploadModal,
      qrModalOpen,
      qrInitialTab,
      openQrModal,
      closeQrModal,
      syncedUploadPayload,
      openUploadWithSyncedFiles,
      consumeSyncedUploadPayload,
      todaySlots,
      billEvaluations,
      toastMessage,
      notify,
      setLanguage,
      updateProfile,
      addAllergy,
      removeAllergy,
      logDose,
      addMedicine,
      removeMedicine,
      runPackCheck,
      addLabReport,
      removeLabReport,
      updatePolicy,
      updateBill,
      addBill,
      removeBill,
      applyDocumentDivision,
      askInitialMode,
      openAsk,
      addChatMessage,
      markChatMessageEscalated,
      clearChatMessages,
      addDoctorConversation,
      addVisitNote,
      updateDoctorConversationReply,
      removeDoctorConversation,
      resetDemoData,
    }),
    [
      state,
      language,
      activeTab,
      simpleMode,
      uploadModalOpen,
      uploadInitialMode,
      openUploadModal,
      closeUploadModal,
      qrModalOpen,
      qrInitialTab,
      openQrModal,
      closeQrModal,
      syncedUploadPayload,
      openUploadWithSyncedFiles,
      consumeSyncedUploadPayload,
      todaySlots,
      billEvaluations,
      toastMessage,
      notify,
      setLanguage,
      updateProfile,
      addAllergy,
      removeAllergy,
      logDose,
      addMedicine,
      removeMedicine,
      runPackCheck,
      addLabReport,
      removeLabReport,
      updatePolicy,
      updateBill,
      addBill,
      removeBill,
      applyDocumentDivision,
      askInitialMode,
      openAsk,
      addChatMessage,
      markChatMessageEscalated,
      clearChatMessages,
      addDoctorConversation,
      addVisitNote,
      updateDoctorConversationReply,
      removeDoctorConversation,
      resetDemoData,
    ],
  );

  return <HealthContext.Provider value={value}>{children}</HealthContext.Provider>;
}

export function useHealth() {
  const ctx = useContext(HealthContext);
  if (!ctx) throw new Error('useHealth must be used within HealthProvider');
  return ctx;
}
