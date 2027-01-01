/**
 * Pure Int16 little-endian PCM chunk decoder for progressive Web Audio playback.
 * Safely carries an odd trailing byte across network chunk boundaries so samples never glitch.
 */
export interface DecodedPcmChunk {
  samples: Float32Array;
  leftoverByte: number | null;
}

export function decodeInt16PcmChunk(
  incoming: Uint8Array,
  leftoverByte: number | null,
): DecodedPcmChunk {
  if (incoming.length === 0) {
    return { samples: new Float32Array(0), leftoverByte };
  }

  let combined: Uint8Array;
  if (leftoverByte !== null) {
    combined = new Uint8Array(incoming.length + 1);
    combined[0] = leftoverByte;
    combined.set(incoming, 1);
  } else {
    combined = incoming;
  }

  const nextLeftover = combined.length % 2 === 1 ? combined[combined.length - 1]! : null;
  const usableBytes = combined.length - (nextLeftover !== null ? 1 : 0);
  const sampleCount = usableBytes / 2;
  const samples = new Float32Array(sampleCount);

  const view = new DataView(combined.buffer, combined.byteOffset, usableBytes);
  for (let i = 0; i < sampleCount; i++) {
    samples[i] = view.getInt16(i * 2, true) / 32768;
  }

  return { samples, leftoverByte: nextLeftover };
}
