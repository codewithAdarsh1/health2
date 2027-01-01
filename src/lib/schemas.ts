import { z } from 'zod';

export const SCHEMA_VERSION = 1;

export const LanguageSchema = z.enum(['ne', 'en']);
export type Language = z.infer<typeof LanguageSchema>;

export const ReleaseTypeSchema = z.enum(['immediate', 'sustained', 'extended', 'delayed', 'unknown']);
export type ReleaseType = z.infer<typeof ReleaseTypeSchema>;

export const MedicineFormSchema = z.enum([
  'tablet',
  'capsule',
  'syrup',
  'injection',
  'drops',
  'inhaler',
  'cream',
  'powder',
  'other',
  'unknown',
]);
export type MedicineForm = z.infer<typeof MedicineFormSchema>;

export const WeekdaySchema = z.enum(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);
export type Weekday = z.infer<typeof WeekdaySchema>;

export const ScheduleSchema = z.object({
  times: z.array(z.string().regex(/^\d{2}:\d{2}$/)).min(1),
  days: z.union([z.literal('daily'), z.array(WeekdaySchema).min(1)]),
});
export type Schedule = z.infer<typeof ScheduleSchema>;

export const PackResultSchema = z.enum([
  'match',
  'check_company',
  'do_not_take',
  'different_medicine',
  'not_checked',
]);
export type PackResult = z.infer<typeof PackResultSchema>;

export const AllergyCheckResultSchema = z.enum(['conflict', 'no_match_found', 'could_not_check']);
export type AllergyCheckResult = z.infer<typeof AllergyCheckResultSchema>;

export const ConfidenceBandSchema = z.enum(['high', 'medium', 'low', 'missing']);
export type ConfidenceBand = z.infer<typeof ConfidenceBandSchema>;

export const ConsentTypeSchema = z.enum(['voice', 'recording', 'whatsapp', 'pharmacy_share']);
export type ConsentType = z.infer<typeof ConsentTypeSchema>;

export const ConsentRecordSchema = z.object({
  type: ConsentTypeSchema,
  granted: z.boolean(),
  version: z.string().default('1.0'),
  updatedAt: z.string(),
});
export type ConsentRecord = z.infer<typeof ConsentRecordSchema>;

export const AllergySchema = z.object({
  id: z.string().min(1),
  substance: z.string().min(1).max(120),
  note: z.string().max(300).nullable().default(null),
  createdAt: z.string(),
});
export type Allergy = z.infer<typeof AllergySchema>;

export const DoctorLinkSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  whatsappPhone: z.string().min(7).max(20),
  clinicName: z.string().max(120).nullable().default(null),
  verificationCode: z.string().length(6),
  verificationSentAt: z.string().nullable().default(null),
  verifiedAt: z.string().nullable().default(null),
  status: z.enum(['unverified', 'pending_whatsapp', 'verified']).default('unverified'),
});
export type DoctorLink = z.infer<typeof DoctorLinkSchema>;

export const CaregiverRelationSchema = z.enum(['son', 'daughter', 'spouse', 'sibling', 'other']);
export type CaregiverRelation = z.infer<typeof CaregiverRelationSchema>;

export const CaregiverLinkSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  relation: CaregiverRelationSchema.default('son'),
  whatsappPhone: z.string().min(7).max(20),
  enabled: z.boolean().default(true),
  consentedAt: z.string().nullable().default(null),
});
export type CaregiverLink = z.infer<typeof CaregiverLinkSchema>;

export const ProfileSchema = z.object({
  id: z.string().min(1),
  fullName: z.string().max(120).default(''),
  email: z.string().max(160).default(''),
  phone: z.string().max(24).default(''),
  birthYear: z.number().int().min(1900).max(2027).nullable().default(null),
  language: LanguageSchema.default('ne'),
  onboardingCompleted: z.boolean().default(false),
  doctor: DoctorLinkSchema.nullable().default(null),
  caregiver: CaregiverLinkSchema.nullable().optional().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Profile = Omit<z.infer<typeof ProfileSchema>, 'caregiver'> & {
  caregiver?: CaregiverLink | null;
};

export const MedicineSourceSchema = z.enum([
  'visit_confirmed',
  'prescription_confirmed',
  'manual_entry',
]);
export type MedicineSource = z.infer<typeof MedicineSourceSchema>;

export const MedicineSchema = z.object({
  id: z.string().min(1),
  visitId: z.string().nullable().default(null),
  genericName: z.string().min(1).max(160),
  strength: z.string().min(1).max(60),
  releaseType: ReleaseTypeSchema.default('immediate'),
  form: MedicineFormSchema.default('tablet'),
  brand: z.string().max(120).nullable().default(null),
  company: z.string().max(120).nullable().default(null),
  purpose: z.string().max(240).nullable().default(null),
  dose: z.string().min(1).max(120),
  schedule: ScheduleSchema,
  durationDays: z.number().int().positive().max(3650).nullable().default(null),
  sideEffects: z.array(z.string().max(120)).default([]),
  ingredients: z.array(z.string().max(120)).default([]),
  source: MedicineSourceSchema.default('manual_entry'),
  needsDoctorCheck: z.boolean().default(false),
  status: z.enum(['active', 'stopped']).default('active'),
  stockCount: z.number().int().min(0).max(1000).nullable().optional().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Medicine = Omit<z.infer<typeof MedicineSchema>, 'stockCount'> & {
  stockCount?: number | null;
};

export const ReminderStatusSchema = z.enum(['taken', 'skipped', 'missed']);
export type ReminderStatus = z.infer<typeof ReminderStatusSchema>;

export const ReminderEventSchema = z.object({
  id: z.string().min(1),
  medicineId: z.string().min(1),
  slotKey: z.string().min(1), // e.g. "2027-01-01|08:00" in Asia/Kathmandu
  dueAt: z.string(), // ISO UTC
  status: ReminderStatusSchema,
  respondedAt: z.string(),
  idempotencyKey: z.string().min(1),
});
export type ReminderEvent = z.infer<typeof ReminderEventSchema>;

export const PackCheckInputSchema = z.object({
  confirmed: z.boolean(),
  readable: z.boolean(),
  genericName: z.string().max(160).nullable(),
  strength: z.string().max(60).nullable(),
  releaseType: ReleaseTypeSchema.nullable(),
  form: MedicineFormSchema.nullable(),
  brand: z.string().max(120).nullable(),
  company: z.string().max(120).nullable(),
});
export type PackCheckInput = z.infer<typeof PackCheckInputSchema>;

export const PackCheckRecordSchema = z.object({
  id: z.string().min(1),
  medicineId: z.string().min(1),
  medicineName: z.string(),
  pack: PackCheckInputSchema,
  result: PackResultSchema,
  allergyCheck: AllergyCheckResultSchema,
  matchedAllergies: z.array(z.string()).default([]),
  sameMedicineDifferentCompany: z.boolean().default(false),
  isHighRisk: z.boolean().default(false),
  ruleVersion: z.string(),
  createdAt: z.string(),
  idempotencyKey: z.string().min(1),
});
export type PackCheckRecord = z.infer<typeof PackCheckRecordSchema>;

export const FieldConfidenceSchema = z.object({
  value: z.string().nullable(),
  confidence: z.number().min(0).max(100),
  band: ConfidenceBandSchema,
});
export type FieldConfidence = z.infer<typeof FieldConfidenceSchema>;

export const PrescriptionDraftMedicineSchema = z.object({
  id: z.string(),
  genericName: FieldConfidenceSchema,
  brand: FieldConfidenceSchema,
  company: FieldConfidenceSchema,
  strength: FieldConfidenceSchema,
  releaseType: FieldConfidenceSchema,
  form: FieldConfidenceSchema,
  dose: FieldConfidenceSchema,
  frequency: FieldConfidenceSchema,
  durationDays: FieldConfidenceSchema,
  rawLine: z.string(),
});
export type PrescriptionDraftMedicine = z.infer<typeof PrescriptionDraftMedicineSchema>;

export const PrescriptionScanSchema = z.object({
  id: z.string().min(1),
  fileName: z.string().max(200),
  rawText: z.string(),
  overallConfidence: z.number().min(0).max(100),
  medicines: z.array(PrescriptionDraftMedicineSchema),
  warningSigns: z.array(z.string()).default([]),
  followUp: z.string().nullable().default(null),
  status: z.enum(['draft', 'confirmed_with_flag', 'sent_to_doctor']).default('draft'),
  createdAt: z.string(),
});
export type PrescriptionScan = z.infer<typeof PrescriptionScanSchema>;

export const VisitDraftMedicineSchema = z.object({
  id: z.string(),
  genericName: z.string().nullable(),
  strength: z.string().nullable(),
  releaseType: ReleaseTypeSchema,
  form: MedicineFormSchema,
  brand: z.string().nullable(),
  company: z.string().nullable(),
  purpose: z.string().nullable(),
  dose: z.string().nullable(),
  times: z.array(z.string()).default([]),
  days: z.union([z.literal('daily'), z.array(WeekdaySchema)]).default('daily'),
  durationDays: z.number().int().positive().nullable(),
  confidence: z.number().min(0).max(100),
  band: ConfidenceBandSchema,
});
export type VisitDraftMedicine = z.infer<typeof VisitDraftMedicineSchema>;

export const VisitRecordSchema = z.object({
  id: z.string().min(1),
  doctorName: z.string().max(120).nullable().default(null),
  consentGiven: z.boolean(),
  transcript: z.string(),
  plainSummary: z.string().nullable().default(null),
  warningSigns: z.array(z.string()).default([]),
  followUp: z.string().nullable().default(null),
  extractedMedicines: z.array(VisitDraftMedicineSchema).default([]),
  extractionMode: z.enum(['offline_rules', 'manual']).default('offline_rules'),
  status: z.enum(['draft', 'saved']).default('draft'),
  createdAt: z.string(),
  savedAt: z.string().nullable().default(null),
});
export type VisitRecord = z.infer<typeof VisitRecordSchema>;

export const WhatsAppAlertSchema = z.object({
  id: z.string().min(1),
  doctorPhone: z.string(),
  doctorName: z.string(),
  reason: z.enum(['verify_doctor', 'low_confidence_ocr', 'pack_warning', 'allergy_conflict', 'visit_clarification', 'manual_question']),
  shortSummary: z.string().max(400),
  referenceCode: z.string().min(4).max(16),
  deliveryMethod: z.enum(['wa_me_handoff', 'cloud_api']),
  status: z.enum(['opened_whatsapp', 'sent', 'failed']),
  consentConfirmed: z.boolean(),
  createdAt: z.string(),
});
export type WhatsAppAlert = z.infer<typeof WhatsAppAlertSchema>;

export const SyncQueueItemSchema = z.object({
  id: z.string().min(1),
  table: z.enum(['profiles', 'allergies', 'consents', 'medicines', 'reminder_events', 'pack_checks', 'visits', 'whatsapp_alerts', 'prescription_scans']),
  operation: z.enum(['upsert', 'delete']),
  recordId: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  idempotencyKey: z.string().min(1),
  createdAt: z.string(),
  attempts: z.number().int().min(0).default(0),
});
export type SyncQueueItem = z.infer<typeof SyncQueueItemSchema>;

export const AuditLogSchema = z.object({
  id: z.string().min(1),
  action: z.string().max(80),
  targetType: z.string().max(60),
  targetId: z.string().nullable().default(null),
  createdAt: z.string(),
});
export type AuditLog = z.infer<typeof AuditLogSchema>;

export const AppDataStoreSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  mode: z.enum(['local', 'supabase']).default('local'),
  profile: ProfileSchema,
  allergies: z.array(AllergySchema),
  consents: z.array(ConsentRecordSchema),
  medicines: z.array(MedicineSchema),
  reminderEvents: z.array(ReminderEventSchema),
  packChecks: z.array(PackCheckRecordSchema),
  visits: z.array(VisitRecordSchema),
  prescriptionScans: z.array(PrescriptionScanSchema),
  whatsappAlerts: z.array(WhatsAppAlertSchema),
  syncQueue: z.array(SyncQueueItemSchema),
  auditLogs: z.array(AuditLogSchema),
  lastUpdatedAt: z.string(),
});
export type AppDataStore = Omit<z.infer<typeof AppDataStoreSchema>, 'profile' | 'medicines'> & {
  profile: Profile;
  medicines: Medicine[];
};

export const TabIdSchema = z.enum(['home', 'meds', 'scan', 'visit', 'profile']);
export type TabId = z.infer<typeof TabIdSchema>;
