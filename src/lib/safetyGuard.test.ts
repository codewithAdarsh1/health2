import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDoctorQuestionSuggestions,
  detectEmergencyRedFlags,
  evaluateEcosystemSafety,
} from './safetyGuard';
import { createInitialAppState } from './seedData';
import { evaluateBillAgainstPolicy } from './insurance';
import type { BillPolicyEvaluation } from './types';

test('detects English and Nepali emergency red flags accurately', () => {
  const chest = detectEmergencyRedFlags('I have crushing chest pain right now');
  assert.equal(chest.isEmergency, true);
  assert.equal(chest.category, 'cardiac');
  assert.ok(chest.hotlines.length > 0);

  const breathing = detectEmergencyRedFlags('मेरो बुबालाई सास फेर्न गाह्रो भयो');
  assert.equal(breathing.isEmergency, true);
  assert.equal(breathing.category, 'breathing');

  const anaphylaxis = detectEmergencyRedFlags('my lips and throat swelling after taking a pill');
  assert.equal(anaphylaxis.isEmergency, true);
  assert.equal(anaphylaxis.category, 'anaphylaxis');

  const safe = detectEmergencyRedFlags('When should I take Thyronorm — before or after breakfast?');
  assert.equal(safe.isEmergency, false);
  assert.equal(safe.category, null);
});

test('flags allergy conflict, weekly-taken-daily fatal risk, and duplicate ingredient', () => {
  const now = '2027-01-01T00:00:00.000Z';
  const state = createInitialAppState();
  state.allergies = [{ id: 'a1', substance: 'Penicillin', note: 'Rash', createdAt: now }];
  state.medicines.push(
    {
      id: 'm-amox',
      visitId: null,
      brand: 'Mox 500',
      company: 'Test',
      genericName: 'amoxicillin',
      ingredients: ['amoxicillin'],
      strength: '500 mg',
      form: 'capsule',
      releaseType: 'immediate',
      dose: '1 cap',
      schedule: { times: ['08:00'], days: 'daily' },
      durationDays: 5,
      status: 'active',
      purpose: '',
      sideEffects: [],
      source: 'manual_entry',
      needsDoctorCheck: false,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'm-mtx',
      visitId: null,
      brand: 'Folitrax',
      company: 'Test',
      genericName: 'methotrexate',
      ingredients: ['methotrexate'],
      strength: '7.5 mg',
      form: 'tablet',
      releaseType: 'immediate',
      dose: '1 tab',
      schedule: { times: ['08:00'], days: 'daily' },
      durationDays: null,
      status: 'active',
      purpose: '',
      sideEffects: [],
      source: 'manual_entry',
      needsDoctorCheck: false,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'm-dup-para',
      visitId: null,
      brand: 'Sinex',
      company: 'Test',
      genericName: 'paracetamol + chlorpheniramine',
      ingredients: ['paracetamol', 'chlorpheniramine'],
      strength: '500 mg',
      form: 'tablet',
      releaseType: 'immediate',
      dose: '1 tab',
      schedule: { times: ['14:00'], days: 'daily' },
      durationDays: 3,
      status: 'active',
      purpose: '',
      sideEffects: [],
      source: 'manual_entry',
      needsDoctorCheck: false,
      createdAt: now,
      updatedAt: now,
    },
  );

  const evals = new Map<string, BillPolicyEvaluation>();
  for (const b of state.bills) {
    evals.set(b.id, evaluateBillAgainstPolicy(b, state.policy));
  }

  const report = evaluateEcosystemSafety(state, evals);
  assert.equal(report.status, 'critical');
  assert.ok(report.issues.some((i) => i.id === 'allergy-m-amox'));
  assert.ok(report.issues.some((i) => i.id === 'weekly-m-mtx'));
  assert.ok(report.issues.some((i) => i.id === 'dup-paracetamol'));
});

test('buildDoctorQuestionSuggestions extracts unresolved chats, flagged meds, abnormal labs, and allergies', () => {
  const now = '2027-01-01T00:00:00.000Z';
  const state = createInitialAppState();
  state.allergies = [{ id: 'a1', substance: 'Penicillin', note: 'Rash', createdAt: now }];
  state.chatMessages.push({
    id: 'c1',
    role: 'assistant',
    text: 'Ask your doctor about the strength change.',
    timestamp: now,
    answered: false,
    originalQuestion: 'Pharmacy gave Thyronorm 75 mcg instead of 50 mcg',
  });
  state.labReports = [
    {
      id: 'l1',
      panelName: 'Thyroid',
      testName: 'TSH',
      value: '8.4',
      unit: 'mIU/L',
      referenceRange: '0.4 - 4.0',
      status: 'high',
      note: '',
      reportDate: '2027-01-01',
    },
  ];
  state.medicines.push({
    id: 'm1',
    visitId: null,
    brand: 'Folitrax',
    company: 'Test',
    genericName: 'methotrexate',
    ingredients: ['methotrexate'],
    strength: '7.5 mg',
    form: 'tablet',
    releaseType: 'immediate',
    dose: '1 tab',
    schedule: { times: ['08:00'], days: 'daily' },
    durationDays: null,
    status: 'active',
    purpose: '',
    sideEffects: [],
    source: 'manual_entry',
    needsDoctorCheck: true,
    createdAt: now,
    updatedAt: now,
  });

  const enSuggestions = buildDoctorQuestionSuggestions(state, 'en');
  assert.ok(enSuggestions.length >= 3 && enSuggestions.length <= 4);
  assert.ok(enSuggestions.some((q) => q.includes('Thyronorm 75 mcg instead of 50 mcg')));
  assert.ok(enSuggestions.some((q) => q.includes('Folitrax')));
  assert.ok(enSuggestions.some((q) => q.includes('TSH')));
  assert.ok(enSuggestions.some((q) => q.includes('Penicillin')));

  const neSuggestions = buildDoctorQuestionSuggestions(state, 'ne');
  assert.ok(neSuggestions.some((q) => q.includes('एलर्जी')));
});

test('buildDoctorQuestionSuggestions ignores cut-off fragments and camera checks', () => {
  const now = '2027-01-01T00:00:00.000Z';
  const state = createInitialAppState();
  state.chatMessages.push(
    {
      id: 'n1',
      role: 'assistant',
      text: 'Please repeat your question.',
      timestamp: now,
      answered: false,
      originalQuestion: "I can't",
    },
    {
      id: 'n2',
      role: 'assistant',
      text: 'Please hold a medicine closer.',
      timestamp: now,
      answered: false,
      originalQuestion: 'can you see my camera',
    },
    {
      id: 'n3',
      role: 'assistant',
      text: 'Show me a medicine label.',
      timestamp: now,
      replyType: 'clarify',
      answered: true,
      originalQuestion: 'What is happening right now with this photo?',
    },
  );
  const suggestions = buildDoctorQuestionSuggestions(state, 'en');
  assert.equal(suggestions.some((q) => q.toLowerCase().includes("i can't")), false);
  assert.equal(suggestions.some((q) => q.toLowerCase().includes('camera')), false);
  assert.equal(suggestions.some((q) => q.toLowerCase().includes('what is happening')), false);
});
