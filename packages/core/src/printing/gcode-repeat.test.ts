import { describe, expect, it } from 'vitest';
import { createGcodeReader } from './gcode-read.ts';
import type { FileRepeat } from './repeat.ts';

function repeatOf(lines: string[], options?: { openLastLine?: boolean }): FileRepeat | null {
  const reader = createGcodeReader();
  for (const line of lines) reader.line(line);
  return reader.finish(options).repeat;
}

const PLATE = [';LAYER_CHANGE', 'G1 X1 E1', ';LAYER_CHANGE', 'G1 X2 E1'];

/** The share of the file up to and with a line, as the reader counts it. */
function after(lines: string[], index: number): number {
  const size = (part: string[]) => part.reduce((sum, line) => sum + line.length + 1, 0);
  return size(lines.slice(0, index + 1)) / size(lines);
}

describe('the loop of a file that prints its plate several times', () => {
  it.each([
    ['M808 L5', 'M808', 5],
    ['M808L5', 'M808', 5],
    ['m808 l5 ; five wands', 'M808 ; again', 5],
    ['SDCARD_LOOP_BEGIN COUNT=5', 'SDCARD_LOOP_END', 5],
    ['M808 L0', 'M808', null],
    ['M808 L', 'M808', null],
    ['SDCARD_LOOP_BEGIN COUNT=0', 'SDCARD_LOOP_END', null],
  ])('%s … %s', (begin, end, passes) => {
    const lines = ['G28', begin, ...PLATE, end, 'M84'];
    const repeat = repeatOf(lines);
    expect(repeat).toMatchObject({ passes, inner: [], filamentMm: null });
    expect(repeat?.from).toBeCloseTo(after(lines, 1), 3);
    expect(repeat?.to).toBeCloseTo(after(lines, 6), 3);
  });

  it.each([
    ['one pass', ['M808 L1', ...PLATE, 'M808']],
    ['a beginning with no end', ['M808 L5', ...PLATE]],
    ['an end with no beginning', [...PLATE, 'M808']],
    ['a command that ends the repeats', ['M808 K', ...PLATE, 'M808 K']],
    ['a loop of the push alone', [...PLATE, 'M808 L3', ';PUSH', 'M808']],
    ['a loop of one layer', ['M808 L3', ...PLATE.slice(0, 2), 'M808', ...PLATE.slice(2)]],
    ['no loop', PLATE],
  ])('is none for %s', (_, lines) => {
    expect(repeatOf(lines)).toBeNull();
  });

  it('keeps the loops inside a pass apart', () => {
    const lines = ['M808 L5', ...PLATE, 'M808 L3', ';PUSH', 'M808', 'M808'];
    const repeat = repeatOf(lines);
    expect(repeat?.passes).toBe(5);
    expect(repeat?.inner).toHaveLength(1);
    expect(repeat?.inner[0]?.from).toBeCloseTo(after(lines, 5), 3);
    expect(repeat?.inner[0]?.to).toBeCloseTo(after(lines, 7), 3);
  });

  it('multiplies loops that both hold the plate', () => {
    const lines = ['M808 L2', 'M808 L5', ...PLATE, 'M808', 'M808'];
    const repeat = repeatOf(lines);
    expect(repeat).toMatchObject({ passes: 10, inner: [] });
    expect(repeat?.from).toBeCloseTo(after(lines, 1), 3);
    expect(repeat?.to).toBeCloseTo(after(lines, 6), 3);
    expect(repeatOf(['M808 L0', ...lines.slice(1)])?.passes).toBeNull();
    expect(repeatOf(['M808 L5', 'M808 L1', ...PLATE, 'M808', 'M808'])?.passes).toBe(5);
  });

  it('is found around any number of small loops', () => {
    const layer = [';LAYER_CHANGE', 'G1 X1 E1', 'M808 L3', 'G4 P1', 'M808'];
    const layers = Array.from({ length: 70 }, () => layer).flat();
    expect(repeatOf(['M808 L5', ...layers, 'M808'])?.passes).toBe(5);
    const moves = layers.filter((line) => line !== ';LAYER_CHANGE');
    expect(repeatOf(['M808 L5', ...moves, 'M808'])?.passes).toBe(5);
  });

  it('counts a loop over more than half of a file with no layer marks', () => {
    const moves = Array.from({ length: 10 }, () => 'G1 X1 E1');
    expect(repeatOf(['M808 L4', ...moves, 'M808', 'G28'])?.passes).toBe(4);
    expect(repeatOf(['M808 L4', 'G28', 'M808', ...moves])).toBeNull();
  });

  it.each([';LAYER_CHANGE', '; CHANGE_LAYER', ';LAYER:3'])('knows the layer mark %s', (mark) => {
    const long = Array.from({ length: 30 }, () => 'G1 X1 E1');
    // The loop is over a small share of the file, so only the marks can tell.
    expect(repeatOf([...long, 'M808 L4', mark, mark, 'M808'])?.passes).toBe(4);
  });

  it('adds up the filament the slicer wrote for one pass', () => {
    const used = '; filament used [mm] = 1200.5, 300';
    expect(repeatOf(['M808 L2', ...PLATE, 'M808', used])?.filamentMm).toBe(1500.5);
  });

  it('is none when the end sits on a last line the printer never runs', () => {
    const lines = ['M808 L5', ...PLATE, 'M808'];
    expect(repeatOf(lines, { openLastLine: true })).toBeNull();
    expect(repeatOf([...lines, 'M84'], { openLastLine: true })?.passes).toBe(5);
  });
});
