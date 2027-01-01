import type { Language } from './schemas';

/**
 * Clean and normalize a phone number for wa.me links.
 * - Strips spaces, dashes, brackets, and leading `+` or `00`.
 * - For 10-digit Nepal mobile numbers starting with 97/98/96, auto-prefixes country code 977.
 * - Returns '' when input does not look like a valid phone number.
 */
export function normalizeWhatsappNumber(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  let digits = trimmed.replace(/[^\d]/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  if (/^9[678]\d{8}$/.test(digits)) {
    digits = `977${digits}`;
  }
  if (digits.length < 8 || digits.length > 15) {
    return '';
  }
  return digits;
}

/**
 * Build a WhatsApp click-to-chat URL (`https://wa.me/<digits>?text=...`).
 * Returns null if the destination phone number is missing or invalid.
 */
export function buildDoctorWhatsappUrl(phone: string, message: string): string | null {
  const normalized = normalizeWhatsappNumber(phone);
  if (!normalized) return null;
  const cleanMsg = String(message || '').trim().slice(0, 2000);
  if (!cleanMsg) return null;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(cleanMsg)}`;
}

export interface EscalationMessageParams {
  language: Language;
  patientName: string;
  patientId?: string;
  bloodGroup?: string;
  allergies: string[];
  medicines: string[];
  question: string;
  aiReason?: string;
  draftFromAi?: string;
  qrCardUrl?: string;
}

/**
 * Build a structured, safe bilingual message for a patient to send their doctor on WhatsApp
 * when the AI cannot safely answer from their records (no guessing).
 */
export function buildEscalationMessage(params: EscalationMessageParams): string {
  const {
    language,
    patientName,
    patientId,
    bloodGroup,
    allergies,
    medicines,
    question,
    aiReason,
    draftFromAi,
    qrCardUrl,
  } = params;

  const lines: string[] = [];

  if (language === 'ne') {
    lines.push(`नमस्ते डाक्टर, SwasthyaSathi मार्फत ${patientName || 'बिरामी'} को प्रश्न:`);
    lines.push('');
    lines.push(`प्रश्न: ${question.trim()}`);
    if (draftFromAi?.trim()) {
      lines.push('');
      lines.push(`विवरण: ${draftFromAi.trim()}`);
    }
    if (patientId || bloodGroup) {
      lines.push(`बिरामी विवरण: ${[patientId && `ID ${patientId}`, bloodGroup && `Blood ${bloodGroup}`].filter(Boolean).join(' · ')}`);
    }
    lines.push(`एलर्जी: ${allergies.length > 0 ? allergies.join(', ') : 'कुनै छैन'}`);
    if (medicines.length > 0) {
      lines.push(`चलिरहेको औषधि: ${medicines.slice(0, 6).join(', ')}`);
    }
    if (qrCardUrl) {
      lines.push('');
      lines.push(`हेल्थ कार्ड (२४ घण्टा मान्य): ${qrCardUrl}`);
    }
    if (aiReason) {
      lines.push('');
      lines.push(`नोट: AI ले अनुमान नगरी डाक्टरसँग पुष्टि गर्न अनुरोध गरेको छ (${aiReason})।`);
    }
  } else {
    lines.push(`Hello Doctor, question from ${patientName || 'Patient'} via SwasthyaSathi:`);
    lines.push('');
    lines.push(`Question: ${question.trim()}`);
    if (draftFromAi?.trim()) {
      lines.push('');
      lines.push(`Context: ${draftFromAi.trim()}`);
    }
    if (patientId || bloodGroup) {
      lines.push(`Patient: ${[patientId && `ID ${patientId}`, bloodGroup && `Blood ${bloodGroup}`].filter(Boolean).join(' · ')}`);
    }
    lines.push(`Allergies: ${allergies.length > 0 ? allergies.join(', ') : 'None listed'}`);
    if (medicines.length > 0) {
      lines.push(`Current medicines: ${medicines.slice(0, 6).join(', ')}`);
    }
    if (qrCardUrl) {
      lines.push('');
      lines.push(`Live QR Health Card (24h link): ${qrCardUrl}`);
    }
    if (aiReason) {
      lines.push('');
      lines.push(`Note: SwasthyaSathi did not guess (${aiReason}) and escalated for doctor review.`);
    }
  }

  return lines.join('\n').trim();
}
