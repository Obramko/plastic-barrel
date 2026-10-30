import { describe, expect, it } from 'vitest';
import { machineNameFromLabel } from './machineName.ts';

// The shape `isRoleName` in @plastic-barrel/core accepts; checked locally so this test stands alone.
const ROLE_NAME = /^[a-z][a-z0-9_]{0,31}$/;

describe('machineNameFromLabel', () => {
  it('lower-cases a Latin label and joins its words with an underscore', () => {
    expect(machineNameFromLabel('Camera watchers')).toBe('camera_watchers');
  });

  it('transliterates Ukrainian with the national 2010 table', () => {
    expect(machineNameFromLabel('Нічна зміна')).toBe('nichna_zmina');
    expect(machineNameFromLabel('Щітка')).toBe('shchitka');
  });

  it('strips leading non-letters and surrounding punctuation', () => {
    expect(machineNameFromLabel('  3D prints!  ')).toBe('d_prints');
  });

  it('gives an empty string when nothing is left to keep', () => {
    expect(machineNameFromLabel('!!!')).toBe('');
  });

  it('cuts a long label to 32 characters without a trailing underscore', () => {
    expect(machineNameFromLabel('word '.repeat(12))).toBe('word_word_word_word_word_word_wo');
    expect(machineNameFromLabel(`${'a'.repeat(31)} ${'b'.repeat(28)}`)).toBe('a'.repeat(31));
  });

  it('returns only names that pass the role name format', () => {
    const labels = [
      'Camera watchers',
      'Нічна зміна',
      'Щітка',
      '  3D prints!  ',
      'Їжак і Єнот',
      'Згорток',
      'Ґанок',
      'м’який',
      'Printer #2 (north wall)',
      'word '.repeat(12),
    ];
    for (const label of labels) {
      const name = machineNameFromLabel(label);
      expect(name, label).not.toBe('');
      expect(name, label).toMatch(ROLE_NAME);
    }
  });

  it('uses the word-start reading of я, є, ї, ю and й at the start of a word', () => {
    expect(machineNameFromLabel('Єнот')).toBe('yenot');
    expect(machineNameFromLabel('Їжак')).toBe('yizhak');
    expect(machineNameFromLabel('Ярина')).toBe('yaryna');
    expect(machineNameFromLabel('Юрко')).toBe('yurko');
    expect(machineNameFromLabel('Йосип')).toBe('yosyp');
  });

  it('uses the inside-word reading of я, є, ї, ю and й elsewhere', () => {
    expect(machineNameFromLabel('Мяу')).toBe('miau');
    expect(machineNameFromLabel('Мій')).toBe('mii');
    expect(machineNameFromLabel('Лють')).toBe('liut');
  });

  it('reads an apostrophe as nothing and keeps the letter after it inside the word', () => {
    expect(machineNameFromLabel('м’який')).toBe('miakyi');
    expect(machineNameFromLabel("Лук'янівка")).toBe('lukianivka');
  });

  it('reads зг as zgh and ь as nothing', () => {
    expect(machineNameFromLabel('Згорток')).toBe('zghortok');
    expect(machineNameFromLabel('Сьомий')).toBe('somyi');
  });

  it('reads г as h and ґ as g', () => {
    expect(machineNameFromLabel('Гриб')).toBe('hryb');
    expect(machineNameFromLabel('Ґанок')).toBe('ganok');
  });
});
