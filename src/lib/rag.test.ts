import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialAppState } from './seedData.ts';
import {
  buildFullPatientContext,
  buildOfflineFallbackAnswer,
  buildRagIndex,
  formatRagPromptContext,
  retrieveRagContext,
  tryInstantLocalAnswer,
} from './rag.ts';

test('indexes all patient records including medicines, allergies, labs, insurance, and doctor replies', () => {
  const state = createInitialAppState();
  const index = buildRagIndex(state);
  assert.ok(index.some((c) => c.sourceType === 'allergy'));
  assert.ok(index.some((c) => c.sourceType === 'medicine'));
  assert.ok(index.some((c) => c.sourceType === 'lab_report'));
  assert.ok(index.some((c) => c.sourceType === 'doctor_chat'));
  assert.ok(index.some((c) => c.sourceType === 'insurance'));
});

test('retrieves exact meal-timing medicine and doctor reply for elderly natural question', () => {
  const state = createInitialAppState();
  const chunks = retrieveRagContext(state, 'When should I eat Thyronorm, before breakfast or after dinner?');
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.some((c) => c.title.includes('Thyronorm')));
  assert.ok(chunks.some((c) => c.sourceType === 'doctor_chat' && c.snippet.includes('empty stomach')));
  const formatted = formatRagPromptContext(chunks);
  assert.ok(formatted.includes('[1]'));
  assert.ok(formatted.includes('Thyronorm'));
});

test('retrieves insurance policy details for coverage questions', () => {
  const state = createInitialAppState();
  const chunks = retrieveRagContext(state, 'How much insurance limit and copay do I have?');
  assert.ok(chunks.some((c) => c.sourceType === 'insurance'));
});

test('falls back safely to allergy and active medicines for vague camera question', () => {
  const state = createInitialAppState();
  const chunks = retrieveRagContext(state, 'Which medicine is this?');
  assert.ok(chunks.some((c) => c.sourceType === 'allergy'));
  assert.ok(chunks.some((c) => c.sourceType === 'medicine'));
});

test('tryInstantLocalAnswer responds instantly for Thyronorm, Penicillin allergy, dose refusal, and policy remaining', () => {
  const state = createInitialAppState();
  const thy = tryInstantLocalAnswer('When should I take Thyronorm?', state, 'en');
  assert.ok(thy && thy.answered && /empty stomach|7:00|thyronorm/i.test(thy.reply));

  const allergy = tryInstantLocalAnswer('Can I take Amoxicillin?', state, 'en');
  assert.ok(allergy && !allergy.answered && /Penicillin/i.test(allergy.reply));

  const doseStop = tryInstantLocalAnswer('Can I stop Thyronorm or change my dose?', state, 'en');
  assert.ok(doseStop && !doseStop.answered && /WhatsApp/i.test(doseStop.reply));

  const policy = tryInstantLocalAnswer('How much insurance limit is left?', state, 'en');
  assert.ok(policy && policy.answered && /Rs\.|NPR/i.test(policy.reply));
});

test('buildOfflineFallbackAnswer never guesses on unknown offline questions', () => {
  const state = createInitialAppState();
  const unknown = buildOfflineFallbackAnswer('Will it rain on Mars tomorrow?', state, 'en');
  assert.equal(unknown.answered, false);
  assert.equal(unknown.offlineFallback, true);
  assert.ok(/WhatsApp/i.test(unknown.reply));
});

test('buildFullPatientContext exposes complete user record across all pillars', () => {
  const state = createInitialAppState();
  const full = buildFullPatientContext(state, undefined, [
    {
      timeHHMM: '07:00',
      medicine: { brand: 'Thyronorm', genericName: 'levothyroxine', strength: '50 mcg' },
      event: { status: 'taken' },
    },
  ]);
  for (const heading of [
    'PATIENT PROFILE:',
    'ALLERGIES:',
    "TODAY'S DOSE STATUS:",
    'ALL MEDICINES',
    'LAB REPORTS',
    'DOCTOR VISIT NOTES',
    'INSURANCE POLICY:',
    'BILLS',
    'DOCTOR CONVERSATIONS',
  ]) {
    assert.ok(full.includes(heading), `Missing section: ${heading}`);
  }
  assert.ok(full.includes('Sita Sharma'));
  assert.ok(full.includes('Penicillin'));
  assert.ok(full.includes('[taken]'));
  assert.ok(full.includes('empty stomach'));
});
