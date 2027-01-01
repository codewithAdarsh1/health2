export interface SharedHealthCard {
  fullName: string;
  patientId: string;
  ageYears: number | null;
  bloodGroup: string;
  hospitalName: string;
  phone: string;
  allergies: string[];
  medicines: Array<{
    name: string;
    genericName: string;
    dose: string;
    times: string[];
    days: string;
  }>;
  insurance: {
    providerName: string;
    policyNumber: string;
    remainingAnnual: number;
    currency: string;
  };
  updatedAt: string;
}

export function buildCardShareUrl(origin: string, token: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return `${cleanOrigin}/?card=${encodeURIComponent(token)}`;
}

export function buildPhoneUploadUrl(origin: string, sessionId: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return `${cleanOrigin}/?upload=${encodeURIComponent(sessionId)}`;
}

export function parseSwasthyaQrPayload(raw: string):
  | { type: 'card'; token: string; url: string }
  | { type: 'upload'; sessionId: string; url: string }
  | { type: 'url'; url: string }
  | { type: 'text'; text: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { type: 'text', text: '' };

  try {
    const parsed = new URL(trimmed);
    const cardToken = parsed.searchParams.get('card');
    if (cardToken && /^[A-Za-z0-9_-]{6,64}$/.test(cardToken)) {
      return { type: 'card', token: cardToken, url: trimmed };
    }
    const uploadSession = parsed.searchParams.get('upload');
    if (uploadSession && /^[A-Za-z0-9_-]{6,64}$/.test(uploadSession)) {
      return { type: 'upload', sessionId: uploadSession, url: trimmed };
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return { type: 'url', url: trimmed };
    }
  } catch {
    // Not a full URL; check query-style or bare token
  }

  return { type: 'text', text: trimmed };
}

export function buildCardSpeechText(card: SharedHealthCard, language: 'en' | 'ne'): string {
  const allergyText = card.allergies.length > 0 ? card.allergies.join(', ') : language === 'ne' ? 'कुनै छैन' : 'none recorded';
  const medsText =
    card.medicines.length > 0
      ? card.medicines.map((m) => `${m.name} (${m.dose})`).join(', ')
      : language === 'ne'
        ? 'हाल कुनै औषधि छैन'
        : 'no active medicines listed';

  if (language === 'ne') {
    return `${card.fullName}, बिरामी नम्बर ${card.patientId || 'अज्ञात'}। रक्त समूह ${card.bloodGroup || 'अज्ञात'}। एलर्जी: ${allergyText}। हालका औषधिहरू: ${medsText}। बीमा: ${card.insurance.providerName}, नीति नम्बर ${card.insurance.policyNumber}।`;
  }
  return `Patient ${card.fullName}, ID ${card.patientId || 'unlisted'}. Blood group ${card.bloodGroup || 'unlisted'}. Known allergies: ${allergyText}. Active medicines: ${medsText}. Insurance: ${card.insurance.providerName}, policy ${card.insurance.policyNumber}.`;
}
