import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeInt16PcmChunk } from './pcm';

test('decodes little-endian Int16 PCM samples accurately', () => {
  const buf = new Uint8Array(6);
  const view = new DataView(buf.buffer);
  view.setInt16(0, 0, true);
  view.setInt16(2, 16384, true); // +0.5
  view.setInt16(4, -16384, true); // -0.5

  const out = decodeInt16PcmChunk(buf, null);
  assert.equal(out.leftoverByte, null);
  assert.equal(out.samples.length, 3);
  assert.equal(out.samples[0], 0);
  assert.equal(out.samples[1], 0.5);
  assert.equal(out.samples[2], -0.5);
});

test('carries odd trailing byte seamlessly across chunk boundaries', () => {
  const full = new Uint8Array(4);
  const view = new DataView(full.buffer);
  view.setInt16(0, 8192, true); // +0.25
  view.setInt16(2, -8192, true); // -0.25

  const part1 = decodeInt16PcmChunk(full.subarray(0, 3), null);
  assert.equal(part1.samples.length, 1);
  assert.equal(part1.samples[0], 0.25);
  assert.equal(part1.leftoverByte, full[2]);

  const part2 = decodeInt16PcmChunk(full.subarray(3), part1.leftoverByte);
  assert.equal(part2.samples.length, 1);
  assert.equal(part2.samples[0], -0.25);
  assert.equal(part2.leftoverByte, null);
});

test('handles empty chunk without losing leftover byte', () => {
  const out = decodeInt16PcmChunk(new Uint8Array(0), 42);
  assert.equal(out.samples.length, 0);
  assert.equal(out.leftoverByte, 42);
});
