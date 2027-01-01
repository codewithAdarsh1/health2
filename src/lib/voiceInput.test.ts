import assert from 'node:assert/strict';
import test from 'node:test';
import { computeSilenceWaitMs } from './voiceInput.ts';

test('computeSilenceWaitMs sends complete questions faster than mid-thought pauses', () => {
  assert.equal(computeSilenceWaitMs('When should I take Thyronorm?'), 900);
  assert.equal(computeSilenceWaitMs('मेरो औषधि कहिले खाने हो।'), 900);
  assert.equal(computeSilenceWaitMs('Which medicine should I take after dinner tonight'), 1050);
  assert.equal(computeSilenceWaitMs('Should I take Thyronorm and'), 1650);
  assert.equal(computeSilenceWaitMs('मेरो र'), 1650);
  assert.equal(computeSilenceWaitMs('Wait'), 1650);
});
