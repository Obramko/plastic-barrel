import { describe, expect, it } from 'vitest';
import { printsProfiles } from './printer-profiles.ts';

const tower = 'cat-tower-500';

function profile(id: string, mode: 'single' | 'copy' | 'mirror', variant: string, modelId = tower) {
  const nozzle = Number.parseFloat(variant);
  return { id, modelId, mode, variant, nozzleDiameters: [nozzle, nozzle] };
}

const single04 = profile('single-0.4', 'single', '0.4');
const copy04 = profile('copy-0.4', 'copy', '0.4');
const mirror04 = profile('mirror-0.4', 'mirror', '0.4');
const copy06 = profile('copy-0.6', 'copy', '0.6');
const single06 = profile('single-0.6', 'single', '0.6');
const otherCopy = profile('scratcher-copy-0.4', 'copy', '0.4', 'scratching-post-300');
const all = [single04, copy04, mirror04, copy06, single06, otherCopy];

describe('printsProfiles', () => {
  it('gives Tiger on the 0.4 single profile its copy and mirror profiles of the same nozzle', () => {
    expect(printsProfiles(single04.id, all)).toEqual(['single-0.4', 'copy-0.4', 'mirror-0.4']);
  });

  it('leaves out another nozzle’s modes, another model’s and other single profiles', () => {
    expect(printsProfiles(single06.id, all)).toEqual(['single-0.6', 'copy-0.6']);
  });

  it('gives a printer without a profile none, and one on an unknown profile only that profile', () => {
    expect(printsProfiles(null, all)).toEqual([]);
    expect(printsProfiles('gone', all)).toEqual(['gone']);
  });

  it('gives a printer left on a copy profile only that profile', () => {
    expect(printsProfiles(copy04.id, all)).toEqual(['copy-0.4']);
  });

  it('needs the same nozzle diameters, not only the same variant name', () => {
    const odd = { ...copy04, id: 'copy-0.4-odd', nozzleDiameters: [0.4] };
    expect(printsProfiles(single04.id, [single04, odd])).toEqual(['single-0.4']);
  });
});
