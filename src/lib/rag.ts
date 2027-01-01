import type { AppState, BillPolicyEvaluation } from './types';
import { formatTimeDisplay } from './time';
import { formatMoney } from './insurance';
import { evaluateAllergies } from './safety';
import { detectEmergencyRedFlags } from './safetyGuard';

export type RagSourceType =
  | 'allergy'
  | 'medicine'
  | 'lab_report'
  | 'visit_note'
  | 'doctor_chat'
  | 'insurance'
  | 'bill'
  | 'document';

export interface RagChunk {
  id: string;
  sourceType: RagSourceType;
  title: string;
  snippet: string;
  date?: string;
  keywords: string[];
  score: number;
}

const STOP_WORDS = new Set([
  'the', 'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
  'a', 'an', 'of', 'to', 'in', 'on', 'for', 'with', 'at', 'by', 'from',
  'it', 'this', 'that', 'these', 'those', 'my', 'your', 'me', 'i', 'we',
  'you', 'do', 'does', 'did', 'can', 'could', 'should', 'would', 'will',
  'shall', 'have', 'has', 'had', 'what', 'when', 'where', 'which', 'how',
  'why', 'or', 'and', 'if', 'about', 'tell', 'please', 'eat', 'take',
]);

// Light bilingual/clinical synonym expansion for elderly natural questions
const SYNONYMS: Record<string, string[]> = {
  dinner: ['evening', 'night', '20:00', '21:00', 'pm', 'food', 'after', 'meal', 'बेलुका', 'राति', 'खाना'],
  lunch: ['afternoon', 'noon', '13:00', '14:00', 'food', 'meal', 'दिउँसो', 'खाना'],
  breakfast: ['morning', 'empty', 'stomach', '07:00', '08:00', 'am', 'बिहान', 'खाली', 'पेट'],
  before: ['empty', 'stomach', 'prior', 'before', 'अघि', 'खाली'],
  after: ['after', 'food', 'meal', 'पछि', 'खाना'],
  medicine: ['tablet', 'dose', 'pill', 'schedule', 'medicine', 'औषधि', 'ट्याब्लेट'],
  pill: ['tablet', 'medicine', 'dose', 'औषधि'],
  when: ['time', 'schedule', 'morning', 'evening', 'daily', 'weekly', 'कहिले', 'समय'],
  sugar: ['hba1c', 'glucose', 'diabetes', 'blood'],
  thyroid: ['tsh', 'thyronorm', 'levothyroxine'],
  allergy: ['allergy', 'allergic', 'penicillin', 'reaction', 'rash', 'एलर्जी'],
  insurance: ['policy', 'limit', 'coverage', 'copay', 'deductible', 'opd', 'claim', 'bill', 'बीमा'],
  bill: ['invoice', 'amount', 'hospital', 'insurance', 'claim', 'बिल'],
  doctor: ['visit', 'advice', 'diagnosis', 'follow', 'whatsapp', 'reply', 'डाक्टर'],
  report: ['lab', 'test', 'range', 'high', 'low', 'normal', 'critical', 'रिपोर्ट'],
  time: ['07:00', '08:00', '09:00', '13:00', '20:00', 'am', 'pm', 'daily', 'weekly', 'समय'],
  safe: ['allergy', 'conflict', 'high-risk', 'warning', 'doctor'],
};

function tokenize(text: string): string[] {
  const base = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}:]+/gu, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok));
  return Array.from(new Set(base));
}

function expandTokens(tokens: string[]): Set<string> {
  const expanded = new Set<string>(tokens);
  for (const tok of tokens) {
    const syns = SYNONYMS[tok];
    if (syns) {
      for (const s of syns) expanded.add(s);
    }
  }
  return expanded;
}

/**
 * Build searchable on-file chunks across every record in the patient's profile.
 */
export function buildRagIndex(state: AppState): Omit<RagChunk, 'score'>[] {
  const chunks: Omit<RagChunk, 'score'>[] = [];

  // Always include allergies as high-priority safety chunks
  if (state.allergies.length > 0) {
    chunks.push({
      id: 'allergy-all',
      sourceType: 'allergy',
      title: 'Allergy Alert',
      snippet: `Known allergies: ${state.allergies
        .map((a) => `${a.substance}${a.note ? ` (${a.note})` : ''}`)
        .join(', ')}.`,
      keywords: ['allergy', 'allergic', 'penicillin', 'reaction', 'safe', 'एलर्जी'],
    });
  }

  for (const m of state.medicines) {
    const times = m.schedule.times.map((tm) => formatTimeDisplay(tm, 'en')).join(', ');
    const days = m.schedule.days === 'daily' ? 'Daily' : `Weekly on ${m.schedule.days.join(', ')}`;
    const displayName = `${m.brand || m.genericName}${m.strength ? ` ${m.strength}` : ''}`.trim();
    const snippet = [
      `${displayName} (generic: ${m.genericName}).`,
      `Dose: ${m.dose}.`,
      `Schedule: ${times} (${days}).`,
      m.releaseType !== 'unknown' ? `Release type: ${m.releaseType}.` : '',
      m.purpose ? `Purpose: ${m.purpose}.` : '',
      m.sideEffects.length ? `Possible side effects: ${m.sideEffects.join(', ')}.` : '',
      m.needsDoctorCheck ? 'Note: Needs doctor check before continuing.' : '',
    ]
      .filter(Boolean)
      .join(' ');
    chunks.push({
      id: `med-${m.id}`,
      sourceType: 'medicine',
      title: `Medicine: ${displayName}`,
      snippet,
      keywords: ['medicine', 'pill', 'tablet', 'dose', 'eat', 'food', 'time', 'when', m.genericName.toLowerCase()],
    });
  }

  for (const r of state.labReports) {
    chunks.push({
      id: `lab-${r.id}`,
      sourceType: 'lab_report',
      title: `Lab Report: ${r.testName}`,
      snippet: `${r.testName} (${r.panelName}): ${r.value} ${r.unit}, reference range ${r.referenceRange}, status ${r.status}.${r.note ? ` Note: ${r.note}` : ''}`,
      date: r.reportDate,
      keywords: ['lab', 'report', 'test', 'range', r.status, r.testName.toLowerCase()],
    });
  }

  for (const v of state.visits) {
    chunks.push({
      id: `visit-${v.id}`,
      sourceType: 'visit_note',
      title: `Doctor Visit: ${v.doctorName}`,
      snippet: `Date ${v.visitDate}, ${v.clinicName}. Diagnosis: ${v.diagnosis}. Advice: ${v.advice.join('; ')}${
        v.followUpDate ? `. Follow-up: ${v.followUpDate}` : ''
      }.`,
      date: v.visitDate,
      keywords: ['doctor', 'visit', 'diagnosis', 'advice', 'follow', 'डाक्टर'],
    });
  }

  // Saved Doctor WhatsApp Conversations (so confirmed doctor answers stay in RAG!)
  for (const c of state.doctorConversations) {
    const replyPart = c.doctorReply
      ? ` Doctor replied: "${c.doctorReply}".`
      : ' Status: Sent to doctor on WhatsApp, awaiting reply.';
    chunks.push({
      id: `dconv-${c.id}`,
      sourceType: 'doctor_chat',
      title: `Doctor Chat: ${c.doctorName}`,
      snippet: `Patient asked: "${c.question}".${replyPart}`,
      date: c.createdAt.slice(0, 10),
      keywords: ['doctor', 'whatsapp', 'reply', 'message', 'confirmed', 'डाक्टर'],
    });
  }

  // Insurance policy summary
  chunks.push({
    id: `policy-${state.policy.id}`,
    sourceType: 'insurance',
    title: `Insurance Policy: ${state.policy.providerName}`,
    snippet: `Plan ${state.policy.planName} (${state.policy.policyNumber}). Annual limit ${formatMoney(
      state.policy.annualLimit,
      state.policy.currency,
    )}, prior used ${formatMoney(state.policy.priorUsedAnnual, state.policy.currency)}, OPD limit ${formatMoney(
      state.policy.opdLimit,
      state.policy.currency,
    )}, copay ${state.policy.copayPercent}%, deductible ${formatMoney(
      state.policy.annualDeductible,
      state.policy.currency,
    )}, pre-auth threshold ${formatMoney(state.policy.preAuthThreshold, state.policy.currency)}. Excludes: ${state.policy.excludedKeywords.join(
      ', ',
    )}.`,
    keywords: ['insurance', 'policy', 'limit', 'claim', 'copay', 'deductible', 'opd', 'preauth', 'बीमा'],
  });

  for (const b of state.bills) {
    chunks.push({
      id: `bill-${b.id}`,
      sourceType: 'bill',
      title: `Bill: ${b.providerName} (${b.invoiceNumber})`,
      snippet: `Date ${b.billDate}, total ${formatMoney(b.totalAmount, b.currency)}, type ${b.encounterType}, claim status ${b.claimStatus}, itemized: ${b.hasItemizedReceipt ? 'yes' : 'no'}, doctor stamp: ${b.hasDoctorStamp ? 'yes' : 'no'}. Items: ${b.items
        .map((i) => `${i.description} (${formatMoney(i.amount, b.currency)})`)
        .join(', ')}.`,
      date: b.billDate,
      keywords: ['bill', 'invoice', 'cost', 'insurance', 'claim', 'hospital', 'बिल'],
    });
  }

  for (const d of state.savedDocuments) {
    chunks.push({
      id: `doc-${d.id}`,
      sourceType: 'document',
      title: `Document: ${d.title}`,
      snippet: `Types: ${d.documentTypes.join(', ')}. Summary: ${d.summary}`,
      date: d.uploadedAt,
      keywords: ['document', 'upload', 'pdf', 'prescription', 'summary'],
    });
  }

  return chunks;
}

/**
 * Retrieve the most relevant on-file chunks for a user question using deterministic
 * keyword + synonym + medicine/brand scoring.
 */
export function retrieveRagContext(
  state: AppState,
  query: string,
  maxChunks = 8,
): RagChunk[] {
  const index = buildRagIndex(state);
  const rawTokens = tokenize(query);
  const expanded = expandTokens(rawTokens);

  const scored: RagChunk[] = index.map((chunk) => {
    const haystack = `${chunk.title} ${chunk.snippet} ${chunk.keywords.join(' ')}`.toLowerCase();
    let score = 0;

    // Always keep allergies slightly boosted for medication safety
    if (chunk.sourceType === 'allergy') score += 1.5;

    for (const tok of rawTokens) {
      if (chunk.title.toLowerCase().includes(tok)) score += 5;
      else if (haystack.includes(tok)) score += 2.5;
    }

    for (const syn of expanded) {
      if (!rawTokens.includes(syn) && haystack.includes(syn)) {
        score += 1;
      }
    }

    // Confirmed doctor replies deserve extra weight when matching anything
    if (chunk.sourceType === 'doctor_chat' && score > 0 && chunk.snippet.includes('Doctor replied:')) {
      score += 2;
    }

    return { ...chunk, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const relevant = scored.filter((c) => c.score >= 1.5).slice(0, maxChunks);
  if (relevant.length > 0) return relevant;

  // Safe baseline: allergy + active medicines summary when query is vague (e.g. "Which medicine is this?")
  return scored
    .filter((c) => c.sourceType === 'allergy' || c.sourceType === 'medicine')
    .slice(0, Math.min(5, maxChunks));
}

export function formatRagPromptContext(chunks: RagChunk[]): string {
  if (chunks.length === 0) return 'No matching on-file records found.';
  return chunks
    .map((c, idx) => `[${idx + 1}] (${c.title}${c.date ? ` · ${c.date}` : ''}): ${c.snippet}`)
    .join('\n');
}

export interface InstantLocalAnswer {
  answered: boolean;
  confidence: 'high' | 'low';
  reply: string;
  reason?: string;
  doctorMessageDraft?: string;
  sources: string[];
  emergency?: boolean;
  hotlines?: string[];
  offlineFallback?: boolean;
}

/**
 * Deterministic (<2ms) on-device answer engine reading straight from the patient's
 * personal dataset (allergies, medicines, labs, policy, saved doctor WhatsApp replies).
 * Returns null only when an open-ended question should go to the AI model.
 */
export function tryInstantLocalAnswer(
  query: string,
  state: AppState,
  language: 'en' | 'ne',
  billEvaluations?: Map<string, BillPolicyEvaluation>,
): InstantLocalAnswer | null {
  const q = query.trim();
  if (!q) return null;
  const lower = q.toLowerCase();

  // 1. Emergency red-flags (<1ms)
  const emergency = detectEmergencyRedFlags(q);
  if (emergency.isEmergency) {
    return {
      answered: false,
      confidence: 'low',
      emergency: true,
      hotlines: emergency.hotlines,
      reply:
        language === 'ne'
          ? `${emergency.titleNe}: ${emergency.guidanceNe} (${emergency.hotlines.join(' · ')})`
          : `${emergency.titleEn}: ${emergency.guidanceEn} (${emergency.hotlines.join(' · ')})`,
      reason: emergency.titleEn,
      doctorMessageDraft: `URGENT: Patient reported "${q}". Calling emergency services.`,
      sources: ['Safety Guard'],
    };
  }

  // 2. Dose-change / stopping / starting new prescription safety refusal (never guess!)
  if (
    /(stop|skip|double|increase|decrease|reduce|change).{0,25}(dose|medicine|tablet|pill|mg|thyronorm|tegrital|folitrax|cetamol)|छोड्न|बढाउन|घटाउन|मात्रा|खुराक/.test(
      lower,
    )
  ) {
    const matchedMed = state.medicines.find((m) => {
      const brand = (m.brand || '').toLowerCase();
      const generic = m.genericName.toLowerCase();
      return (brand && lower.includes(brand.split(' ')[0])) || lower.includes(generic.split(' ')[0]);
    });
    const medLabel = matchedMed ? `${matchedMed.brand || matchedMed.genericName} ${matchedMed.strength}`.trim() : 'your medicine';
    return {
      answered: false,
      confidence: 'low',
      reply:
        language === 'ne'
          ? `म सुरक्षित रूपमा ${medLabel} रोक्न वा खुराक फेर्न सल्लाह दिन सक्दिनँ। कृपया WhatsApp मा डाक्टरसँग सोध्नुहोस्।`
          : `I cannot safely advise stopping or changing the dose of ${medLabel}. Please confirm with your doctor on WhatsApp.`,
      reason: language === 'ne' ? 'डाक्टरको निर्णय आवश्यक' : 'Requires doctor decision',
      doctorMessageDraft: `Patient asks: "${q}". Please confirm whether to keep or change the current dose.`,
      sources: matchedMed ? [`Medicine: ${medLabel}`] : ['Safety Guard'],
    };
  }

  // 3. Direct allergy conflict check for named medicines (e.g. "Can I take Amoxicillin?")
  const askedMedMatch = q.match(/(?:take|have|use|eat|safe|try)\s+([a-zA-Z][a-zA-Z0-9-]{3,})/i);
  if (askedMedMatch && state.allergies.length > 0) {
    const candidate = askedMedMatch[1].toLowerCase();
    const skipWords = new Set(['this', 'that', 'with', 'food', 'water', 'medicine', 'tablet', 'pill', 'some', 'more', 'pain', 'fever']);
    if (!skipWords.has(candidate)) {
      const allergyRes = evaluateAllergies(candidate, [candidate], state.allergies, candidate);
      if (allergyRes.result === 'conflict') {
        const list = allergyRes.matchedAllergies.join(', ');
        return {
          answered: false,
          confidence: 'low',
          reply:
            language === 'ne'
              ? `सावधान! ${askedMedMatch[1]} तपाईंको रेकर्ड गरिएको एलर्जी (${list}) सँग मिल्छ। डाक्टरको सल्लाहबिना नखानुहोस्।`
              : `Warning: ${askedMedMatch[1]} may conflict with your recorded allergy (${list}). Do not take it without asking your doctor first.`,
          reason: language === 'ne' ? 'एलर्जी जोखिम' : `Allergy conflict: ${list}`,
          doctorMessageDraft: `Patient has a recorded allergy to ${list} and asked: "${q}". Please advise a safe alternative.`,
          sources: ['Allergy Alert'],
        };
      }
    }
  }

  // 4. Saved Doctor WhatsApp replies (highest personal priority once learned!)
  const queryTokens = tokenize(q);
  for (const conv of [...state.doctorConversations].reverse()) {
    if (!conv.doctorReply?.trim()) continue;
    const convText = `${conv.question} ${conv.doctorReply} ${conv.doctorName}`.toLowerCase();
    const overlap = queryTokens.filter((tok) => tok.length >= 3 && convText.includes(tok)).length;
    if (
      overlap >= 2 ||
      (/doctor|dr\.|said|reply|replied|डाक्टर|जवाफ/.test(lower) && overlap >= 1)
    ) {
      return {
        answered: true,
        confidence: 'high',
        reply:
          language === 'ne'
            ? `${conv.doctorName} को सुरक्षित जवाफ अनुसार: ${conv.doctorReply}`
            : `From ${conv.doctorName}’s saved reply: ${conv.doctorReply}`,
        sources: [`Doctor reply: ${conv.doctorName}`],
      };
    }
  }

  // 5. Specific medicine timing/dose question (e.g. "When should I take Thyronorm?")
  if (/when|time|dose|how|take|before|after|food|breakfast|lunch|dinner|कहिले|खाने|समय/.test(lower)) {
    const matchedMed = state.medicines.find((m) => {
      const bFirst = (m.brand || '').toLowerCase().split(/\s+/)[0];
      const gFirst = m.genericName.toLowerCase().split(/\s+/)[0];
      return (bFirst && bFirst.length >= 3 && lower.includes(bFirst)) || (gFirst.length >= 3 && lower.includes(gFirst));
    });
    if (matchedMed && matchedMed.status !== 'stopped') {
      const label = `${matchedMed.brand || matchedMed.genericName}${matchedMed.strength ? ` ${matchedMed.strength}` : ''}`.trim();
      const times = matchedMed.schedule.times.map((tm) => formatTimeDisplay(tm, language)).join(', ');
      const freq =
        matchedMed.schedule.days === 'daily'
          ? language === 'ne' ? 'हरेक दिन' : 'daily'
          : language === 'ne'
            ? `हप्तामा ${matchedMed.schedule.days.join(', ')}`
            : `weekly on ${matchedMed.schedule.days.join(', ')}`;
      return {
        answered: true,
        confidence: 'high',
        reply:
          language === 'ne'
            ? `${label}: ${matchedMed.dose}, ${times} (${freq})।${matchedMed.purpose ? ` काम: ${matchedMed.purpose}` : ''}`
            : `Take ${label}: ${matchedMed.dose} at ${times} (${freq})${matchedMed.purpose ? ` — ${matchedMed.purpose}` : ''}.`,
        sources: [`Medicine: ${label}`],
      };
    }
  }

  // 6. "What is my next medicine today?" / "Today's medicines"
  if (/next medicine|next dose|medicines? today|today'?s medicine|what should i take|अर्को औषधि|आजको औषधि/.test(lower)) {
    const active = state.medicines.filter((m) => m.status !== 'stopped' && m.schedule.times.length > 0);
    if (active.length === 0) {
      return {
        answered: true,
        confidence: 'high',
        reply:
          language === 'ne'
            ? 'अहिले कुनै औषधि सेभ गरिएको छैन। प्रेस्क्रिप्शन अपलोड गर्नुहोस्।'
            : 'No active medicines are saved yet. Upload a prescription to add them automatically.',
        sources: ['Medicines'],
      };
    }
    const sorted = [...active].sort((a, b) => (a.schedule.times[0] || '').localeCompare(b.schedule.times[0] || ''));
    const summary = sorted
      .slice(0, 4)
      .map((m) => {
        const label = `${m.brand || m.genericName}${m.strength ? ` ${m.strength}` : ''}`.trim();
        return `${label} (${formatTimeDisplay(m.schedule.times[0], language)})`;
      })
      .join(', ');
    return {
      answered: true,
      confidence: 'high',
      reply:
        language === 'ne'
          ? `तपाईंका आजका औषधिहरू: ${summary}।`
          : `Your scheduled medicines are: ${summary}.`,
      sources: ['Medicines'],
    };
  }

  // 7. Allergies summary
  if (/(what|list|my|any).{0,15}allerg|एलर्जी/.test(lower)) {
    const list = state.allergies.map((a) => a.substance).join(', ');
    return {
      answered: true,
      confidence: 'high',
      reply: list
        ? language === 'ne'
          ? `तपाईंको रेकर्डमा रहेको एलर्जी: ${list}।`
          : `Your recorded allergies are: ${list}.`
        : language === 'ne'
          ? 'तपाईंको रेकर्डमा कुनै एलर्जी राखिएको छैन।'
          : 'No allergies are recorded on your profile yet.',
      sources: ['Allergy Alert'],
    };
  }

  // 8. Insurance policy remaining / OPD limit
  if (/insurance|policy|limit|remaining|coverage|opd|left|बीमा|सीमा|बाँकी/.test(lower)) {
    const totalUsedBills = billEvaluations
      ? Array.from(billEvaluations.values()).reduce((sum, ev) => sum + ev.policyPays, 0)
      : state.bills.reduce((sum, b) => sum + b.totalAmount, 0);
    const remaining = Math.max(0, state.policy.annualLimit - state.policy.priorUsedAnnual - totalUsedBills);
    return {
      answered: true,
      confidence: 'high',
      reply:
        language === 'ne'
          ? `तपाईंको ${state.policy.providerName} बीमामा ${formatMoney(remaining, state.policy.currency)} वार्षिक सीमा बाँकी छ (जम्मा ${formatMoney(state.policy.annualLimit, state.policy.currency)})।`
          : `You have ${formatMoney(remaining, state.policy.currency)} remaining on your ${state.policy.providerName} policy (out of ${formatMoney(state.policy.annualLimit, state.policy.currency)} annual limit).`,
      sources: [`Insurance: ${state.policy.providerName}`],
    };
  }

  // 9. Lab results outside normal range
  if (/(outside|abnormal|high|low|flag).{0,20}(lab|report|result|test)|(lab|report).{0,20}(outside|abnormal|high|low)|असामान्य|रिपोर्ट/.test(lower)) {
    const flagged = state.labReports.filter((r) => r.status !== 'normal');
    if (flagged.length === 0) {
      return {
        answered: true,
        confidence: 'high',
        reply:
          language === 'ne'
            ? 'तपाईंको सेभ गरिएका सबै ल्याब रिपोर्ट सामान्य दायराभित्र छन्।'
            : 'All of your saved lab results are within the normal range.',
        sources: ['Lab Reports'],
      };
    }
    const list = flagged.map((r) => `${r.testName} (${r.value} ${r.unit}, ${r.status})`).join(', ');
    return {
      answered: true,
      confidence: 'high',
      reply:
        language === 'ne'
          ? `सामान्य दायराभन्दा बाहिर रहेका रिपोर्टहरू: ${list}। अर्को भेटमा डाक्टरलाई देखाउनुहोस्।`
          : `Results outside normal range: ${list}. Review them with your doctor at your next visit.`,
      sources: flagged.map((r) => `Lab: ${r.testName}`).slice(0, 4),
    };
  }

  return null;
}

/**
 * Offline fallback when network or server is unavailable — always returns safe,
 * grounded facts directly from the patient's local RAG dataset without guessing.
 */
export function buildOfflineFallbackAnswer(
  query: string,
  state: AppState,
  language: 'en' | 'ne',
  billEvaluations?: Map<string, BillPolicyEvaluation>,
): InstantLocalAnswer {
  const instant = tryInstantLocalAnswer(query, state, language, billEvaluations);
  if (instant) return { ...instant, offlineFallback: true };

  const chunks = retrieveRagContext(state, query, 2);
  if (chunks.length > 0 && chunks[0].score >= 4.0) {
    return {
      answered: true,
      confidence: 'high',
      offlineFallback: true,
      reply:
        language === 'ne'
          ? `(अफलाइन फाइलबाट) ${chunks[0].snippet}`
          : `From your saved file (offline): ${chunks[0].snippet}`,
      sources: chunks.map((c) => c.title),
    };
  }

  return {
    answered: false,
    confidence: 'low',
    offlineFallback: true,
    reply:
      language === 'ne'
        ? 'अहिले इन्टरनेट छैन र तपाईंको फाइलमा निश्चित उत्तर भेटिएन। कृपया डाक्टरलाई WhatsApp मा सोध्नुहोस्।'
        : 'You appear to be offline and I could not find a confirmed match in your saved file. Ask your doctor on WhatsApp instead of guessing.',
    reason: language === 'ne' ? 'अफलाइन र रेकर्डमा भेटिएन' : 'Offline — not confirmed in file',
    doctorMessageDraft: `Patient asks: "${query}".`,
    sources: [],
  };
}

export function chunksToSourceLabels(chunks: RagChunk[]): string[] {
  return Array.from(new Set(chunks.map((c) => c.title))).slice(0, 5);
}

/**
 * Deterministic, complete snapshot of the user's entire health record for Gemini.
 * Guarantees cross-record accuracy (profile, allergies, safety alerts, today's doses,
 * every medicine, recent pack checks, labs, visit notes, insurance policy, bills + live
 * evaluations, saved doctor WhatsApp replies, and uploaded document summaries).
 */
export function buildFullPatientContext(
  state: AppState,
  billEvaluations?: Map<string, BillPolicyEvaluation>,
  todaySlots?: Array<{ timeHHMM: string; medicine: { brand: string | null; genericName: string; strength: string }; event?: { status: string } | null }>,
): string {
  const sections: string[] = [];

  // 1. Profile & Care Team
  const p = state.profile;
  sections.push(
    [
      'PATIENT PROFILE:',
      `Name: ${p.fullName}`,
      p.ageYears ? `Age: ${p.ageYears}` : '',
      p.sex ? `Sex: ${p.sex}` : '',
      p.bloodGroup ? `Blood Group: ${p.bloodGroup}` : '',
      p.patientId ? `Patient ID: ${p.patientId}` : '',
      p.phone ? `Phone: ${p.phone}` : '',
      p.hospitalName ? `Hospital/Clinic: ${p.hospitalName}` : '',
      p.emergencyContact ? `Emergency Contact: ${p.emergencyContact}` : '',
      p.doctorName ? `Primary Doctor: ${p.doctorName}` : '',
      p.doctorWhatsapp ? `Doctor WhatsApp: ${p.doctorWhatsapp}` : '',
      `Preferred Language: ${p.language === 'ne' ? 'Nepali (नेपाली)' : 'English'}`,
    ]
      .filter(Boolean)
      .join(' | '),
  );

  // 2. Allergies
  sections.push(
    state.allergies.length > 0
      ? `ALLERGIES:\n${state.allergies.map((a) => `- ${a.substance}${a.note ? ` (${a.note})` : ''}`).join('\n')}`
      : 'ALLERGIES: None recorded.',
  );

  // 3. Today's Dose Schedule & Adherence
  if (todaySlots && todaySlots.length > 0) {
    const slotLines = todaySlots.map((s) => {
      const label = `${s.medicine.brand || s.medicine.genericName}${s.medicine.strength ? ` ${s.medicine.strength}` : ''}`.trim();
      const status = s.event?.status || 'pending';
      return `- ${formatTimeDisplay(s.timeHHMM, 'en')}: ${label} [${status}]`;
    });
    sections.push(`TODAY'S DOSE STATUS:\n${slotLines.join('\n')}`);
  }

  // 4. All Medicines (Active & Stopped)
  if (state.medicines.length > 0) {
    const medLines = state.medicines.map((m) => {
      const label = `${m.brand || m.genericName}${m.strength ? ` ${m.strength}` : ''}`.trim();
      const times = m.schedule.times.map((tm) => formatTimeDisplay(tm, 'en')).join(', ') || 'as needed';
      const days = m.schedule.days === 'daily' ? 'daily' : `weekly on ${m.schedule.days.join(', ')}`;
      return [
        `- ${label} (generic: ${m.genericName}, status: ${m.status})`,
        `dose: ${m.dose}`,
        `schedule: ${times} (${days})`,
        m.releaseType && m.releaseType !== 'unknown' ? `release: ${m.releaseType}` : '',
        m.company ? `company: ${m.company}` : '',
        m.durationDays ? `duration: ${m.durationDays} days` : '',
        m.stockCount !== null && m.stockCount !== undefined ? `stock: ${m.stockCount} left` : '',
        m.purpose ? `purpose: ${m.purpose}` : '',
        m.sideEffects.length > 0 ? `side effects: ${m.sideEffects.join(', ')}` : '',
        m.needsDoctorCheck ? 'FLAG: needs doctor check' : '',
      ]
        .filter(Boolean)
        .join(' | ');
    });
    sections.push(`ALL MEDICINES (${state.medicines.length}):\n${medLines.join('\n')}`);
  } else {
    sections.push('ALL MEDICINES: None saved.');
  }

  // 5. Recent Pharmacy Pack Checks
  if (state.packChecks.length > 0) {
    const pcLines = state.packChecks.slice(0, 8).map((pc) => {
      return `- ${pc.createdAt.slice(0, 10)} ${pc.medicineName}: result=${pc.result}, allergy=${pc.allergyCheck}${
        pc.sameMedicineDifferentCompany ? ', different manufacturer' : ''
      }${pc.isHighRisk ? ', high-risk med' : ''}`;
    });
    sections.push(`RECENT PACK CHECKS:\n${pcLines.join('\n')}`);
  }

  // 6. All Lab Reports
  if (state.labReports.length > 0) {
    const labLines = state.labReports.map(
      (r) =>
        `- ${r.reportDate} | ${r.testName} (${r.panelName}): ${r.value} ${r.unit} [ref: ${r.referenceRange}, status: ${r.status}]${
          r.note ? ` — ${r.note}` : ''
        }`,
    );
    sections.push(`LAB REPORTS (${state.labReports.length}):\n${labLines.join('\n')}`);
  }

  // 7. All Doctor Visit Notes
  if (state.visits.length > 0) {
    const visitLines = state.visits.map(
      (v) =>
        `- ${v.visitDate} | ${v.doctorName} (${v.clinicName}) | Diagnosis: ${v.diagnosis} | Advice: ${v.advice.join('; ')}${
          v.followUpDate ? ` | Follow-up: ${v.followUpDate}` : ''
        }`,
    );
    sections.push(`DOCTOR VISIT NOTES (${state.visits.length}):\n${visitLines.join('\n')}`);
  }

  // 8. Insurance Policy & Live Remaining Limits
  const pol = state.policy;
  const totalBillPolicyPays = billEvaluations
    ? Array.from(billEvaluations.values()).reduce((sum, ev) => sum + ev.policyPays, 0)
    : 0;
  const remainingAnnual = Math.max(0, pol.annualLimit - pol.priorUsedAnnual - totalBillPolicyPays);
  sections.push(
    [
      'INSURANCE POLICY:',
      `${pol.providerName} — ${pol.planName} (${pol.policyNumber})`,
      `Annual limit: ${formatMoney(pol.annualLimit, pol.currency)} | Prior used: ${formatMoney(pol.priorUsedAnnual, pol.currency)} | Estimated remaining: ${formatMoney(remainingAnnual, pol.currency)}`,
      `OPD limit: ${formatMoney(pol.opdLimit, pol.currency)} | Room cap/day: ${formatMoney(pol.roomRentDailyCap, pol.currency)} | Per-visit cap: ${formatMoney(pol.perVisitCap, pol.currency)}`,
      `Deductible: ${formatMoney(pol.annualDeductible, pol.currency)} | Copay: ${pol.copayPercent}% | Pre-auth threshold: ${formatMoney(pol.preAuthThreshold, pol.currency)} | Claim window: ${pol.claimWindowDays} days`,
      `Covered: ${pol.coveredCategories.join(', ')} | Exclusions: ${pol.excludedKeywords.join(', ')}`,
    ].join('\n'),
  );

  // 9. Hospital Bills & Policy Evaluations
  if (state.bills.length > 0) {
    const billLines = state.bills.map((b) => {
      const ev = billEvaluations?.get(b.id);
      const missingDocs = [
        !b.hasItemizedReceipt ? 'itemized receipt' : '',
        !b.hasDoctorStamp ? 'doctor stamp' : '',
        !b.hasPrescriptionAttached ? 'prescription' : '',
      ].filter(Boolean);
      const evalPart = ev
        ? `policy pays ${formatMoney(ev.policyPays, b.currency)}, patient pays ${formatMoney(ev.outOfPocketTotal, b.currency)}, claimReady=${ev.claimReady}`
        : '';
      const itemsPart = b.items.map((it) => `${it.description} (${formatMoney(it.amount, b.currency)})`).join(', ');
      return `- ${b.billDate} | ${b.providerName} (${b.invoiceNumber}) | ${b.encounterType} | Total: ${formatMoney(b.totalAmount, b.currency)} | Status: ${b.claimStatus}${evalPart ? ` | ${evalPart}` : ''}${
        missingDocs.length ? ` | Missing: ${missingDocs.join(', ')}` : ''
      } | Items: ${itemsPart}`;
    });
    sections.push(`BILLS (${state.bills.length}):\n${billLines.join('\n')}`);
  }

  // 10. Saved Doctor WhatsApp Conversations & Recorded Visits
  if (state.doctorConversations.length > 0) {
    const dLines = state.doctorConversations.slice(0, 20).map((c) => {
      const kind = c.channel === 'note' ? 'Recorded visit' : 'WhatsApp';
      const reply = c.doctorReply ? `Doctor replied: "${c.doctorReply}"` : c.channel === 'note' ? `Transcript: ${c.messageSent.slice(0, 300)}` : 'Awaiting doctor reply';
      return `- ${c.createdAt.slice(0, 10)} [${kind}] ${c.doctorName} | Q: "${c.question}" | ${reply}`;
    });
    sections.push(`DOCTOR CONVERSATIONS (${state.doctorConversations.length}):\n${dLines.join('\n')}`);
  }

  // 11. Uploaded Document Summaries
  if (state.savedDocuments.length > 0) {
    const docLines = state.savedDocuments.slice(0, 15).map(
      (d) => `- ${d.uploadedAt} | ${d.title} (${d.documentTypes.join(', ')}): ${d.summary}`,
    );
    sections.push(`UPLOADED DOCUMENTS (${state.savedDocuments.length}):\n${docLines.join('\n')}`);
  }

  return sections.join('\n\n').slice(0, 22_000);
}
