import type { Language } from './schemas';

export const COPY = {
  brand: { en: 'SwasthyaSathi', ne: 'स्वास्थ्यसाथी' },
  navToday: { en: 'Today', ne: 'आज' },
  navMedicines: { en: 'Medicines', ne: 'औषधि' },
  navReports: { en: 'Reports', ne: 'रिपोर्ट' },
  navBilling: { en: 'Billing', ne: 'बिलिङ' },
  navAsk: { en: 'Ask AI', ne: 'AI सोध्नुस्' },
  navProfile: { en: 'Profile', ne: 'प्रोफाइल' },
  uploadCta: { en: 'Upload', ne: 'अपलोड' },
  cameraCta: { en: 'Live Camera', ne: 'लाइभ क्यामेरा' },
  readAloud: { en: 'Read aloud', ne: 'सुनाउनुस्' },
  stopAudio: { en: 'Stop', ne: 'रोक्नुस्' },
  loadingAudio: { en: 'Loading…', ne: 'लोड हुँदै…' },
  save: { en: 'Save', ne: 'सुरक्षित' },
  cancel: { en: 'Cancel', ne: 'रद्द' },
  close: { en: 'Close', ne: 'बन्द' },
  taken: { en: 'Taken', ne: 'खाइयो' },
  markTaken: { en: 'Mark taken', ne: 'खाइयो भन्नुस्' },
  skip: { en: 'Skip', ne: 'छोड्नुस्' },
  covered: { en: 'Covered', ne: 'समेटिएको' },
  partial: { en: 'Partial', ne: 'आंशिक' },
  excluded: { en: 'Excluded', ne: 'नसमेटिने' },
  preauth: { en: 'Pre-auth needed', ne: 'पूर्व-स्वीकृति चाहिने' },
  disclaimer: {
    en: 'Organized for reference only — never diagnoses or changes prescribed doses.',
    ne: 'जानकारीका लागि मात्र — निदान वा डोज परिवर्तन गर्दैन।',
  },
} as const;

export function t(key: keyof typeof COPY, lang: Language): string {
  return COPY[key][lang];
}
