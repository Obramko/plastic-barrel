import { FakeClock } from '@plastic-barrel/core';
import { fireEvent, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClockContext } from '../../app/clock.ts';
import { useSwipe } from './useSwipe.ts';

/** jsdom has no `PointerEvent`, so the fields the hook reads go on a plain event. */
function pointer(type: string, fields: Record<string, unknown>) {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { pointerId: 1, pointerType: 'touch', ...fields });
  return event;
}

describe('useSwipe', () => {
  let clock: FakeClock;
  let box: HTMLDivElement;
  const onNext = vi.fn();
  const onPrevious = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));
    box = document.createElement('div');
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(ClockContext, { value: clock }, children);
    renderHook(() => useSwipe(box, { onNext, onPrevious }), { wrapper });
  });

  function swipe(
    { dx, dy = 0, ms = 300 }: { dx: number; dy?: number; ms?: number },
    pointerType = 'touch',
  ) {
    fireEvent(box, pointer('pointerdown', { clientX: 200, clientY: 100, pointerType }));
    clock.advance(ms);
    fireEvent(box, pointer('pointerup', { clientX: 200 + dx, clientY: 100 + dy, pointerType }));
  }

  it('a swipe to the left is next and to the right is previous', () => {
    swipe({ dx: -80 });
    expect(onNext).toHaveBeenCalledOnce();
    expect(onPrevious).not.toHaveBeenCalled();
    swipe({ dx: 80 });
    expect(onPrevious).toHaveBeenCalledOnce();
  });

  it('a short move is no swipe', () => {
    swipe({ dx: -40 });
    expect(onNext).not.toHaveBeenCalled();
  });

  it('a mostly vertical move is no swipe', () => {
    swipe({ dx: -80, dy: 100 });
    expect(onNext).not.toHaveBeenCalled();
  });

  it('a slow move is no swipe', () => {
    swipe({ dx: -80, ms: 1000 });
    expect(onNext).not.toHaveBeenCalled();
  });

  it('a mouse drag is no swipe', () => {
    swipe({ dx: -80 }, 'mouse');
    expect(onNext).not.toHaveBeenCalled();
  });

  it('a cancelled pointer is forgotten', () => {
    fireEvent(box, pointer('pointerdown', { clientX: 200, clientY: 100 }));
    fireEvent(box, pointer('pointercancel', {}));
    fireEvent(box, pointer('pointerup', { clientX: 100, clientY: 100 }));
    expect(onNext).not.toHaveBeenCalled();
  });
});
