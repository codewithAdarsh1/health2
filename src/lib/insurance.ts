import type {
  BillCategory,
  BillingLineItem,
  BillingRecord,
  BillPolicyEvaluation,
  ClaimChecklistItem,
  EvaluatedLineItem,
  InsurancePolicy,
  PolicyRiskWarning,
} from './types';

export function formatMoney(amount: number, currency = 'NPR'): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  const formatted = safe.toLocaleString('en-US');
  if (currency === 'NPR') return `Rs. ${formatted}`;
  if (currency === 'INR') return `₹${formatted}`;
  if (currency === 'USD') return `$${formatted}`;
  return `${currency} ${formatted}`;
}

export function daysSinceDate(dateStr: string, referenceNow: Date = new Date()): number {
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return 0;
  const diffMs = referenceNow.getTime() - parsed.getTime();
  return Math.max(0, Math.floor(diffMs / 86_400_000));
}

export interface PolicyUsageContext {
  usedAnnualBefore: number;
  usedOpdBefore: number;
  deductibleAlreadyMet?: number;
  now?: Date;
}

/**
 * Pure deterministic insurance policy evaluation engine.
 * Checks every line item against covered categories, excluded keywords, room caps,
 * pre-auth thresholds, annual & OPD limits, deductible, copay, and claim readiness rules.
 */
export function evaluateBillAgainstPolicy(
  bill: BillingRecord,
  policy: InsurancePolicy,
  usage: PolicyUsageContext = {
    usedAnnualBefore: policy.priorUsedAnnual,
    usedOpdBefore: policy.priorUsedOpd,
    deductibleAlreadyMet: 0,
  },
): BillPolicyEvaluation {
  const now = usage.now ?? new Date();
  const excludedTerms = policy.excludedKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
  const coveredSet = new Set<BillCategory>(policy.coveredCategories);

  const lineResults: EvaluatedLineItem[] = [];
  const risks: PolicyRiskWarning[] = [];

  const isOpdLike =
    bill.encounterType === 'opd' ||
    bill.encounterType === 'pharmacy' ||
    bill.encounterType === 'lab' ||
    bill.encounterType === 'imaging';

  let rawEligibleSubtotal = 0;
  let excludedTotal = 0;
  let preAuthFlagged = false;
  let roomCapExceeded = false;

  for (const item of bill.items) {
    const descLower = item.description.toLowerCase();
    const matchedKeyword = excludedTerms.find((kw) => kw.length >= 3 && descLower.includes(kw));

    // 1. Explicit exclusion keyword or non-covered category
    if (matchedKeyword || !coveredSet.has(item.category)) {
      excludedTotal += item.amount;
      const reason = matchedKeyword
        ? `Excluded keyword "${matchedKeyword}"`
        : `Category "${item.category}" is not covered by this policy`;
      const reasonNe = matchedKeyword
        ? `पोलिसीले नसमेट्ने वस्तु ("${matchedKeyword}")`
        : `यो श्रेणी ("${item.category}") पोलिसीमा समेटिएको छैन`;
      lineResults.push({
        item,
        eligibility: 'excluded',
        eligibleAmount: 0,
        outOfPocket: item.amount,
        reason,
        reasonNe,
      });
      continue;
    }

    // 2. Room rent daily cap check
    if (item.category === 'room' && policy.roomRentDailyCap > 0) {
      const qty = Math.max(1, item.quantity || 1);
      const dailyRate = item.unitPrice > 0 ? item.unitPrice : item.amount / qty;
      if (dailyRate > policy.roomRentDailyCap) {
        roomCapExceeded = true;
        const allowed = Math.min(item.amount, policy.roomRentDailyCap * qty);
        const oop = Math.max(0, item.amount - allowed);
        rawEligibleSubtotal += allowed;
        lineResults.push({
          item,
          eligibility: 'partial',
          eligibleAmount: allowed,
          outOfPocket: oop,
          reason: `Room rate exceeds daily cap of ${formatMoney(policy.roomRentDailyCap, policy.currency)}`,
          reasonNe: `कोठाको भाडा दैनिक सीमा (${formatMoney(policy.roomRentDailyCap, policy.currency)}) भन्दा बढी छ`,
        });
        continue;
      }
    }

    // 3. Pre-authorization threshold check
    if (
      policy.preAuthThreshold > 0 &&
      (item.category === 'procedure' || item.category === 'imaging') &&
      item.amount >= policy.preAuthThreshold &&
      !bill.preAuthObtained
    ) {
      preAuthFlagged = true;
      rawEligibleSubtotal += item.amount;
      lineResults.push({
        item,
        eligibility: 'preauth_required',
        eligibleAmount: item.amount,
        outOfPocket: 0,
        reason: `Requires pre-approval above ${formatMoney(policy.preAuthThreshold, policy.currency)}`,
        reasonNe: `${formatMoney(policy.preAuthThreshold, policy.currency)} माथिको खर्चमा पूर्व-स्वीकृति चाहिन्छ`,
      });
      continue;
    }

    // 4. Fully eligible item
    rawEligibleSubtotal += item.amount;
    lineResults.push({
      item,
      eligibility: 'covered',
      eligibleAmount: item.amount,
      outOfPocket: 0,
      reason: 'Covered under active plan benefits',
      reasonNe: 'तपाईंको पोलिसीले समेटेको छ',
    });
  }

  // Handle bill total discrepancy (tax/discount) if items exist
  const itemsSum = bill.items.reduce((sum, it) => sum + it.amount, 0);
  const totalBilled = bill.totalAmount > 0 ? bill.totalAmount : Math.max(0, itemsSum + bill.taxAmount - bill.discountAmount);

  // Per-visit cap
  let cappedEligible = rawEligibleSubtotal;
  if (isOpdLike && policy.perVisitCap > 0 && cappedEligible > policy.perVisitCap) {
    risks.push({
      severity: 'high',
      title: 'Per-visit cap exceeded',
      titleNe: 'प्रति-भेट सीमा नाघ्यो',
      detail: `Eligible amount ${formatMoney(cappedEligible, policy.currency)} exceeds your ${formatMoney(policy.perVisitCap, policy.currency)} per-visit cap.`,
      detailNe: `रकम ${formatMoney(cappedEligible, policy.currency)} ले प्रति-भेट सीमा (${formatMoney(policy.perVisitCap, policy.currency)}) नाघेको छ।`,
    });
    cappedEligible = policy.perVisitCap;
  }

  // Annual & OPD remaining limits before this bill
  const remainingAnnualBefore = Math.max(0, policy.annualLimit - usage.usedAnnualBefore);
  const remainingOpdBefore = Math.max(0, policy.opdLimit - usage.usedOpdBefore);

  // Apply deductible (only remaining unpaid deductible)
  const remainingDeductible = Math.max(0, policy.annualDeductible - (usage.deductibleAlreadyMet ?? 0));
  const deductibleApplied = Math.min(cappedEligible, remainingDeductible);
  const afterDeductible = Math.max(0, cappedEligible - deductibleApplied);

  // Apply copay percentage
  const copayAmount = Math.round((afterDeductible * Math.max(0, Math.min(100, policy.copayPercent))) / 100);
  let candidatePayout = Math.max(0, afterDeductible - copayAmount);

  // Enforce OPD sub-limit
  if (isOpdLike && policy.opdLimit > 0 && candidatePayout > remainingOpdBefore) {
    risks.push({
      severity: 'high',
      title: 'OPD annual sub-limit exceeded',
      titleNe: 'वार्षिक OPD सीमा नाघ्यो',
      detail: `This claim needs ${formatMoney(candidatePayout, policy.currency)}, but only ${formatMoney(remainingOpdBefore, policy.currency)} remains in your OPD cap.`,
      detailNe: `यो दाबीमा ${formatMoney(candidatePayout, policy.currency)} आवश्यक छ, तर OPD सीमामा ${formatMoney(remainingOpdBefore, policy.currency)} मात्र बाँकी छ।`,
    });
    candidatePayout = remainingOpdBefore;
  }

  // Enforce overall annual limit
  if (policy.annualLimit > 0 && candidatePayout > remainingAnnualBefore) {
    risks.push({
      severity: 'high',
      title: 'Annual policy limit exceeded',
      titleNe: 'वार्षिक पोलिसी सीमा नाघ्यो',
      detail: `Only ${formatMoney(remainingAnnualBefore, policy.currency)} remains in your annual limit of ${formatMoney(policy.annualLimit, policy.currency)}.`,
      detailNe: `वार्षिक सीमा (${formatMoney(policy.annualLimit, policy.currency)}) मध्ये ${formatMoney(remainingAnnualBefore, policy.currency)} मात्र बाँकी छ।`,
    });
    candidatePayout = remainingAnnualBefore;
  }

  const policyPays = Math.round(candidatePayout);
  const outOfPocketTotal = Math.max(0, Math.round(totalBilled - policyPays));

  const remainingAnnualAfter = Math.max(0, remainingAnnualBefore - policyPays);
  const remainingOpdAfter = isOpdLike ? Math.max(0, remainingOpdBefore - policyPays) : remainingOpdBefore;

  const annualUtilizationPercent =
    policy.annualLimit > 0
      ? Math.min(100, Math.round(((usage.usedAnnualBefore + policyPays) / policy.annualLimit) * 100))
      : 0;
  const opdUtilizationPercent =
    policy.opdLimit > 0
      ? Math.min(100, Math.round(((usage.usedOpdBefore + (isOpdLike ? policyPays : 0)) / policy.opdLimit) * 100))
      : 0;

  // Risk checks to prevent claim rejection
  if (excludedTotal > 0) {
    risks.push({
      severity: 'medium',
      title: 'Non-covered items detected',
      titleNe: 'पोलिसी बाहिरका वस्तु फेला परे',
      detail: `${formatMoney(excludedTotal, policy.currency)} of items are excluded and should be split or expected as out-of-pocket.`,
      detailNe: `${formatMoney(excludedTotal, policy.currency)} बराबरका वस्तु पोलिसीले नसमेट्ने देखियो।`,
    });
  }

  if (roomCapExceeded) {
    risks.push({
      severity: 'medium',
      title: 'Room rent above daily cap',
      titleNe: 'कोठा भाडा दैनिक सीमाभन्दा बढी',
      detail: `Insurers often deduct proportionate charges when room rent exceeds ${formatMoney(policy.roomRentDailyCap, policy.currency)}/day.`,
      detailNe: `दैनिक कोठा भाडा ${formatMoney(policy.roomRentDailyCap, policy.currency)} भन्दा बढी भएमा अतिरिक्त कटौती हुन सक्छ।`,
    });
  }

  if (preAuthFlagged) {
    risks.push({
      severity: 'high',
      title: 'Pre-authorization required before claiming',
      titleNe: 'दाबी अघि पूर्व-स्वीकृति आवश्यक',
      detail: `Obtain written pre-auth from ${policy.providerName} for high-value procedures/imaging to avoid rejection.`,
      detailNe: `ठूलो जाँच वा शल्यक्रियाका लागि ${policy.providerName} बाट पूर्व-स्वीकृति लिनुहोस्।`,
    });
  }

  const ageDays = daysSinceDate(bill.billDate, now);
  const withinWindow = ageDays <= policy.claimWindowDays;
  if (!withinWindow) {
    risks.push({
      severity: 'high',
      title: 'Claim window expired',
      titleNe: 'दाबी गर्ने समयसीमा सकियो',
      detail: `Bill is ${ageDays} days old, exceeding the ${policy.claimWindowDays}-day submission window.`,
      detailNe: `यो बिल ${ageDays} दिन पुरानो छ (${policy.claimWindowDays} दिनको सीमा नाघेको)।`,
    });
  } else if (policy.claimWindowDays - ageDays <= 7) {
    risks.push({
      severity: 'medium',
      title: 'Claim deadline approaching',
      titleNe: 'दाबी म्याद सकिन लागेको छ',
      detail: `Submit within ${policy.claimWindowDays - ageDays} day(s) to stay inside policy rules.`,
      detailNe: `पोलिसी अनुसार ${policy.claimWindowDays - ageDays} दिनभित्र दाबी बुझाउनुहोस्।`,
    });
  }

  if (!bill.hasItemizedReceipt) {
    risks.push({
      severity: 'high',
      title: 'Missing itemized receipt',
      titleNe: 'विस्तृत (itemized) रसिद छैन',
      detail: 'Ask the hospital/pharmacy for a detailed line-by-line bill instead of a summary slip.',
      detailNe: 'साधारण रसिदको सट्टा प्रत्येक वस्तु खुलाइएको विस्तृत बिल लिनुहोस्।',
    });
  }

  if (!bill.diagnosisMentioned.trim()) {
    risks.push({
      severity: 'medium',
      title: 'No diagnosis / clinical reason on bill',
      titleNe: 'बिलमा रोग/कारण उल्लेख छैन',
      detail: 'Claims without a matching doctor diagnosis note are frequently returned for clarification.',
      detailNe: 'डाक्टरको निदान वा कारण बिनाको दाबी फिर्ता हुन सक्छ।',
    });
  }

  const checklist: ClaimChecklistItem[] = [
    {
      id: 'itemized',
      label: 'Itemized bill attached',
      labelNe: 'विस्तृत बिल संलग्न',
      passed: bill.hasItemizedReceipt,
    },
    {
      id: 'stamp',
      label: 'Hospital stamp & signature',
      labelNe: 'अस्पताल छाप र हस्ताक्षर',
      passed: bill.hasDoctorStamp,
    },
    {
      id: 'rx',
      label: 'Matching prescription linked',
      labelNe: 'सम्बन्धित प्रेस्क्रिप्शन जोडिएको',
      passed: bill.hasPrescriptionAttached,
    },
    {
      id: 'diagnosis',
      label: 'Diagnosis / clinical note present',
      labelNe: 'निदान / डाक्टर नोट भएको',
      passed: Boolean(bill.diagnosisMentioned.trim()),
    },
    {
      id: 'window',
      label: `Submitted within ${policy.claimWindowDays} days`,
      labelNe: `${policy.claimWindowDays} दिनभित्रको बिल`,
      passed: withinWindow,
    },
    {
      id: 'preauth',
      label: 'Pre-authorization (if required)',
      labelNe: 'पूर्व-स्वीकृति (आवश्यक भएमा)',
      passed: !preAuthFlagged,
    },
  ];

  const hasHighRisk = risks.some((r) => r.severity === 'high');
  const staysInsidePolicy = !hasHighRisk && excludedTotal === 0 && outOfPocketTotal <= Math.round(totalBilled * 0.25);
  const claimReady = checklist.every((c) => c.passed);

  return {
    billId: bill.id,
    totalBilled,
    eligibleSubtotal: Math.round(cappedEligible),
    deductibleApplied: Math.round(deductibleApplied),
    copayAmount,
    policyPays,
    outOfPocketTotal,
    remainingAnnualAfter,
    remainingOpdAfter,
    annualUtilizationPercent,
    opdUtilizationPercent,
    lineResults,
    risks,
    checklist,
    staysInsidePolicy,
    claimReady,
  };
}

/**
 * Evaluate a list of bills sequentially so annual/OPD limits roll forward accurately.
 */
export function evaluateAllBills(
  bills: readonly BillingRecord[],
  policy: InsurancePolicy,
  now: Date = new Date(),
): Map<string, BillPolicyEvaluation> {
  const map = new Map<string, BillPolicyEvaluation>();
  const sorted = [...bills].sort((a, b) => a.billDate.localeCompare(b.billDate));
  let usedAnnual = policy.priorUsedAnnual;
  let usedOpd = policy.priorUsedOpd;
  let deductibleMet = 0;

  for (const bill of sorted) {
    const evalResult = evaluateBillAgainstPolicy(bill, policy, {
      usedAnnualBefore: usedAnnual,
      usedOpdBefore: usedOpd,
      deductibleAlreadyMet: deductibleMet,
      now,
    });
    map.set(bill.id, evalResult);
    usedAnnual += evalResult.policyPays;
    if (
      bill.encounterType === 'opd' ||
      bill.encounterType === 'pharmacy' ||
      bill.encounterType === 'lab' ||
      bill.encounterType === 'imaging'
    ) {
      usedOpd += evalResult.policyPays;
    }
    deductibleMet += evalResult.deductibleApplied;
  }

  return map;
}

/**
 * Quick pre-spend checker: "Will this estimated expense stay inside my policy?"
 */
export function simulateExpenseCheck(
  params: {
    description: string;
    category: BillCategory;
    amount: number;
    encounterType: BillingRecord['encounterType'];
    hasPreAuth?: boolean;
  },
  policy: InsurancePolicy,
  currentUsedAnnual: number,
  currentUsedOpd: number,
): BillPolicyEvaluation {
  const mockItem: BillingLineItem = {
    id: 'sim-item',
    description: params.description.trim() || params.category,
    category: params.category,
    quantity: 1,
    unitPrice: params.amount,
    amount: params.amount,
  };
  const mockBill: BillingRecord = {
    id: 'sim-bill',
    providerName: 'Planned visit',
    invoiceNumber: 'SIM',
    billDate: new Date().toISOString().slice(0, 10),
    currency: policy.currency,
    encounterType: params.encounterType,
    diagnosisMentioned: 'Planned consultation',
    hasItemizedReceipt: true,
    hasDoctorStamp: true,
    hasPrescriptionAttached: true,
    preAuthObtained: Boolean(params.hasPreAuth),
    taxAmount: 0,
    discountAmount: 0,
    totalAmount: params.amount,
    claimStatus: 'draft',
    items: [mockItem],
  };
  return evaluateBillAgainstPolicy(mockBill, policy, {
    usedAnnualBefore: currentUsedAnnual,
    usedOpdBefore: currentUsedOpd,
    deductibleAlreadyMet: policy.annualDeductible,
  });
}

export const POLICY_PRESETS: readonly Omit<InsurancePolicy, 'id' | 'policyNumber'>[] = [
  {
    providerName: 'Nepal Health Insurance Board (HIB)',
    planName: 'Family Social Health Plan',
    currency: 'NPR',
    annualLimit: 100000,
    opdLimit: 25000,
    roomRentDailyCap: 1500,
    perVisitCap: 10000,
    annualDeductible: 0,
    copayPercent: 10,
    preAuthThreshold: 15000,
    claimWindowDays: 30,
    coveredCategories: ['consultation', 'pharmacy', 'lab', 'imaging', 'room', 'procedure'],
    excludedKeywords: ['cosmetic', 'vitamin', 'supplement', 'protein', 'shampoo', 'soap', 'registration', 'admission kit', 'diet', 'parking', 'admin'],
    priorUsedAnnual: 14200,
    priorUsedOpd: 8500,
  },
  {
    providerName: 'Shikhar Care Family Floater',
    planName: 'Comprehensive Medical Shield',
    currency: 'NPR',
    annualLimit: 300000,
    opdLimit: 40000,
    roomRentDailyCap: 4500,
    perVisitCap: 20000,
    annualDeductible: 2000,
    copayPercent: 10,
    preAuthThreshold: 25000,
    claimWindowDays: 45,
    coveredCategories: ['consultation', 'pharmacy', 'lab', 'imaging', 'room', 'procedure', 'consumable'],
    excludedKeywords: ['cosmetic', 'aesthetic', 'multivitamin', 'protein powder', 'toiletry', 'registration fee', 'food', 'convenience'],
    priorUsedAnnual: 28000,
    priorUsedOpd: 11000,
  },
  {
    providerName: 'Employer Group Health Plan',
    planName: 'Corporate OPD + IPD Cover',
    currency: 'NPR',
    annualLimit: 500000,
    opdLimit: 75000,
    roomRentDailyCap: 6000,
    perVisitCap: 30000,
    annualDeductible: 0,
    copayPercent: 0,
    preAuthThreshold: 35000,
    claimWindowDays: 60,
    coveredCategories: ['consultation', 'pharmacy', 'lab', 'imaging', 'room', 'procedure', 'consumable'],
    excludedKeywords: ['cosmetic', 'spa', 'gym', 'supplement', 'registration fee'],
    priorUsedAnnual: 42000,
    priorUsedOpd: 14500,
  },
];
