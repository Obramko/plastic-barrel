import { describe, expect, it } from 'vitest';
import { boundaryOf, MjpegSplitter } from './mjpeg.ts';

const text = new TextEncoder();
const bytes = (value: string) => text.encode(value);
const read = (frames: Uint8Array[]) => frames.map((frame) => new TextDecoder().decode(frame));

describe('MJPEG stream', () => {
  it('reads the boundary of a multipart type, quoted or not', () => {
    expect(boundaryOf('multipart/x-mixed-replace; boundary=pbframe')).toBe('pbframe');
    expect(boundaryOf('multipart/x-mixed-replace;boundary="cat toy"')).toBe('cat toy');
    expect(boundaryOf('image/jpeg')).toBeNull();
    expect(boundaryOf(null)).toBeNull();
  });

  it('splits frames by their length, across chunks', () => {
    const splitter = new MjpegSplitter('f', 1024);
    const stream =
      '--f\r\nContent-Type: image/jpeg\r\nContent-Length: 5\r\n\r\nwhisk\r\n--f\r\nContent-Length: 4\r\n\r\npurr\r\n';
    const frames = [...stream].flatMap((char) => splitter.push(bytes(char)));
    expect(read(frames)).toEqual(['whisk', 'purr']);
  });

  it('splits frames by the next boundary when they give no length', () => {
    const splitter = new MjpegSplitter('f', 1024);
    expect(read(splitter.push(bytes('--f\r\n\r\nmouse\r\n--f\r\n\r\nfeather')))).toEqual(['mouse']);
    expect(read(splitter.push(bytes('\r\n--f\r\n')))).toEqual(['feather']);
  });

  it('refuses a frame over the limit', () => {
    const splitter = new MjpegSplitter('f', 4);
    expect(() => splitter.push(bytes('--f\r\nContent-Length: 5\r\n\r\n'))).toThrow();
  });
});
