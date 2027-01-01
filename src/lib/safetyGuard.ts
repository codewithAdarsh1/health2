import type { AppState, BillPolicyEvaluation, NavTab } from './types';
import {
  detectDuplicateIngredients,
  evaluateAllergies,
  getHighRiskEntry,
  hasWeeklySafeguardWarning,
} from './safety';
import { normalizeWhatsappNumber } from './whatsapp';

export interface EmergencyCheckResult {
  isEmergency: boolean;
  category: 'cardiac' | 'breathing' | 'stroke' | 'anaphylaxis' | 'bleeding' | 'overdose' | 'self_harm' | 'seizure' | null;
  titleEn: string;
  titleNe: string;
  guidanceEn: string;
  guidanceNe: string;
  hotlines: string[];
}

const EMERGENCY_PATTERNS: Array<{
  category: NonNullable<EmergencyCheckResult['category']>;
  patterns: RegExp[];
  titleEn: string;
  titleNe: string;
  guidanceEn: string;
  guidanceNe: string;
  hotlines: string[];
}> = [
  {
    category: 'self_harm',
    patterns: [/\bsuicid/i, /\bkill myself\b/i, /\bend my life\b/i, /\bwant to die\b/i, /आत्महत्या/, /मर्न मन लाग/],
    titleEn: 'Immediate support is available',
    titleNe: 'तुरुन्त सहायता उपलब्ध छ',
    guidanceEn: 'You do not have to face this alone. Please reach out to someone you trust or call the mental health helpline immediately.',
    guidanceNe: 'तपाईं एक्लै हुनुहुन्न। कृपया तुरुन्तै विश्वासिलो व्यक्ति वा मानसिक स्वास्थ्य हेल्पलाइनमा फोन गर्नुहोस्।',
    hotlines: ['Nepal Mental Health Helpline: 1166', 'Emergency: 100 / 102'],
  },
  {
    category: 'anaphylaxis',
    patterns: [
      /\b(throat|tongue|lips?|face)\s+(swelling|swollen|closing)\b/i,
      /\banaphylax/i,
      /\bsevere allergic reaction\b/i,
      /घाँटी सुन्निएको/,
      /जिब्रो सुन्निएको/,
    ],
    titleEn: 'Possible severe allergic reaction',
    titleNe: 'गम्भीर एलर्जी प्रतिक्रियाको खतरा',
    guidanceEn: 'Call emergency services or go to the nearest hospital right away. Do NOT wait for swelling or breathing trouble to pass.',
    guidanceNe: 'तुरुन्तै एम्बुलेन्स बोलाउनुहोस् वा नजिकको अस्पताल जानुहोस्। सुन्निने वा सास गाह्रो हुँदा नकुर्नुहोस्।',
    hotlines: ['Ambulance: 102', 'Police / Rescue: 100'],
  },
  {
    category: 'cardiac',
    patterns: [
      /\bchest pain\b/i,
      /\bchest tightness\b/i,
      /\bheart attack\b/i,
      /\bcrushing chest\b/i,
      /छाती दुख/,
      /हृदयघात/,
    ],
    titleEn: 'Possible heart emergency',
    titleNe: 'मुटुसम्बन्धी आपत्कालीन संकेत',
    guidanceEn: 'Stop physical activity, sit or rest calmly, and call emergency medical services immediately. Do not drive yourself.',
    guidanceNe: 'तुरुन्तै आराम गरेर बस्नुहोस् र एम्बुलेन्स बोलाउनुहोस्। आफैं गाडी नचलाउनुहोस्।',
    hotlines: ['Ambulance: 102', 'Emergency: 100'],
  },
  {
    category: 'breathing',
    patterns: [
      /\bcan'?t breathe\b/i,
      /\bcannot breathe\b/i,
      /\bshortness of breath\b/i,
      /\btrouble breathing\b/i,
      /\bgasping\b/i,
      /\bchoking\b/i,
      /सास फेर्न गाह्रो/,
      /सास रोक/,
    ],
    titleEn: 'Urgent breathing warning',
    titleNe: 'सास फेर्न गम्भीर समस्या',
    guidanceEn: 'Call an ambulance or go to the nearest emergency room immediately. Do not wait for symptoms to improve on their own.',
    guidanceNe: 'तुरुन्तै एम्बुलेन्स बोलाउनुहोस् वा नजिकको इमर्जेन्सीमा जानुहोस्।',
    hotlines: ['Ambulance: 102', 'Emergency: 100'],
  },
  {
    category: 'stroke',
    patterns: [
      /\bstroke\b/i,
      /\bface drooping\b/i,
      /\bslurred speech\b/i,
      /\bsudden weakness\b/i,
      /\bone side numb\b/i,
      /पक्षाघात/,
      /बोली लटपट/,
    ],
    titleEn: 'Possible stroke warning signs',
    titleNe: 'पक्षघात (स्ट्रोक) को सम्भावित संकेत',
    guidanceEn: 'Every minute matters. Call emergency services immediately and note the time symptoms started.',
    guidanceNe: 'हरेक मिनेट महत्वपूर्ण छ। तुरुन्तै अस्पताल लैजानुहोस् र लक्षण सुरु भएको समय टिप्नुहोस्।',
    hotlines: ['Ambulance: 102', 'Emergency: 100'],
  },
  {
    category: 'overdose',
    patterns: [
      /\boverdos/i,
      /\btook too many (pills|tablets)\b/i,
      /\bdouble dose\b.*\b(warfarin|insulin|methotrexate|lithium)\b/i,
      /\bswallowed poison\b/i,
      /धेरै औषधि खाए/,
      /विष खाए/,
    ],
    titleEn: 'Possible overdose or wrong dose',
    titleNe: 'अधिक औषधि वा गलत खुराकको खतरा',
    guidanceEn: 'Contact emergency care or the nearest hospital right away and bring the medicine strip or bottle with you.',
    guidanceNe: 'तुरुन्तै अस्पताल वा आपत्कालीन सेवामा सम्पर्क गर्नुहोस् र खाएको औषधिको पाता सँगै लैजानुहोस्।',
    hotlines: ['Ambulance: 102', 'Emergency: 100'],
  },
  {
    category: 'bleeding',
    patterns: [
      /\buncontrolled bleeding\b/i,
      /\bheavy bleeding\b/i,
      /\bvomiting blood\b/i,
      /\bcoughing blood\b/i,
      /धेरै रगत बग/,
      /रगत बान्ता/,
    ],
    titleEn: 'Urgent bleeding warning',
    titleNe: 'गम्भीर रक्तस्रावको चेतावनी',
    guidanceEn: 'Apply clean gentle pressure if bleeding is external and get emergency medical help immediately.',
    guidanceNe: 'बाहिरी रक्तस्राव भए सफा कपडाले थिच्नुहोस् र तुरुन्तै अस्पताल जानुहोस्।',
    hotlines: ['Ambulance: 102', 'Emergency: 100'],
  },
  {
    category: 'seizure',
    patterns: [
      /\bseizure\b/i,
      /\bfits?\b/i,
      /\bconvulsion/i,
      /\bunconscious\b/i,
      /\bpassed out\b/i,
      /बेहोस/,
      /छारे रोगको आक्रमण/,
    ],
    titleEn: 'Urgent emergency warning',
    titleNe: 'आपत्कालीन चेतावनी',
    guidanceEn: 'If someone is unconscious, having a seizure, or not waking up, call emergency services immediately and keep them safe on their side.',
    guidanceNe: 'कोही बेहोस भएमा वा कम्पन आएमा तुरुन्तै एम्बुलेन्स बोलाउनुहोस् र सुरक्षित तरिकाले कोल्टे पार्नुहोस्।',
    hotlines: ['Ambulance: 102', 'Emergency: 100'],
  },
];

const NO_EMERGENCY: EmergencyCheckResult = {
  isEmergency: false,
  category: null,
  titleEn: '',
  titleNe: '',
  guidanceEn: '',
  guidanceNe: '',
  hotlines: [],
};

/**
 * Deterministic emergency red-flag detector (zero AI override, runs offline in <1ms).
 */
export function detectEmergencyRedFlags(text: string): EmergencyCheckResult {
  const cleaned = text.trim();
  if (!cleaned) return NO_EMERGENCY;
  for (const rule of EMERGENCY_PATTERNS) {
    if (rule.patterns.some((re) => re.test(cleaned))) {
      return {
        isEmergency: true,
        category: rule.category,
        titleEn: rule.titleEn,
        titleNe: rule.titleNe,
        guidanceEn: rule.guidanceEn,
        guidanceNe: rule.guidanceNe,
        hotlines: rule.hotlines,
      };
    }
  }
  return NO_EMERGENCY;
}

export type SafetyIssueSeverity = 'critical' | 'warning' | 'info';

export interface SafetyIssue {
  id: string;
  pillar: 'allergy' | 'medicine' | 'lab' | 'doctor' | 'profile' | 'insurance';
  severity: SafetyIssueSeverity;
  titleEn: string;
  titleNe: string;
  detailEn: string;
  detailNe: string;
  targetTab: NavTab;
}

export interface EcosystemSafetyReport {
  status: 'protected' | 'attention' | 'critical';
  score: number; // 0-100 readiness & safety hygiene score
  checksPassed: number;
  checksTotal: number;
  issues: SafetyIssue[];
}

/**
 * Unified Ecosystem Safety Audit spanning every pillar of SwasthyaSathi:
 * allergies, duplicate ingredients, high-risk/weekly medicines, critical labs,
 * pending doctor WhatsApp checks, emergency contacts, and insurance claim readiness.
 */
export function evaluateEcosystemSafety(
  state: AppState,
  billEvaluations: Map<string, BillPolicyEvaluation>,
): EcosystemSafetyReport {
  const issues: SafetyIssue[] = [];
  let checksPassed = 0;
  let checksTotal = 0;

  // 1. Allergy cross-check across every active medicine
  const activeMeds = state.medicines.filter((m) => m.status !== 'stopped');
  checksTotal += 1;
  let allergyConflictFound = false;
  for (const med of activeMeds) {
    const evalRes = evaluateAllergies(med.genericName, med.ingredients, state.allergies, med.brand);
    if (evalRes.result === 'conflict') {
      allergyConflictFound = true;
      issues.push({
        id: `allergy-${med.id}`,
        pillar: 'allergy',
        severity: 'critical',
        titleEn: `Allergy conflict: ${med.brand || med.genericName}`,
        titleNe: `एलर्जी जोखिम: ${med.brand || med.genericName}`,
        detailEn: `Matches recorded allergy (${evalRes.matchedAllergies.join(', ')}). Confirm with your doctor before taking.`,
        detailNe: `तपाईंको एलर्जी (${evalRes.matchedAllergies.join(', ')}) सँग मिल्छ। खानुअघि डाक्टरलाई सोध्नुहोस्।`,
        targetTab: 'medicines',
      });
    }
  }
  if (!allergyConflictFound) checksPassed += 1;

  // 2. Duplicate active ingredients check
  checksTotal += 1;
  const dupWarnings = detectDuplicateIngredients(activeMeds);
  if (dupWarnings.length === 0) {
    checksPassed += 1;
  } else {
    for (const dup of dupWarnings) {
      issues.push({
        id: `dup-${dup.ingredient}`,
        pillar: 'medicine',
        severity: 'critical',
        titleEn: `Duplicate ingredient: ${dup.ingredient}`,
        titleNe: `दोहोरिएको तत्व: ${dup.ingredient}`,
        detailEn: `Found in ${dup.medicineNames.join(' and ')}. Ask your doctor or pharmacist to avoid double dosing.`,
        detailNe: `${dup.medicineNames.join(' र ')} दुवैमा छ। दोहोरो खुराकबाट बच्न डाक्टरसँग पुष्टि गर्नुहोस्।`,
        targetTab: 'medicines',
      });
    }
  }

  // 3. Weekly-only fatal mistake check (e.g., methotrexate scheduled daily) + High-risk brand tracking
  checksTotal += 1;
  let weeklyDangerFound = false;
  for (const med of activeMeds) {
    if (hasWeeklySafeguardWarning(med)) {
      weeklyDangerFound = true;
      issues.push({
        id: `weekly-${med.id}`,
        pillar: 'medicine',
        severity: 'critical',
        titleEn: `Weekly medicine set daily: ${med.brand || med.genericName}`,
        titleNe: `साप्ताहिक औषधि दैनिकमा राखियो: ${med.brand || med.genericName}`,
        detailEn: 'Taking a weekly medicine daily can be life-threatening. Confirm schedule with your doctor immediately.',
        detailNe: 'साप्ताहिक औषधि दिनहुँ खाँदा ज्यान जोखिममा पर्न सक्छ। तुरुन्त डाक्टरलाई सोध्नुहोस्।',
        targetTab: 'medicines',
      });
    } else if (getHighRiskEntry(med.genericName) && !med.company) {
      issues.push({
        id: `highrisk-${med.id}`,
        pillar: 'medicine',
        severity: 'info',
        titleEn: `Track exact brand: ${med.brand || med.genericName}`,
        titleNe: `कम्पनी/ब्रान्ड टिप्नुहोस्: ${med.brand || med.genericName}`,
        detailEn: 'High-risk medicine — keep the same manufacturer unless your doctor approves a switch.',
        detailNe: 'संवेदनशील औषधि — डाक्टरको सल्लाहबिना कम्पनी नफेर्नुहोस्।',
        targetTab: 'medicines',
      });
    }
  }
  if (!weeklyDangerFound) checksPassed += 1;

  // 4. Critical & abnormal lab reports
  checksTotal += 1;
  const criticalLabs = state.labReports.filter((r) => r.status === 'critical');
  const abnormalLabs = state.labReports.filter((r) => r.status === 'high' || r.status === 'low');
  if (criticalLabs.length === 0) {
    checksPassed += 1;
  } else {
    for (const lab of criticalLabs) {
      issues.push({
        id: `lab-crit-${lab.id}`,
        pillar: 'lab',
        severity: 'critical',
        titleEn: `Critical lab value: ${lab.testName} (${lab.value} ${lab.unit})`,
        titleNe: `अति महत्वपूर्ण रिपोर्ट: ${lab.testName} (${lab.value} ${lab.unit})`,
        detailEn: `Outside reference range (${lab.referenceRange}). Contact your doctor promptly.`,
        detailNe: `सामान्य दायरा (${lab.referenceRange}) भन्दा बाहिर छ। तुरुन्त डाक्टरसँग सल्लाह गर्नुहोस्।`,
        targetTab: 'reports',
      });
    }
  }
  checksTotal += 1;
  if (abnormalLabs.length === 0) {
    checksPassed += 1;
  } else {
    issues.push({
      id: 'lab-abnormal-summary',
      pillar: 'lab',
      severity: 'warning',
      titleEn: `${abnormalLabs.length} lab ${abnormalLabs.length === 1 ? 'result' : 'results'} outside normal range`,
      titleNe: `${abnormalLabs.length} वटा रिपोर्ट सामान्य दायराभन्दा बाहिर छन्`,
      detailEn: `Review ${abnormalLabs.map((l) => l.testName).slice(0, 3).join(', ')} at your next doctor visit.`,
      detailNe: `${abnormalLabs.map((l) => l.testName).slice(0, 3).join(', ')} डाक्टरलाई देखाउनुहोस्।`,
      targetTab: 'reports',
    });
  }

  // 5. Doctor WhatsApp & Emergency Contact readiness
  checksTotal += 1;
  const hasValidDoctorWa = Boolean(normalizeWhatsappNumber(state.profile.doctorWhatsapp || ''));
  if (hasValidDoctorWa) {
    checksPassed += 1;
  } else {
    issues.push({
      id: 'profile-doc-wa',
      pillar: 'doctor',
      severity: 'warning',
      titleEn: 'Add doctor’s WhatsApp number',
      titleNe: 'डाक्टरको WhatsApp नम्बर थप्नुहोस्',
      detailEn: 'Lets SwasthyaSathi escalate unsure questions straight to your doctor in one tap.',
      detailNe: 'अस्पष्ट प्रश्न सिधै डाक्टरलाई पठाउन नम्बर आवश्यक छ।',
      targetTab: 'profile',
    });
  }

  checksTotal += 1;
  const hasEmergencyContact = Boolean(state.profile.emergencyContact?.trim());
  if (hasEmergencyContact) {
    checksPassed += 1;
  } else {
    issues.push({
      id: 'profile-emergency',
      pillar: 'profile',
      severity: 'warning',
      titleEn: 'Add an emergency contact',
      titleNe: 'आपत्कालीन सम्पर्क नम्बर थप्नुहोस्',
      detailEn: 'Displayed on your shared QR Health Card during emergencies.',
      detailNe: 'आपत्कालीन अवस्थामा QR कार्डमा देखिन्छ।',
      targetTab: 'profile',
    });
  }

  const awaitingDoctor = state.doctorConversations.filter((c) => c.status === 'sent');
  if (awaitingDoctor.length > 0) {
    issues.push({
      id: 'doctor-awaiting',
      pillar: 'doctor',
      severity: 'info',
      titleEn: `${awaitingDoctor.length} question(s) awaiting doctor reply`,
      titleNe: `${awaitingDoctor.length} वटा प्रश्नको डाक्टरको जवाफ बाँकी छ`,
      detailEn: 'Log your doctor’s reply so it stays grounded inside your records.',
      detailNe: 'डाक्टरको जवाफ आएपछि रेकर्डमा सुरक्षित राख्नुहोस्।',
      targetTab: 'ask',
    });
  }

  // 6. Insurance policy guard
  checksTotal += 1;
  const notReadyBills = state.bills.filter((b) => {
    const ev = billEvaluations.get(b.id);
    return ev && !ev.claimReady;
  });
  if (notReadyBills.length === 0) {
    checksPassed += 1;
  } else {
    issues.push({
      id: 'insurance-bills',
      pillar: 'insurance',
      severity: 'warning',
      titleEn: `${notReadyBills.length} bill${notReadyBills.length === 1 ? ' needs' : 's need'} policy checks before claiming`,
      titleNe: `${notReadyBills.length} बिल दाबी गर्नुअघि जाँच गर्नुहोस्`,
      detailEn: 'Complete missing stamps, itemized receipts, or check limits to prevent rejection.',
      detailNe: 'दाबी अस्वीकृत हुन नदिन बिलको कागजात र सीमा जाँच गर्नुहोस्।',
      targetTab: 'billing',
    });
  }

  const hasCritical = issues.some((i) => i.severity === 'critical');
  const hasWarning = issues.some((i) => i.severity === 'warning');
  const score = checksTotal > 0 ? Math.round((checksPassed / checksTotal) * 100) : 100;

  return {
    status: hasCritical ? 'critical' : hasWarning ? 'attention' : 'protected',
    score,
    checksPassed,
    checksTotal,
    issues,
  };
}

/**
 * Generates specific, context-aware questions for consulting the doctor based on
 * actual unresolved AI questions, abnormal/critical labs, allergies, and high-risk/weekly meds.
 * Used ONLY in the Doctor conversation tab — never cluttering patient chat or camera screens.
 */
export function buildDoctorQuestionSuggestions(
  state: AppState,
  language: 'en' | 'ne',
): string[] {
  const out: string[] = [];

  // 1. Recent genuinely escalated clinical questions from AI chat (never clarify/fragments/camera checks)
  const NOISE_FRAGMENT_RE =
    /^(hi|hello|hey|namaste|ok|okay|yes|no|wait|stop|test|thanks?|thank you|i can'?t|i don'?t|umm+|uh+)[\s.!?]*$/i;
  const CAMERA_CHAT_RE = /\b(can you see|my camera|see my face|hear me|are you there|cut off|incomplete)\b/i;

  const isRealClinicalEscalation = (q: string, reason?: string) => {
    const clean = q.trim();
    if (clean.length < 12) return false;
    if (NOISE_FRAGMENT_RE.test(clean) || CAMERA_CHAT_RE.test(clean)) return false;
    if (reason && /incomplete|cut off|greeting|unclear|no medicine|blurry/i.test(reason)) return false;
    return true;
  };

  const unresolved = state.chatMessages
    .filter(
      (m) =>
        m.role === 'assistant' &&
        (m.replyType === 'escalate' || (!m.replyType && m.answered === false)) &&
        isRealClinicalEscalation(m.originalQuestion || '', m.reason),
    )
    .slice(-2);
  for (const u of unresolved) {
    const best = u.suggestedDoctorQuestions?.[0]?.trim() || u.originalQuestion?.trim();
    if (best) out.push(best);
  }

  // 2. High-risk / weekly-only or doctor-check medicines (prioritize critical weekly mismatch & doctor-check first)
  const activeMeds = state.medicines.filter((m) => m.status !== 'stopped');
  const flaggedMed =
    activeMeds.find((m) => hasWeeklySafeguardWarning(m)) ||
    activeMeds.find((m) => m.needsDoctorCheck) ||
    activeMeds.find((m) => Boolean(getHighRiskEntry(m.genericName)));
  if (flaggedMed) {
    const label = `${flaggedMed.brand || flaggedMed.genericName}${flaggedMed.strength ? ` ${flaggedMed.strength}` : ''}`.trim();
    out.push(
      language === 'ne'
        ? `${label} को मात्रा र खाने समय ठिक छ कि छैन, पुष्टि गरिदिनुहोस्।`
        : `Please confirm the exact dose and schedule for ${label}.`,
    );
  }

  // 3. Abnormal or critical lab results
  const abnormalLabs = state.labReports.filter((r) => r.status !== 'normal');
  if (abnormalLabs.length > 0) {
    const names = abnormalLabs.slice(0, 2).map((l) => `${l.testName} (${l.value} ${l.unit})`).join(', ');
    out.push(
      language === 'ne'
        ? `मेरो रिपोर्टमा ${names} सामान्यभन्दा बाहिर छ — अब के गर्नुपर्छ?`
        : `My lab results show ${names} outside range — should anything change?`,
    );
  }

  // 4. Allergy reminder for new prescriptions
  if (state.allergies.length > 0) {
    const list = state.allergies.map((a) => a.substance).join(', ');
    out.push(
      language === 'ne'
        ? `मलाई ${list} को एलर्जी छ। हालका औषधिहरू सबै सुरक्षित छन्?`
        : `With my ${list} allergy, are all my current medicines safe to continue?`,
    );
  }

  return Array.from(new Set(out)).slice(0, 4);
}
