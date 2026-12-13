import { describe, expect, it } from 'vitest';
import { feedKeyOf } from './camera.ts';

describe('feedKeyOf', () => {
  it('reads the key of a farm stream or picture URL on any host', () => {
    expect(feedKeyOf('https://farm.catfarm.example/api/camera-feeds/abc_-1/stream')).toBe('abc_-1');
    expect(feedKeyOf('http://10.0.0.5:18080/api/camera-feeds/abc/snapshot')).toBe('abc');
    expect(feedKeyOf('/api/camera-feeds/abc/stream')).toBe('abc');
  });

  it('gives null for any other URL', () => {
    expect(feedKeyOf('/webcam/?action=stream')).toBeNull();
    expect(feedKeyOf('http://mittens.local/api/camera-feeds/abc/other')).toBeNull();
    expect(feedKeyOf('http://mittens.local/api/camera-feeds//stream')).toBeNull();
    expect(feedKeyOf('http://mittens.local/x/api/camera-feeds/abc/stream')).toBeNull();
    expect(feedKeyOf(null)).toBeNull();
    expect(feedKeyOf('')).toBeNull();
  });
});
