import type { Allergy, Language, Medicine, PackCheckRecord, ReminderEvent, ReleaseType } from './schemas';

export type NavTab = 'today' | 'medicines' | 'reports' | 'billing' | 'ask' | 'profile';

export type BillCategory =
  | 'consultation'
  | 'pharmacy'
  | 'lab'
  | 'imaging'
  | 'room'
  | 'procedure'
  | 'consumable'
  | 'administrative'
  | 'wellness';

export type EncounterType = 'opd' | 'ipd' | 'pharmacy' | 'lab' | 'imaging' | 'emergency';

export interface PatientProfile {
  fullName: string;
  ageYears: number | null;
  sex: string;
  patientId: string;
  bloodGroup: string;
  phone: string;
  hospitalName: string;
  emergencyContact: string;
  doctorName?: string;
  doctorWhatsapp?: string;
  language: Language;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  source?: 'text' | 'voice';
  answered?: boolean;
  confidence?: 'high' | 'low';
  reason?: string;
  doctorMessageDraft?: string;
  originalQuestion?: string;
  whatsappSentId?: string;
  suggestedDoctorQuestions?: string[];
  replyType?: 'answered' | 'clarify' | 'escalate' | 'emergency';
}

export interface DoctorConversation {
  id: string;
  createdAt: string;
  doctorName: string;
  doctorWhatsapp: string;
  question: string;
  messageSent: string;
  qrCardUrl?: string;
  channel: 'whatsapp' | 'note';
  status: 'sent' | 'answered';
  doctorReply?: string;
  repliedAt?: string;
}

export interface LabReportItem {
  id: string;
  panelName: string;
  testName: string;
  value: string;
  unit: string;
  referenceRange: string;
  status: 'normal' | 'low' | 'high' | 'critical';
  note: string;
  reportDate: string;
  sourceDocId?: string;
}

export interface VisitNote {
  id: string;
  visitDate: string;
  doctorName: string;
  clinicName: string;
  diagnosis: string;
  advice: string[];
  followUpDate: string;
  sourceDocId?: string;
}

export interface BillingLineItem {
  id: string;
  description: string;
  category: BillCategory;
  quantity: number;
  unitPrice: number;
  amount: number;
}

export interface BillingRecord {
  id: string;
  providerName: string;
  invoiceNumber: string;
  billDate: string;
  currency: string;
  encounterType: EncounterType;
  diagnosisMentioned: string;
  hasItemizedReceipt: boolean;
  hasDoctorStamp: boolean;
  hasPrescriptionAttached: boolean;
  preAuthObtained: boolean;
  taxAmount: number;
  discountAmount: number;
  totalAmount: number;
  claimStatus: 'draft' | 'ready' | 'submitted' | 'settled';
  items: BillingLineItem[];
  sourceDocId?: string;
}

export interface InsurancePolicy {
  id: string;
  providerName: string;
  policyNumber: string;
  planName: string;
  currency: string;
  annualLimit: number;
  opdLimit: number;
  roomRentDailyCap: number;
  perVisitCap: number;
  annualDeductible: number;
  copayPercent: number;
  preAuthThreshold: number;
  claimWindowDays: number;
  coveredCategories: BillCategory[];
  excludedKeywords: string[];
  priorUsedAnnual: number;
  priorUsedOpd: number;
}

export type LineEligibility = 'covered' | 'partial' | 'excluded' | 'preauth_required' | 'over_limit';

export interface EvaluatedLineItem {
  item: BillingLineItem;
  eligibility: LineEligibility;
  eligibleAmount: number;
  outOfPocket: number;
  reason: string;
  reasonNe: string;
}

export interface PolicyRiskWarning {
  severity: 'high' | 'medium';
  title: string;
  titleNe: string;
  detail: string;
  detailNe: string;
}

export interface ClaimChecklistItem {
  id: string;
  label: string;
  labelNe: string;
  passed: boolean;
}

export interface BillPolicyEvaluation {
  billId: string;
  totalBilled: number;
  eligibleSubtotal: number;
  deductibleApplied: number;
  copayAmount: number;
  policyPays: number;
  outOfPocketTotal: number;
  remainingAnnualAfter: number;
  remainingOpdAfter: number;
  annualUtilizationPercent: number;
  opdUtilizationPercent: number;
  lineResults: EvaluatedLineItem[];
  risks: PolicyRiskWarning[];
  checklist: ClaimChecklistItem[];
  staysInsidePolicy: boolean;
  claimReady: boolean;
}

export interface ParsedMedicineCandidate {
  id: string;
  brand: string;
  genericName: string;
  strength: string;
  form: string;
  dose: string;
  times: string[];
  days: 'daily' | 'weekly';
  durationDays: number | null;
  releaseType: ReleaseType;
  instructions: string;
  purpose: string;
  confidence: number;
  include: boolean;
}

export interface DocumentAnalysisResult {
  summary: string;
  documentTypes: Array<'prescription' | 'lab_report' | 'patient_card' | 'bill' | 'visit_note' | 'other'>;
  patient?: {
    fullName?: string;
    ageYears?: number;
    sex?: string;
    patientId?: string;
    bloodGroup?: string;
    phone?: string;
    hospitalName?: string;
    allergies?: string[];
  };
  medicines?: Array<{
    brand?: string;
    genericName: string;
    strength?: string;
    form?: string;
    dose: string;
    times?: string[];
    days?: string;
    durationDays?: number;
    releaseType?: ReleaseType;
    instructions?: string;
    purpose?: string;
    confidence: number;
  }>;
  labReports?: Array<{
    panelName?: string;
    testName: string;
    value: string;
    unit?: string;
    referenceRange?: string;
    status: 'normal' | 'low' | 'high' | 'critical';
    note?: string;
    reportDate?: string;
  }>;
  visit?: {
    visitDate?: string;
    doctorName?: string;
    clinicName?: string;
    diagnosis?: string;
    advice?: string[];
    followUpDate?: string;
  };
  billing?: {
    providerName?: string;
    invoiceNumber?: string;
    billDate?: string;
    currency?: string;
    encounterType?: EncounterType;
    diagnosisMentioned?: string;
    hasItemizedReceipt?: boolean;
    hasDoctorStamp?: boolean;
    taxAmount?: number;
    discountAmount?: number;
    totalAmount?: number;
    items?: Array<{
      description: string;
      category: BillCategory;
      quantity?: number;
      unitPrice?: number;
      amount: number;
    }>;
  };
}

export interface AppState {
  profile: PatientProfile;
  allergies: Allergy[];
  medicines: Medicine[];
  reminderEvents: ReminderEvent[];
  packChecks: PackCheckRecord[];
  labReports: LabReportItem[];
  visits: VisitNote[];
  bills: BillingRecord[];
  policy: InsurancePolicy;
  savedDocuments: Array<{
    id: string;
    title: string;
    uploadedAt: string;
    documentTypes: string[];
    summary: string;
  }>;
  chatMessages: ChatMessage[];
  doctorConversations: DoctorConversation[];
}
