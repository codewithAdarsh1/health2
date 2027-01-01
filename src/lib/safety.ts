import nepalMedicinesJson from '../data/nepalMedicines.json';
import type {
  Allergy,
  AllergyCheckResult,
  ConfidenceBand,
  Medicine,
  MedicineForm,
  PackCheckInput,
  PackResult,
  ReleaseType,
} from './schemas';

/**
 * Deterministic safety rules — pure code, ZERO network, ZERO AI override.
 * Scope per user decision:
 *  - Fixed 5-step pharmacy pack check (including explicit same-medicine different-company check)
 *  - 18 draft high-risk medicines from supabase/migrations/0001_init.sql
 *  - Allergy cross-check (conflict | no_match_found | could_not_check — NEVER "safe")
 *  - Weekly medicine safeguard (never defaults high-risk weekly meds like methotrexate to daily)
 *  - Versioned Nepal brand->generic draft catalog loaded from src/data/nepalMedicines.json
 *  - Emergency rules & needs_doctor intentionally removed per user direction.
 */

export const PACK_RULE_VERSION = '2.0';

export interface HighRiskEntry {
  genericName: string;
  riskNoteEn: string;
  riskNoteNe: string;
  weeklyOnlyWarning?: boolean;
}

export interface NepalMedicineEntry {
  brand: string;
  company: string;
  genericName: string;
  ingredients: string[];
  strengths: string[];
  releaseTypes: ReleaseType[];
  form: MedicineForm;
  purposeEn: string;
  purposeNe: string;
  isHighRisk: boolean;
  weeklyOnlyWarning: boolean;
}

export interface NepalCatalogStats {
  version: string;
  disclaimer: string;
  totalEntries: number;
  uniqueGenerics: number;
  uniqueCompanies: number;
  highRiskEntries: number;
  weeklyWarningEntries: number;
}

/**
 * DRAFT list mirrored directly from about the app/supabase/migrations/0001_init.sql.
 * A doctor and pharmacist must review before any real clinical use.
 */
export const HIGH_RISK_MEDICINES: readonly HighRiskEntry[] = [
  { genericName: 'carbamazepine', riskNoteEn: 'Seizures return or toxicity', riskNoteNe: 'छारेरोग फर्कन सक्छ वा विषाक्त हुन सक्छ' },
  { genericName: 'phenytoin', riskNoteEn: 'Seizures return or toxicity', riskNoteNe: 'छारेरोग फर्कन सक्छ वा विषाक्त हुन सक्छ' },
  { genericName: 'phenobarbital', riskNoteEn: 'Seizures return or toxicity', riskNoteNe: 'छारेरोग फर्कन सक्छ वा विषाक्त हुन सक्छ' },
  { genericName: 'primidone', riskNoteEn: 'Seizures return or toxicity', riskNoteNe: 'छारेरोग फर्कन सक्छ वा विषाक्त हुन सक्छ' },
  { genericName: 'lithium', riskNoteEn: 'Toxicity or illness returns', riskNoteNe: 'विषाक्तता वा रोग फर्कन सक्छ' },
  { genericName: 'ciclosporin', riskNoteEn: 'Organ rejection or toxicity', riskNoteNe: 'अंग अस्वीकार वा विषाक्तता हुन सक्छ' },
  { genericName: 'tacrolimus', riskNoteEn: 'Organ rejection or toxicity', riskNoteNe: 'अंग अस्वीकार वा विषाक्तता हुन सक्छ' },
  { genericName: 'insulin', riskNoteEn: 'Wrong type or strength', riskNoteNe: 'गलत प्रकार वा मात्रा खतरनाक हुन्छ' },
  { genericName: 'warfarin', riskNoteEn: 'Bleeding or clots', riskNoteNe: 'रक्तस्राव वा रगत जम्ने जोखिम' },
  { genericName: 'digoxin', riskNoteEn: 'Heart rhythm problems', riskNoteNe: 'मुटुको चालमा समस्या' },
  { genericName: 'theophylline', riskNoteEn: 'Toxicity or breathing worsens', riskNoteNe: 'विषाक्तता वा सास फेर्न गाह्रो' },
  { genericName: 'aminophylline', riskNoteEn: 'Toxicity or breathing worsens', riskNoteNe: 'विषाक्तता वा सास फेर्न गाह्रो' },
  { genericName: 'diltiazem', riskNoteEn: 'Release speed differs', riskNoteNe: 'शरीरमा औषधि घुलिने गति फरक हुन्छ' },
  { genericName: 'nifedipine', riskNoteEn: 'Release speed differs', riskNoteNe: 'शरीरमा औषधि घुलिने गति फरक हुन्छ' },
  { genericName: 'morphine', riskNoteEn: 'Overdose; release types differ', riskNoteNe: 'ओभरडोजको जोखिम; प्रकार फरक हुन्छ' },
  {
    genericName: 'methotrexate',
    riskNoteEn: 'Weekly dose taken daily can be fatal',
    riskNoteNe: 'हप्ताको औषधि दिनहुँ खाँदा ज्यान जान सक्छ',
    weeklyOnlyWarning: true,
  },
  { genericName: 'clozapine', riskNoteEn: 'Same brand & blood monitoring needed', riskNoteNe: 'उही ब्रान्ड र रगत जाँच आवश्यक' },
  { genericName: 'levothyroxine', riskNoteEn: 'Dose effect may shift with brand', riskNoteNe: 'कम्पनी फेरिँदा असर बदलिन सक्छ' },
];

export const NEPAL_CATALOG_VERSION: string = nepalMedicinesJson.version;
export const NEPAL_CATALOG_DISCLAIMER: string = nepalMedicinesJson.disclaimer;
export const NEPAL_MEDICINE_CATALOG: readonly NepalMedicineEntry[] = nepalMedicinesJson.entries as readonly NepalMedicineEntry[];

/**
 * Starter brand-to-generic hint map built directly from src/data/nepalMedicines.json.
 * Clearly flagged unreviewed draft. Unmapped brands MUST return null / could_not_check — never guess.
 */
export const STARTER_BRAND_MAP: Readonly<Record<string, { genericName: string; ingredients: string[] }>> = Object.freeze(
  NEPAL_MEDICINE_CATALOG.reduce<Record<string, { genericName: string; ingredients: string[] }>>((acc, entry) => {
    const key = entry.brand.trim().toLowerCase().replace(/\s+/g, ' ');
    if (key) {
      acc[key] = {
        genericName: entry.genericName,
        ingredients: [...entry.ingredients],
      };
    }
    return acc;
  }, {}),
);

const KNOWN_ALLERGY_CLASSES: Readonly<Record<string, readonly string[]>> = {
  penicillin: ['amoxicillin', 'ampicillin', 'cloxacillin', 'penicillin', 'piperacillin', 'augmentin'],
  sulfa: ['sulfamethoxazole', 'cotrimoxazole', 'sulfasalazine', 'sulfa'],
  nsaid: ['ibuprofen', 'diclofenac', 'naproxen', 'aspirin', 'mefenamic acid', 'ketorolac', 'aceclofenac'],
  aspirin: ['aspirin', 'acetylsalicylic acid', 'ecosprin'],
};

export function normalizeText(value: string | null | undefined): string {
  if (!value) return '';
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeStrength(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/milligrams?/g, 'mg')
    .replace(/micrograms?|mcg|µg/g, 'mcg')
    .replace(/grams?/g, 'g')
    .replace(/millilitres?|milliliters?/g, 'ml');
}

export function getHighRiskEntry(genericName: string | null | undefined): HighRiskEntry | null {
  const norm = normalizeText(genericName);
  if (!norm) return null;
  return (
    HIGH_RISK_MEDICINES.find(
      (entry) => norm === entry.genericName || norm.includes(entry.genericName),
    ) ?? null
  );
}

export function lookupBrand(brandOrName: string | null | undefined): { genericName: string; ingredients: string[] } | null {
  const norm = normalizeText(brandOrName).replace(/\s*\d+\s*(mg|mcg|g|ml).*$/i, '').trim();
  if (!norm) return null;
  const direct = STARTER_BRAND_MAP[norm];
  if (direct) return direct;
  const firstWord = norm.split(' ')[0] ?? '';
  return STARTER_BRAND_MAP[firstWord] ?? null;
}

/**
 * Searches the draft Nepal medicine catalog across brand, generic name, company,
 * ingredients, and bilingual purpose fields. Returns [] for empty queries.
 */
export function searchNepalCatalog(query: string, limit = 12): NepalMedicineEntry[] {
  const q = normalizeText(query);
  if (!q || limit <= 0) return [];

  const scored: Array<{ entry: NepalMedicineEntry; score: number }> = [];
  for (const entry of NEPAL_MEDICINE_CATALOG) {
    const brand = normalizeText(entry.brand);
    const generic = normalizeText(entry.genericName);
    const company = normalizeText(entry.company);
    const purposeEn = normalizeText(entry.purposeEn);
    const purposeNe = normalizeText(entry.purposeNe);
    const ingHit = entry.ingredients.some((i) => normalizeText(i).includes(q));

    let score = 0;
    if (brand === q) score = 100;
    else if (brand.startsWith(q)) score = 80;
    else if (generic === q) score = 75;
    else if (generic.startsWith(q)) score = 65;
    else if (brand.includes(q)) score = 50;
    else if (generic.includes(q)) score = 45;
    else if (ingHit) score = 35;
    else if (company.includes(q)) score = 25;
    else if (purposeEn.includes(q) || purposeNe.includes(q)) score = 15;

    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || a.entry.brand.localeCompare(b.entry.brand))
    .slice(0, limit)
    .map((item) => item.entry);
}

/**
 * Computes live summary statistics directly from the loaded Nepal medicine catalog.
 */
export function getCatalogStats(): NepalCatalogStats {
  const generics = new Set<string>();
  const companies = new Set<string>();
  let highRiskEntries = 0;
  let weeklyWarningEntries = 0;

  for (const entry of NEPAL_MEDICINE_CATALOG) {
    generics.add(normalizeText(entry.genericName));
    companies.add(normalizeText(entry.company));
    if (entry.isHighRisk) highRiskEntries += 1;
    if (entry.weeklyOnlyWarning) weeklyWarningEntries += 1;
  }

  return {
    version: NEPAL_CATALOG_VERSION,
    disclaimer: NEPAL_CATALOG_DISCLAIMER,
    totalEntries: NEPAL_MEDICINE_CATALOG.length,
    uniqueGenerics: generics.size,
    uniqueCompanies: companies.size,
    highRiskEntries,
    weeklyWarningEntries,
  };
}

export function getConfidenceBand(confidence: number | null): ConfidenceBand {
  if (confidence === null || Number.isNaN(confidence)) return 'missing';
  if (confidence >= 85) return 'high';
  if (confidence >= 60) return 'medium';
  return 'low';
}

export interface AllergyEvaluation {
  result: AllergyCheckResult;
  matchedAllergies: string[];
}

/**
 * Fixed allergy cross-check rule:
 * - Unknown / empty medicine -> could_not_check
 * - Any ingredient or drug-class match -> conflict
 * - Otherwise -> no_match_found (NEVER labeled "safe")
 */
export function evaluateAllergies(
  genericName: string | null | undefined,
  ingredients: readonly string[],
  allergies: readonly Allergy[],
  brand?: string | null,
): AllergyEvaluation {
  const normGeneric = normalizeText(genericName);
  const mapped = !normGeneric && brand ? lookupBrand(brand) : null;
  const effectiveGeneric = normGeneric || normalizeText(mapped?.genericName);

  if (!effectiveGeneric && ingredients.length === 0) {
    return { result: 'could_not_check', matchedAllergies: [] };
  }

  if (allergies.length === 0) {
    return { result: 'no_match_found', matchedAllergies: [] };
  }

  const haystack = new Set<string>();
  if (effectiveGeneric) {
    haystack.add(effectiveGeneric);
    for (const part of effectiveGeneric.split(/[+,/&]/)) {
      const p = part.trim();
      if (p) haystack.add(p);
    }
  }
  for (const ing of ingredients) {
    const n = normalizeText(ing);
    if (n) haystack.add(n);
  }
  if (mapped) {
    for (const ing of mapped.ingredients) haystack.add(normalizeText(ing));
  }

  const matched = new Set<string>();
  for (const allergy of allergies) {
    const sub = normalizeText(allergy.substance);
    if (!sub) continue;

    // Direct match on generic or ingredients
    for (const item of haystack) {
      if (item === sub || item.includes(sub) || sub.includes(item)) {
        matched.add(allergy.substance);
      }
    }

    // Known drug class match (e.g., penicillin -> amoxicillin)
    const classMembers = KNOWN_ALLERGY_CLASSES[sub];
    if (classMembers) {
      for (const item of haystack) {
        if (classMembers.some((member) => item.includes(member))) {
          matched.add(allergy.substance);
        }
      }
    }
  }

  if (matched.size > 0) {
    return { result: 'conflict', matchedAllergies: Array.from(matched) };
  }

  return { result: 'no_match_found', matchedAllergies: [] };
}

export interface PackCheckEvaluation {
  result: PackResult;
  ruleVersion: string;
  reasons: string[];
  sameMedicineDifferentCompany: boolean;
  isHighRisk: boolean;
  highRiskEntry: HighRiskEntry | null;
  allergy: AllergyEvaluation;
  resolvedGeneric: string | null;
  brandMappedFromStarterList: boolean;
}

function normalizeReleaseType(r: ReleaseType | null | undefined): ReleaseType {
  return r ?? 'unknown';
}

/**
 * 5-Step Pharmacy Pack Check — strictly applied in exact spec order:
 * 1. not_checked       — not confirmed, unreadable, or required field missing (generic/brand, strength, releaseType)
 * 2. different_medicine — different generic medicine, or duplicate brand of same generic already active
 * 3. do_not_take       — different strength OR different release type
 * 4. check_company     — same generic, strength, release type, but DIFFERENT company or brand
 * 5. match             — matches the medicine card
 */
export function evaluatePackCheck(
  expected: Pick<Medicine, 'id' | 'genericName' | 'strength' | 'releaseType' | 'form' | 'brand' | 'company' | 'ingredients'>,
  pack: PackCheckInput,
  allergies: readonly Allergy[] = [],
  otherActiveMedicines: readonly Pick<Medicine, 'id' | 'genericName' | 'brand' | 'company'>[] = [],
): PackCheckEvaluation {
  const highRiskEntry = getHighRiskEntry(expected.genericName);
  const isHighRisk = highRiskEntry !== null;

  let packGeneric = normalizeText(pack.genericName);
  let brandMappedFromStarterList = false;

  if (!packGeneric && pack.brand) {
    const mapped = lookupBrand(pack.brand);
    if (mapped) {
      packGeneric = normalizeText(mapped.genericName);
      brandMappedFromStarterList = true;
    }
  }

  const allergy = evaluateAllergies(
    packGeneric || expected.genericName,
    packGeneric ? [packGeneric] : expected.ingredients,
    allergies,
    pack.brand,
  );

  const reasons: string[] = [];

  // Step 1: Not confirmed, unreadable, or missing key fields -> not_checked
  if (
    !pack.confirmed ||
    !pack.readable ||
    !packGeneric ||
    !normalizeStrength(pack.strength)
  ) {
    if (!pack.confirmed) reasons.push('not_confirmed');
    if (!pack.readable) reasons.push('unreadable');
    if (!packGeneric) reasons.push('missing_generic');
    if (!normalizeStrength(pack.strength)) reasons.push('missing_strength');
    return {
      result: 'not_checked',
      ruleVersion: PACK_RULE_VERSION,
      reasons,
      sameMedicineDifferentCompany: false,
      isHighRisk,
      highRiskEntry,
      allergy,
      resolvedGeneric: packGeneric || null,
      brandMappedFromStarterList,
    };
  }

  const expectedGeneric = normalizeText(expected.genericName);
  const expectedStrength = normalizeStrength(expected.strength);
  const packStrength = normalizeStrength(pack.strength);
  const expectedRelease = normalizeReleaseType(expected.releaseType);
  const packRelease = normalizeReleaseType(pack.releaseType);

  // Step 2: Different generic medicine -> different_medicine
  if (packGeneric !== expectedGeneric) {
    reasons.push('generic_mismatch');
    return {
      result: 'different_medicine',
      ruleVersion: PACK_RULE_VERSION,
      reasons,
      sameMedicineDifferentCompany: false,
      isHighRisk,
      highRiskEntry,
      allergy,
      resolvedGeneric: packGeneric,
      brandMappedFromStarterList,
    };
  }

  // Also check if another active medicine in the user's list already uses this same generic under a different brand/company
  const duplicateActiveOther = otherActiveMedicines.find(
    (other) =>
      other.id !== expected.id &&
      normalizeText(other.genericName) === packGeneric &&
      ((pack.brand && other.brand && normalizeText(other.brand) !== normalizeText(pack.brand)) ||
        (pack.company && other.company && normalizeText(other.company) !== normalizeText(pack.company))),
  );
  if (duplicateActiveOther) {
    reasons.push('duplicate_generic_different_brand');
    return {
      result: 'different_medicine',
      ruleVersion: PACK_RULE_VERSION,
      reasons,
      sameMedicineDifferentCompany: true,
      isHighRisk,
      highRiskEntry,
      allergy,
      resolvedGeneric: packGeneric,
      brandMappedFromStarterList,
    };
  }

  // Step 3: Different strength OR different release type -> do_not_take
  if (packStrength !== expectedStrength) {
    reasons.push('strength_mismatch');
    return {
      result: 'do_not_take',
      ruleVersion: PACK_RULE_VERSION,
      reasons,
      sameMedicineDifferentCompany: false,
      isHighRisk,
      highRiskEntry,
      allergy,
      resolvedGeneric: packGeneric,
      brandMappedFromStarterList,
    };
  }

  if (expectedRelease !== 'unknown' && packRelease !== 'unknown' && packRelease !== expectedRelease) {
    reasons.push('release_type_mismatch');
    return {
      result: 'do_not_take',
      ruleVersion: PACK_RULE_VERSION,
      reasons,
      sameMedicineDifferentCompany: false,
      isHighRisk,
      highRiskEntry,
      allergy,
      resolvedGeneric: packGeneric,
      brandMappedFromStarterList,
    };
  }

  // If release type is unknown on a pack for a medicine with non-immediate release, refuse to mark match
  if (expectedRelease !== 'immediate' && expectedRelease !== 'unknown' && packRelease === 'unknown') {
    reasons.push('missing_release_type');
    return {
      result: 'not_checked',
      ruleVersion: PACK_RULE_VERSION,
      reasons,
      sameMedicineDifferentCompany: false,
      isHighRisk,
      highRiskEntry,
      allergy,
      resolvedGeneric: packGeneric,
      brandMappedFromStarterList,
    };
  }

  // Step 4: Same medicine, same strength & release, DIFFERENT company or brand -> check_company
  // Per user requirement: explicitly flag every company change (not just high-risk!).
  const expectedCompany = normalizeText(expected.company);
  const packCompany = normalizeText(pack.company);
  const expectedBrand = normalizeText(expected.brand);
  const packBrand = normalizeText(pack.brand);

  const companyChanged = Boolean(expectedCompany && packCompany && expectedCompany !== packCompany);
  const brandChanged = Boolean(expectedBrand && packBrand && expectedBrand !== packBrand);
  const companyMissingWhenExpectedKnown = Boolean(expectedCompany && !packCompany);

  if (companyChanged || brandChanged || companyMissingWhenExpectedKnown) {
    if (companyChanged) reasons.push('company_changed');
    if (brandChanged) reasons.push('brand_changed');
    if (companyMissingWhenExpectedKnown) reasons.push('company_missing');
    return {
      result: 'check_company',
      ruleVersion: PACK_RULE_VERSION,
      reasons,
      sameMedicineDifferentCompany: companyChanged || brandChanged,
      isHighRisk,
      highRiskEntry,
      allergy,
      resolvedGeneric: packGeneric,
      brandMappedFromStarterList,
    };
  }

  // Step 5: Match!
  reasons.push('exact_match');
  return {
    result: 'match',
    ruleVersion: PACK_RULE_VERSION,
    reasons,
    sameMedicineDifferentCompany: false,
    isHighRisk,
    highRiskEntry,
    allergy,
    resolvedGeneric: packGeneric,
    brandMappedFromStarterList,
  };
}

/**
 * Weekly safeguard: flags high-risk weekly-only medicines (e.g., methotrexate) if configured as daily.
 */
export function hasWeeklySafeguardWarning(medicine: Pick<Medicine, 'genericName' | 'schedule'>): boolean {
  const entry = getHighRiskEntry(medicine.genericName);
  return Boolean(entry?.weeklyOnlyWarning && medicine.schedule.days === 'daily');
}

export interface DuplicateIngredientWarning {
  ingredient: string;
  medicineIds: string[];
  medicineNames: string[];
}

const INGREDIENT_ALIASES: Readonly<Record<string, string>> = {
  clavulanate: 'clavulanic acid',
  'acetylsalicylic acid': 'aspirin',
};

function canonicalIngredient(raw: string): string {
  const norm = normalizeText(raw);
  if (!norm) return '';
  return INGREDIENT_ALIASES[norm] ?? norm;
}

/**
 * Pure deterministic overlap detector across active medicines.
 * Resolves ingredients from `med.ingredients`, split `med.genericName`, and `lookupBrand(med.brand)`.
 * Ignores stopped medicines and never self-flags a single combination medicine.
 * NEVER calculates or sums doses — only flags shared ingredients to ask a doctor or pharmacist.
 */
export function detectDuplicateIngredients(
  activeMedicines: readonly (Pick<Medicine, 'id' | 'genericName' | 'brand' | 'ingredients'> & {
    status?: Medicine['status'];
  })[],
): DuplicateIngredientWarning[] {
  const byIngredient = new Map<string, Array<{ id: string; name: string }>>();

  for (const med of activeMedicines) {
    if (med.status === 'stopped') continue;

    const resolved = new Set<string>();
    for (const ing of med.ingredients) {
      const c = canonicalIngredient(ing);
      if (c) resolved.add(c);
    }

    const normGeneric = normalizeText(med.genericName);
    if (normGeneric) {
      for (const part of normGeneric.split(/[+,/&]/)) {
        const c = canonicalIngredient(part);
        if (c) resolved.add(c);
      }
    }

    if (med.brand) {
      const mapped = lookupBrand(med.brand);
      if (mapped) {
        for (const ing of mapped.ingredients) {
          const c = canonicalIngredient(ing);
          if (c) resolved.add(c);
        }
      }
    }

    const displayName = med.brand?.trim() || med.genericName.trim() || med.id;
    for (const ing of resolved) {
      const list = byIngredient.get(ing) ?? [];
      list.push({ id: med.id, name: displayName });
      byIngredient.set(ing, list);
    }
  }

  const warnings: DuplicateIngredientWarning[] = [];
  for (const [ingredient, meds] of byIngredient.entries()) {
    const uniqueIds = new Set<string>();
    const medicineIds: string[] = [];
    const medicineNames: string[] = [];
    for (const m of meds) {
      if (uniqueIds.has(m.id)) continue;
      uniqueIds.add(m.id);
      medicineIds.push(m.id);
      medicineNames.push(m.name);
    }
    if (medicineIds.length >= 2) {
      warnings.push({ ingredient, medicineIds, medicineNames });
    }
  }

  return warnings.sort(
    (a, b) => b.medicineIds.length - a.medicineIds.length || a.ingredient.localeCompare(b.ingredient),
  );
}

export interface FuzzyMedicineSuggestion {
  entry: NepalMedicineEntry;
  matchedOn: 'brand' | 'generic';
  similarityPct: number;
}

const MIN_FUZZY_SIMILARITY_PCT = 65;

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const curr = new Array<number>(b.length + 1);
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j += 1) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    prev = curr;
  }
  return prev[b.length] ?? Math.max(a.length, b.length);
}

function similarityPercent(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  const dist = levenshteinDistance(a, b);
  return Math.round(((maxLen - dist) / maxLen) * 100);
}

/**
 * Pure Levenshtein fuzzy suggestion helper against NEPAL_MEDICINE_CATALOG (brand + genericName).
 * Only returns matches >= 65% similarity, sorted descending.
 * STRICT SAFETY INVARIANT: Suggestions ONLY — callers MUST NEVER silently auto-apply them!
 */
export function fuzzySuggestMedicines(
  rawToken: string,
  limit = 3,
): FuzzyMedicineSuggestion[] {
  if (limit <= 0) return [];
  const cleaned = normalizeText(rawToken)
    .replace(/\s*\d+(?:\.\d+)?\s*(mg|mcg|µg|g|ml|iu)\b.*$/i, '')
    .replace(/[^a-z0-9\s+-]/g, '')
    .trim();

  if (cleaned.length < 3) return [];

  const matches: FuzzyMedicineSuggestion[] = [];
  for (const entry of NEPAL_MEDICINE_CATALOG) {
    const brandNorm = normalizeText(entry.brand).replace(/[^a-z0-9\s+-]/g, '').trim();
    const genericNorm = normalizeText(entry.genericName).replace(/[^a-z0-9\s+-]/g, '').trim();

    const brandPct = brandNorm.length >= 3 ? similarityPercent(cleaned, brandNorm) : 0;
    const genericPct = genericNorm.length >= 3 ? similarityPercent(cleaned, genericNorm) : 0;

    const matchedOn: 'brand' | 'generic' = brandPct >= genericPct ? 'brand' : 'generic';
    const similarityPct = Math.max(brandPct, genericPct);

    if (similarityPct >= MIN_FUZZY_SIMILARITY_PCT) {
      matches.push({ entry, matchedOn, similarityPct });
    }
  }

  return matches
    .sort((a, b) => {
      if (b.similarityPct !== a.similarityPct) return b.similarityPct - a.similarityPct;
      if (a.matchedOn !== b.matchedOn) return a.matchedOn === 'brand' ? -1 : 1;
      return a.entry.brand.localeCompare(b.entry.brand);
    })
    .slice(0, limit);
}
