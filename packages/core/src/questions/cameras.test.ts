import { describe, expect, it } from 'vitest';
import { asksForPrinter, camerasAsked, camerasFor } from './cameras.ts';

const farm = ['Luna', 'Luna 2', 'Tiger', 'Мурчик'].map((name) => ({ name }));
const names = (made: { offered: readonly { name: string }[] }) =>
  made.offered.map(({ name }) => name);

describe('camerasFor', () => {
  it('offers the printers the question names, by whole words in any case', () => {
    const made = camerasFor(farm, 'Show me tiger and Lunar', null);
    expect(names(made)).toEqual(['Tiger']);
    expect(made.named).toBe(true);
    expect(names(camerasFor(farm, 'Покажи мурчик', null))).toEqual(['Мурчик']);
  });

  it('takes the longest name where one stands inside another', () => {
    expect(names(camerasFor(farm, 'show me Luna 2', null))).toEqual(['Luna 2']);
    expect(names(camerasFor(farm, 'show me Luna 2 and Luna', null))).toEqual(['Luna', 'Luna 2']);
  });

  it('offers the printer of the subject when the question names none', () => {
    expect(names(camerasFor(farm, 'show me the camera', 'printer Luna'))).toEqual(['Luna']);
    expect(names(camerasFor(farm, 'show me Tiger', 'printer Luna'))).toEqual(['Tiger']);
  });

  it('leaves the choice to the answer when no name is written as the farm writes it', () => {
    const made = camerasFor(farm, 'покажи Мурчика', null);
    expect(made.offered).toHaveLength(4);
    expect(made.named).toBe(false);
  });
});

describe('asksForPrinter', () => {
  it('knows "show me" with the name of a printer and nothing else', () => {
    for (const question of ['show me Luna', ' Show Luna 2! ', 'покажи Luna', 'Покажіть мурчик.']) {
      expect(asksForPrinter(farm, question), question).toBe(true);
    }
    for (const question of [
      'show me the plate Luna',
      'show me Luna’s queue',
      'покажи, що друкує Luna',
      'show me Simba',
      'Luna',
    ]) {
      expect(asksForPrinter(farm, question), question).toBe(false);
    }
  });
});

describe('camerasAsked', () => {
  const three = new Map([
    ['P4', 'Luna'],
    ['P5', 'Tiger'],
    ['P6', 'Felix'],
  ]);
  const one = new Map([['P2', 'Luna']]);

  it('are those the answer shows by their ids, two at most', () => {
    expect(camerasAsked('Here.\n[ P5 ]', three, true)).toEqual(['Tiger']);
    expect(camerasAsked('![Luna](P4) [P4] [P6]', three, true)).toEqual(['Luna', 'Felix']);
    expect(camerasAsked('[P4]\n[P5]\n[P6]', three, true)).toEqual(['Luna', 'Tiger']);
  });

  it('are none that was not offered', () => {
    expect(camerasAsked('[P1] [P9]', three, true)).toEqual([]);
  });

  it('are the one the question names, also when the answer forgets it or there is none', () => {
    expect(camerasAsked('Luna is free.', one, true)).toEqual(['Luna']);
    expect(camerasAsked(null, one, true)).toEqual(['Luna']);
    expect(camerasAsked(null, three, true)).toEqual([]);
  });

  it('are none when the question names no printer and the answer shows none', () => {
    expect(camerasAsked('I do not know Simba.', one, false)).toEqual([]);
  });
});
