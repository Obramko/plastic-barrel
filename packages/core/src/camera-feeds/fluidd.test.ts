import { describe, expect, it } from 'vitest';
import { fluiddAfterAdd, fluiddAfterRemove } from './fluidd.ts';

describe('the camera Fluidd shows', () => {
  it('moves to the farm twin only from its direct camera', () => {
    expect(fluiddAfterAdd('u1', 'u1', 'f1')).toBe('f1');
    expect(fluiddAfterAdd('all', 'u1', 'f1')).toBeNull();
    expect(fluiddAfterAdd(null, 'u1', 'f1')).toBeNull();
    expect(fluiddAfterAdd('u3', 'u1', 'f1')).toBeNull();
    expect(fluiddAfterAdd(null, null, 'f1')).toBeNull();
  });

  it('goes back to the direct camera, or to all of them, only from the farm twin', () => {
    expect(fluiddAfterRemove('f1', 'f1', 'u1')).toBe('u1');
    expect(fluiddAfterRemove('f1', 'f1', null)).toBe('all');
    expect(fluiddAfterRemove('u3', 'f1', 'u1')).toBeNull();
    expect(fluiddAfterRemove(null, 'f1', 'u1')).toBeNull();
  });
});
