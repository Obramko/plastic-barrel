import { describe, expect, it } from 'vitest';
import {
  CHANGE_IDLE_MS,
  changeFailed,
  changeLeftHot,
  changeSensed,
  changeWorked,
  changeWorks,
  type FilamentChange,
  leavesEmpty,
  pressChange,
} from './filament-change.ts';

const at = new Date('2026-12-22T10:00:00Z');
const later = new Date(at.getTime() + 60_000);

function change(patch: Partial<FilamentChange> = {}): FilamentChange {
  return {
    printerId: 'simba',
    tool: 0,
    step: 'unload',
    failure: null,
    attempt: 1,
    tempC: 220,
    foundC: 0,
    inPause: false,
    fromAuto: true,
    spool: null,
    takeFromPrinterId: null,
    recorded: false,
    oldOut: false,
    sensorLoaded: false,
    heatOff: false,
    startedAt: at,
    startedBy: { userId: null, name: 'Ann', via: 'web' },
    actedAt: at,
    ...patch,
  };
}

describe('a filament change', () => {
  it('goes from unloading to done, the printer and the person in turns', () => {
    let now = changeWorked(change(), null, later);
    expect(now).toMatchObject({ step: 'pull', actedAt: later });
    now = pressChange(now, 'pulled', later) as FilamentChange;
    expect(now).toMatchObject({ step: 'insert', oldOut: true });
    now = pressChange(now, 'load', later) as FilamentChange;
    expect(now.step).toBe('load');
    expect(changeWorks(now)).toBe(true);
    now = changeWorked(now, 'loaded', later);
    expect(now.step).toBe('look');
    now = changeWorked(pressChange(now, 'feed', later) as FilamentChange, 'loaded', later);
    expect(now.step).toBe('look');
    expect(pressChange(now, 'clean', later)?.step).toBe('done');
  });

  it('takes no press while the printer works, nor one of another step', () => {
    expect(pressChange(change(), 'pulled', later)).toBeNull();
    expect(pressChange(change({ step: 'insert' }), 'clean', later)).toBeNull();
    expect(pressChange(change({ step: 'done' }), 'feed', later)).toBeNull();
  });

  it('puts filament that did not load in again, and counts it', () => {
    const again = pressChange(change({ step: 'look', oldOut: true }), 'retry', later);
    expect(again).toMatchObject({ step: 'insert', attempt: 2, failure: null });
    expect(pressChange(again as FilamentChange, 'unload', later)?.step).toBe('unload');
  });

  it('stays on the step that failed, with what the printer said', () => {
    const unload = changeFailed(change(), 'Must home axis first', later);
    expect(unload).toMatchObject({ step: 'unload', failure: 'Must home axis first' });
    expect(changeWorks(unload)).toBe(false);
    expect(pressChange(unload, 'pulled', later)?.step).toBe('insert');
    expect(pressChange(unload, 'unload', later)).toMatchObject({ step: 'unload', failure: null });
    expect(changeFailed(change({ step: 'feed' }), 'too cold', later)).toMatchObject({
      step: 'look',
      failure: 'too cold',
    });
  });

  it('lets the sensor move on only the pull, and only after it read filament', () => {
    const pull = changeWorked(change(), 'loaded', later);
    expect(changeSensed(pull, 'loaded', later).step).toBe('pull');
    expect(changeSensed(pull, 'none', later)).toMatchObject({ step: 'insert', oldOut: true });
    const blind = changeWorked(change(), 'none', later);
    expect(changeSensed(blind, 'none', later).step).toBe('pull');
    expect(changeSensed(change({ step: 'insert' }), 'loaded', later).step).toBe('insert');
  });

  it('is left hot after fifteen minutes with nobody acting', () => {
    const wait = change({ step: 'insert' });
    const due = new Date(at.getTime() + CHANGE_IDLE_MS);
    expect(changeLeftHot(wait, new Date(due.getTime() - 1))).toBe(false);
    expect(changeLeftHot(wait, due)).toBe(true);
    expect(changeLeftHot({ ...wait, heatOff: true }, due)).toBe(false);
    expect(changeLeftHot(change({ step: 'load' }), due)).toBe(false);
    expect(pressChange({ ...wait, heatOff: true }, 'load', due)?.heatOff).toBe(false);
  });

  it('leaves an idle printer empty when it stops between the old and the new filament', () => {
    expect(leavesEmpty(change({ step: 'pull' }))).toBe(false);
    expect(leavesEmpty(change({ step: 'insert', oldOut: true }))).toBe(true);
    expect(leavesEmpty(change({ step: 'insert', oldOut: true, inPause: true }))).toBe(false);
    expect(leavesEmpty(change({ step: 'done', oldOut: true, recorded: true }))).toBe(false);
  });
});
