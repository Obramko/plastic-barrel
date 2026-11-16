import { describe, expect, it } from 'vitest';
import {
  checkPathPrefix,
  checkPathTemplate,
  cleanToken,
  oneOffPath,
  type PathTokens,
  pathTokens,
  printerPath,
  templateHasVersion,
} from './printer-path.ts';

const DEFAULT = '{customer}/{plate} v{version}';

const wandInput = {
  plateName: 'Wand handles x4',
  versionNumber: 3,
  versionCreatedAt: new Date('2026-11-04T23:30:00Z'),
  timeZone: 'Europe/Paris',
  profileName: 'Cat Tower 0.4',
  slotMaterials: ['PLA', 'TPU', 'PLA'],
  products: [
    { name: 'Cat wand toy', customerName: 'Cat Café', partIds: ['handle', 'clip-a', 'clip-b'] },
    { name: 'Scratching post', customerName: 'Cat Café', partIds: ['post-base'] },
  ],
  yieldedPartIds: ['handle'],
  sharedFolderName: 'Shared',
};
const wand: PathTokens = pathTokens(wandInput);

describe('the path on a printer', () => {
  it('the default template', () => {
    expect(printerPath(DEFAULT, '', wand, true)).toBe('Cat Café/Wand handles x4 v3');
  });

  it('every token', () => {
    expect(wand).toEqual({
      plate: 'Wand handles x4',
      version: 3,
      profile: 'Cat Tower 0.4',
      customer: 'Cat Café',
      product: 'Cat wand toy',
      material: 'PLA+TPU',
      date: '2026-11-05',
    });
    expect(
      printerPath('{profile}/{product}/{material}/{date}/{plate} v{version}', '', wand, true),
    ).toBe('Cat Tower 0.4/Cat wand toy/PLA+TPU/2026-11-05/Wand handles x4 v3');
  });

  it('a plate shared by two customers goes to the shared folder', () => {
    const clips = pathTokens({
      ...wandInput,
      plateName: 'Feather clips',
      versionNumber: 1,
      products: [
        ...wandInput.products,
        { name: 'Cat wand refill', customerName: 'Whisker Shop', partIds: ['clip-a'] },
      ],
      yieldedPartIds: ['clip-a', 'clip-b'],
    });
    expect(clips.customer).toBe('Shared');
    expect(clips.product).toBe('Cat wand toy');
    expect(printerPath(DEFAULT, '', clips, true)).toBe('Shared/Feather clips v1');
    const nobody = pathTokens({ ...wandInput, products: [], yieldedPartIds: ['handle'] });
    expect([nobody.customer, nobody.product]).toEqual(['Shared', 'Shared']);
    const twoProducts = pathTokens({ ...wandInput, yieldedPartIds: ['handle', 'post-base'] });
    expect([twoProducts.customer, twoProducts.product]).toEqual(['Cat Café', 'Shared']);
  });

  it('a value with / and leading dots never makes a folder', () => {
    expect(cleanToken('../Cat/Café')).toBe('Cat-Café');
    expect(cleanToken('  .hidden')).toBe('hidden');
    expect(cleanToken('back\\slash')).toBe('back-slash');
    expect(cleanToken('bell\u0007')).toBe('bell');
    expect(cleanToken('...')).toBe('_');
    const sneaky = { ...wand, plate: '../../etc/passwd', customer: '/' };
    expect(printerPath(DEFAULT, '', sneaky, true)).toBe('_/etc-passwd v3');
  });

  it('the prefix with and without a trailing slash', () => {
    expect(printerPath(DEFAULT, 'farm', wand, true)).toBe('farm/Cat Café/Wand handles x4 v3');
    expect(printerPath(DEFAULT, 'farm/', wand, true)).toBe('farm/Cat Café/Wand handles x4 v3');
    expect(printerPath(DEFAULT, 'cat-tower/shelf-2', wand, true)).toBe(
      'cat-tower/shelf-2/Cat Café/Wand handles x4 v3',
    );
  });

  it('UTF-8 off transliterates the template text and the prefix too', () => {
    const kitten = { ...wand, plate: 'Котяча вудка' };
    expect(printerPath('{customer}/Котики {plate}', 'ферма/', kitten, false)).toBe(
      'ferma/Cat Cafe/Kotyky Kotiacha vudka',
    );
  });

  it('one version gets two paths on two printers', () => {
    expect(printerPath(DEFAULT, '', wand, true)).toBe('Cat Café/Wand handles x4 v3');
    expect(printerPath(DEFAULT, '', wand, false)).toBe('Cat Cafe/Wand handles x4 v3');
  });

  it('keeps odd characters of a name as they are', () => {
    const odd = { ...wand, plate: 'Laser mouse #2 "ears" 50%' };
    expect(printerPath('{plate} v{version}', '', odd, true)).toBe('Laser mouse #2 "ears" 50% v3');
  });

  it('knows whether a template names the version', () => {
    expect(templateHasVersion(DEFAULT)).toBe(true);
    expect(templateHasVersion('{customer}/{plate}')).toBe(false);
  });

  it('checks templates and prefixes', () => {
    expect(checkPathTemplate(DEFAULT)).toBe(true);
    expect(checkPathTemplate('{plate}//{version}')).toBe(false);
    expect(checkPathTemplate('{kitten}')).toBe(false);
    expect(checkPathPrefix('farm/')).toBe(true);
    expect(checkPathPrefix('../farm')).toBe(false);
  });
});

describe('the path of a one-off file', () => {
  it('goes in the one-off folder under the prefix, with .gcode', () => {
    expect(oneOffPath('farm', 'One-off', 'Keychain cat.gcode', true)).toBe(
      'farm/One-off/Keychain cat.gcode',
    );
    expect(oneOffPath('', 'One-off', 'Keychain cat.gcode', true)).toBe(
      'One-off/Keychain cat.gcode',
    );
  });

  it('adds .gcode to a name without it and keeps a binary one', () => {
    expect(oneOffPath('', 'One-off', 'Laser mouse', true)).toBe('One-off/Laser mouse.gcode');
    expect(oneOffPath('', 'One-off', 'Laser mouse.GCODE', true)).toBe('One-off/Laser mouse.gcode');
    expect(oneOffPath('', 'One-off', 'Laser mouse.bgcode', true)).toBe(
      'One-off/Laser mouse.bgcode',
    );
  });

  it('cleans the name and the folder like a token', () => {
    expect(oneOffPath('', 'One-off', '../cat/wand.gcode', true)).toBe('One-off/cat-wand.gcode');
    expect(oneOffPath('', '.hidden/x', 'wand.gcode', true)).toBe('hidden-x/wand.gcode');
  });

  it('transliterates it all when the printer takes no UTF-8 names', () => {
    expect(oneOffPath('Кіт', 'Разове', 'Котяча вудка.gcode', false)).toBe(
      'Kit/Razove/Kotiacha vudka.gcode',
    );
  });
});
