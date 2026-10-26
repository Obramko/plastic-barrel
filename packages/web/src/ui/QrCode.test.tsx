import { render, screen } from '@testing-library/react';
import jsQR from 'jsqr';
import { encode } from 'uqr';
import { describe, expect, it } from 'vitest';
import { QrCode } from './QrCode.tsx';

/** Paints the drawn SVG as a grey-scale bitmap, `scale` pixels per module, the way a camera sees it. */
function rasterise(image: Element, scale = 4): { data: Uint8ClampedArray; width: number } {
  const size = Number(image.getAttribute('viewBox')?.split(' ')[2]);
  const width = size * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  const d = image.querySelector('path')?.getAttribute('d') ?? '';
  for (const [, x, y] of d.matchAll(/M(\d+) (\d+)/g)) {
    for (let py = 0; py < scale; py++) {
      for (let px = 0; px < scale; px++) {
        const offset = ((Number(y) * scale + py) * width + Number(x) * scale + px) * 4;
        data.fill(0, offset, offset + 3);
      }
    }
  }
  return { data, width };
}

describe('QrCode', () => {
  const value = 'https://t.me/cat_bot?start=K7QM2XPA';

  it('is an image named by its label that draws every dark module of the code', () => {
    render(<QrCode value={value} label="QR code of the cat bot" />);
    const image = screen.getByRole('img', { name: 'QR code of the cat bot' });
    const qr = encode(value, { ecc: 'M', border: 4 });
    expect(image).toHaveAttribute('viewBox', `0 0 ${qr.size} ${qr.size}`);
    const dark = qr.data.flat().filter(Boolean).length;
    const drawn = image.querySelector('path')?.getAttribute('d')?.match(/M/g)?.length;
    expect(drawn).toBe(dark);
  });

  it('keeps the four-module quiet zone square, without rounded corners', () => {
    render(<QrCode value={value} label="QR" />);
    const image = screen.getByRole('img');
    const size = Number(image.getAttribute('viewBox')?.split(' ')[2]);
    const d = image.querySelector('path')?.getAttribute('d') ?? '';
    const modules = [...d.matchAll(/M(\d+) (\d+)/g)].flatMap(([, x, y]) => [Number(x), Number(y)]);
    expect(Math.min(...modules)).toBe(4);
    expect(Math.max(...modules)).toBe(size - 5);
    expect(image.getAttribute('class')).not.toMatch(/rounded/);
  });

  it('decodes back to the value it holds', () => {
    render(<QrCode value={value} label="QR" />);
    const { data, width } = rasterise(screen.getByRole('img'));
    expect(jsQR(data, width, width)?.data).toBe(value);
  });

  it('draws a different code for a different value', () => {
    const { rerender } = render(<QrCode value="https://t.me/cat_bot" label="QR" />);
    const first = screen.getByRole('img').querySelector('path')?.getAttribute('d');
    rerender(<QrCode value="https://t.me/mittens_bot" label="QR" />);
    expect(screen.getByRole('img').querySelector('path')?.getAttribute('d')).not.toBe(first);
  });
});
