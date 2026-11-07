import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { ByteCounter, chained, packStream, plainStream } from './compression.ts';

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

describe('compression streams', () => {
  it('a reader that lets go at once closes the stored bytes', async () => {
    const packed = await collect(Readable.from([Buffer.from('laser mouse')]).pipe(packStream(3)));
    // Still open, as a large file is when its reader goes.
    const stored = new Readable({ read() {} });
    stored.push(packed);
    const plain = await plainStream(stored, 'a'.repeat(64));
    plain.destroy();
    await vi.waitFor(() => expect(stored.destroyed).toBe(true));
  });

  it('packStream writes a zstd frame with a checksum', async () => {
    const packed = await collect(Readable.from([Buffer.from('laser mouse')]).pipe(packStream(3)));
    expect(packed.subarray(0, 4).toString('hex')).toBe('28b52ffd');
    // Bit 2 of the frame header descriptor says the frame ends in a checksum.
    expect((packed[4] ?? 0) & 0b100).toBe(0b100);
  });

  it('ByteCounter counts what passes through', async () => {
    const counter = new ByteCounter();
    const out = await collect(
      Readable.from([Buffer.from('cat'), Buffer.from('nip')]).pipe(counter),
    );
    expect(out.toString()).toBe('catnip');
    expect(counter.bytes).toBe(6);
  });

  it('chained fails the last stream when an earlier one fails', async () => {
    const first = new ByteCounter();
    const last = chained(first, packStream(3), new ByteCounter());
    const failed = collect(last);
    first.destroy(new Error('the cat pulled the cable'));
    await expect(failed).rejects.toThrow('cable');
  });
});
