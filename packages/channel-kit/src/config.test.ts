import { describe, expect, it } from 'vitest';
import { farmPublicUrl } from './config.ts';

/** A client whose settings answer has this farm public address, or no answer at all. */
function client(publicUrl: string | null) {
  return {
    GET: async () => ({
      data: publicUrl === null ? undefined : { farm: { publicUrl } },
    }),
  };
}

describe('farmPublicUrl', () => {
  it('answers the farm public address the server reports, without a trailing slash', async () => {
    expect(await farmPublicUrl(client('https://farm.catfarm.example/'))).toBe(
      'https://farm.catfarm.example',
    );
  });

  it('answers null while the farm has none', async () => {
    expect(await farmPublicUrl(client(''))).toBeNull();
  });

  it('fails when the server does not answer', async () => {
    await expect(farmPublicUrl(client(null))).rejects.toThrow('Could not load settings');
  });
});
