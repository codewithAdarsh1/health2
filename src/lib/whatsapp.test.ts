import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDoctorWhatsappUrl,
  buildEscalationMessage,
  normalizeWhatsappNumber,
} from './whatsapp.ts';

test('normalizes Nepal mobile numbers and international formats for WhatsApp', () => {
  assert.equal(normalizeWhatsappNumber('+977 9841-002211'), '9779841002211');
  assert.equal(normalizeWhatsappNumber('9841002211'), '9779841002211');
  assert.equal(normalizeWhatsappNumber('00977 9851003344'), '9779851003344');
  assert.equal(normalizeWhatsappNumber('+1 (415) 555-0199'), '14155550199');
  assert.equal(normalizeWhatsappNumber('123'), '');
  assert.equal(normalizeWhatsappNumber(''), '');
});

test('builds valid wa.me escalation URL or returns null when invalid', () => {
  const url = buildDoctorWhatsappUrl('9841002211', 'Hello doctor, can I skip tonight dose?');
  assert.ok(url);
  assert.ok(url.startsWith('https://wa.me/9779841002211?text='));
  assert.ok(url.includes(encodeURIComponent('skip tonight dose')));
  assert.equal(buildDoctorWhatsappUrl('', 'Hello'), null);
  assert.equal(buildDoctorWhatsappUrl('9841002211', '   '), null);
});

test('builds bilingual escalation message with allergies, medicines, and QR link', () => {
  const enMsg = buildEscalationMessage({
    language: 'en',
    patientName: 'Sita Sharma',
    patientId: 'PAT-10',
    bloodGroup: 'O+',
    allergies: ['Penicillin'],
    medicines: ['Thyronorm 50 mcg'],
    question: 'Can I take ibuprofen with my nerve medicine?',
    aiReason: 'requires medical decision',
    qrCardUrl: 'https://example.com/?card=abc123',
  });
  assert.ok(enMsg.includes('Sita Sharma'));
  assert.ok(enMsg.includes('Penicillin'));
  assert.ok(enMsg.includes('Thyronorm 50 mcg'));
  assert.ok(enMsg.includes('https://example.com/?card=abc123'));
  assert.ok(enMsg.includes('did not guess'));

  const neMsg = buildEscalationMessage({
    language: 'ne',
    patientName: 'सीता शर्मा',
    allergies: ['Penicillin'],
    medicines: ['Thyronorm'],
    question: 'आज टाउको दुख्यो, कुन औषधि खाने?',
    aiReason: 'डाक्टरको सल्लाह आवश्यक',
  });
  assert.ok(neMsg.includes('नमस्ते डाक्टर'));
  assert.ok(neMsg.includes('Penicillin'));
  assert.ok(neMsg.includes('अनुमान नगरी'));
});
