import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAllergies, getHighRiskEntry, detectDuplicateIngredients, hasWeeklySafeguardWarning } from './safety';
import type { Medicine } from './schemas';

test('flags penicillin allergy cross-conflict for amoxicillin', () => {
  const res = evaluateAllergies(
    'amoxicillin',
    ['amoxicillin'],
    [{ id: 'a1', substance: 'Penicillin', note: 'Rash', createdAt: '2027-01-01T00:00:00Z' }],
    'Amoxyclav',
  );
  assert.equal(res.result, 'conflict');
  assert.ok(res.matchedAllergies.length >= 1);
});

test('returns no_match_found safely when no conflict exists', () => {
  const res = evaluateAllergies(
    'paracetamol',
    ['paracetamol'],
    [{ id: 'a1', substance: 'Penicillin', note: 'Rash', createdAt: '2027-01-01T00:00:00Z' }],
    'Cetamol',
  );
  assert.equal(res.result, 'no_match_found');
});

test('identifies high-risk weekly methotrexate and flags daily schedule', () => {
  const entry = getHighRiskEntry('methotrexate');
  assert.ok(entry);
  assert.equal(entry!.weeklyOnlyWarning, true);
  assert.equal(
    hasWeeklySafeguardWarning({ genericName: 'methotrexate', schedule: { times: ['09:00'], days: 'daily' } }),
    true,
  );
  assert.equal(
    hasWeeklySafeguardWarning({ genericName: 'methotrexate', schedule: { times: ['09:00'], days: ['sun'] } }),
    false,
  );
});

test('detects duplicate active ingredients across active medicines', () => {
  const now = new Date().toISOString();
  const base: Omit<Medicine, 'id' | 'brand'> = {
    visitId: null,
    genericName: 'paracetamol',
    strength: '500 mg',
    releaseType: 'immediate',
    form: 'tablet',
    company: 'Test',
    purpose: 'Pain',
    dose: '1 tab',
    schedule: { times: ['08:00'], days: 'daily' },
    durationDays: 5,
    sideEffects: [],
    ingredients: ['paracetamol'],
    source: 'manual_entry',
    needsDoctorCheck: false,
    status: 'active',
    stockCount: 5,
    createdAt: now,
    updatedAt: now,
  };
  const dups = detectDuplicateIngredients([
    { ...base, id: 'm1', brand: 'Cetamol' },
    { ...base, id: 'm2', brand: 'Niko' },
  ]);
  assert.equal(dups.length, 1);
  assert.equal(dups[0]!.ingredient, 'paracetamol');
});
