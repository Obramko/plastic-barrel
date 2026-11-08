import { describe, expect, it } from 'vitest';
import { boundaryOf, CameraUnreachable, MjpegSplitter } from './mjpeg.ts';

const part = (body: string, length = true) =>
  `--whisker\r\nContent-Type: image/jpeg\r\n${length ? `Content-Length: ${body.length}\r\n` : ''}\r\n${body}\r\n`;

const texts = (frames: Buffer[]) => frames.map((frame) => frame.toString());

describe('boundaryOf', () => {
  it('reads the boundary of a multipart type, quoted or not', () => {
    expect(boundaryOf('multipart/x-mixed-replace;boundary=whisker')).toBe('whisker');
    expect(boundaryOf('multipart/x-mixed-replace; boundary="cat toy"')).toBe('cat toy');
  });

  it('gives null for anything else', () => {
    expect(boundaryOf('text/html')).toBeNull();
    expect(boundaryOf(null)).toBeNull();
    expect(boundaryOf('multipart/x-mixed-replace')).toBeNull();
  });
});

describe('MjpegSplitter', () => {
  it('gives two frames that arrive in one chunk', () => {
    const splitter = new MjpegSplitter('whisker', 1000);
    expect(texts(splitter.push(Buffer.from(part('mouse') + part('feather'))))).toEqual([
      'mouse',
      'feather',
    ]);
  });

  it('gives a frame once its last chunk arrives', () => {
    const splitter = new MjpegSplitter('whisker', 1000);
    const whole = part('laser mouse');
    expect(splitter.push(Buffer.from(whole.slice(0, 5)))).toEqual([]);
    expect(splitter.push(Buffer.from(whole.slice(5, 40)))).toEqual([]);
    expect(texts(splitter.push(Buffer.from(whole.slice(40))))).toEqual(['laser mouse']);
  });

  it('finds the end of a part without a length at the next boundary', () => {
    const splitter = new MjpegSplitter('whisker', 1000);
    expect(texts(splitter.push(Buffer.from(part('mouse', false) + part('yarn', false))))).toEqual([
      'mouse',
    ]);
    expect(texts(splitter.push(Buffer.from('--whisker\r\n')))).toEqual(['yarn']);
  });

  it('refuses a frame over the limit', () => {
    const splitter = new MjpegSplitter('whisker', 4);
    expect(() => splitter.push(Buffer.from(part('scratching post')))).toThrow(CameraUnreachable);
    const unbounded = new MjpegSplitter('whisker', 4);
    expect(() => unbounded.push(Buffer.from(part('scratching post', false)))).toThrow(
      CameraUnreachable,
    );
  });
});
