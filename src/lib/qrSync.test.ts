import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCardShareUrl,
  buildCardSpeechText,
  buildPhoneUploadUrl,
  parseSwasthyaQrPayload,
} from './qrSync';

test('builds clean card share and phone upload URLs', () => {
  assert.equal(
    buildCardShareUrl('https://example.app/', 'abc_123'),
    'https://example.app/?card=abc_123',
  );
  assert.equal(
    buildPhoneUploadUrl('https://example.app', 'sess-987'),
    'https://example.app/?upload=sess-987',
  );
});

test('parses card, upload, generic URL, and plain text QR payloads accurately', () => {
  const card = parseSwasthyaQrPayload('https://example.app/?card=tok_123456');
  assert.equal(card.type, 'card');
  if (card.type === 'card') assert.equal(card.token, 'tok_123456');

  const upload = parseSwasthyaQrPayload('https://example.app/?upload=up_654321');
  assert.equal(upload.type, 'upload');
  if (upload.type === 'upload') assert.equal(upload.sessionId, 'up_654321');

  const url = parseSwasthyaQrPayload('https://health.example.org/info');
  assert.equal(url.type, 'url');

  const plain = parseSwasthyaQrPayload('Penicillin allergy - emergency');
  assert.equal(plain.type, 'text');
});

test('formats bilingual health card speech cleanly', () => {
  const card = {
    fullName: 'Sita Sharma',
    patientId: 'PAT-2027-0842',
    ageYears: 54,
    bloodGroup: 'O+',
    hospitalName: 'Patan Academy Hospital',
    phone: '+977-9800000000',
    allergies: ['Penicillin'],
    medicines: [{ name: 'Thyronorm 50 mcg', genericName: 'levothyroxine', dose: '1 tablet', times: ['07:00'], days: 'Daily' }],
    insurance: { providerName: 'HIB', policyNumber: 'HIB-01', remainingAnnual: 72300, currency: 'NPR' },
    updatedAt: '2027-01-01',
  };
  const en = buildCardSpeechText(card, 'en');
  assert.match(en, /Sita Sharma/);
  assert.match(en, /Penicillin/);
  const ne = buildCardSpeechText(card, 'ne');
  assert.match(ne, /एलर्जी/);
  assert.match(ne, /Penicillin/);
});
