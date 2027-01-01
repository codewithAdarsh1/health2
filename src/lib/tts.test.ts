import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanTextForSpeech, chunkTextForSpeech } from './tts';

test('cleanTextForSpeech removes markdown syntax while keeping readable prose', () => {
  assert.equal(cleanTextForSpeech('**Take 1 tablet** after _food_ [details](https://example.com).'), 'Take 1 tablet after food details.');
});

test('chunkTextForSpeech splits long English text safely under maxLen', () => {
  const longText =
    'Take Levothyroxine 50 micrograms every morning on an empty stomach. Wait thirty minutes before drinking tea or eating breakfast. Repeat your TSH blood test in twelve weeks. Contact your clinic if you feel a fast heartbeat or restlessness.';
  const chunks = chunkTextForSpeech(longText, 90);
  assert.ok(chunks.length >= 3);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 90, `Chunk too long: ${chunk.length}`);
  }
});

test('chunkTextForSpeech respects Devanagari danda punctuation', () => {
  const nepali =
    'यो औषधि बिहान खाली पेटमा एक गोली खानुहोस्। खाना खानु अघि कम्तिमा तीस मिनेट पर्खनुहोस्। कुनै एलर्जी वा चक्कर लागेमा तुरुन्त डाक्टरलाई भन्नुहोस्।';
  const chunks = chunkTextForSpeech(nepali, 65);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks[0]!.endsWith('।'));
});
