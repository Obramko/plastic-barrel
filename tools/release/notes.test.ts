import type { TextModel } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import type { Change } from './changes.ts';
import { describeRelease } from './notes.ts';

const changes: Change[] = [
  { number: 5, type: 'feat', breaking: false, title: 'a red feather clip' },
  { number: 6, type: 'fix', breaking: false, title: 'the laser mouse stops' },
];
const release = {
  version: '0.2.0',
  date: '2027-01-10',
  changes,
  catalog: '',
  modelName: 'tabby-1',
};
const english = {
  headline: 'The wand takes red clips.',
  before: [],
  items: [{ area: 'filament', title: '', text: 'The wand takes a red clip.', prs: [5] }],
};
const ukrainian = {
  headline: 'Вудочка бере червоні кліпси.',
  'item 1 text': 'Вудочка бере червону кліпсу.',
};
const answers = (...given: object[]): TextModel => ({
  complete: async () => JSON.stringify(given.shift() ?? {}),
});
const descriptions = async () => new Map<number, string>();

describe('describeRelease', () => {
  it('writes both languages and says what it left out', async () => {
    const made = await describeRelease({
      ...release,
      descriptions,
      model: answers(english, ukrainian),
    });
    expect(made.english).toContain('The wand takes a red clip.');
    expect(made.ukrainian).toContain('Вудочка бере червону кліпсу.');
    expect(made.remarks).toEqual([
      'Written by an AI (tabby-1) from the pull requests of this release.',
      'Left out of the text: #6.',
    ]);
    expect(made.warnings).toEqual([]);
  });

  it('uses the plain list without a model', async () => {
    const made = await describeRelease({ ...release, descriptions, model: null });
    expect(made.english).toContain('- a red feather clip (');
    expect(made.ukrainian).toContain('- a red feather clip (');
    expect(made.warnings).toEqual([expect.stringContaining('ANTHROPIC_API_KEY')]);
    expect(made.remarks).toEqual([]);
  });

  it('uses the plain list when the model fails, and says why', async () => {
    const made = await describeRelease({ ...release, descriptions, model: answers({}, {}) });
    expect(made.english).toContain('- a red feather clip (');
    expect(made.warnings).toEqual([expect.stringContaining('headline is empty')]);
  });

  it('uses the plain list when GitHub gives no descriptions', async () => {
    const made = await describeRelease({
      ...release,
      descriptions: async () => {
        throw new Error('GitHub answered 502');
      },
      model: answers(english, ukrainian),
    });
    expect(made.english).toContain('- a red feather clip (');
    expect(made.warnings).toEqual([expect.stringContaining('502')]);
  });

  it('keeps the English text when only the translation fails', async () => {
    const made = await describeRelease({
      ...release,
      descriptions,
      model: answers(english, {}, {}),
    });
    expect(made.english).toContain('The wand takes a red clip.');
    expect(made.ukrainian).toContain('Цей реліз описано лише [англійською]');
    expect(made.warnings).toEqual([expect.stringContaining('Ukrainian')]);
  });
});
