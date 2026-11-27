import { FakeClock } from '@plastic-barrel/core';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClockContext } from '../../app/clock.ts';
import { usePageWake } from './usePageWake.ts';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

function listen() {
  const wakes: string[] = [];
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClockContext value={clock}>{children}</ClockContext>
  );
  const view = renderHook(() => usePageWake((kind) => wakes.push(kind), { heartbeatMs: 1000 }), {
    wrapper,
  });
  return { wakes, ...view };
}

function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

describe('the page waking up', () => {
  it('tells when a hidden tab shows again, not when it hides', () => {
    const { wakes } = listen();
    setVisibility('hidden');
    expect(wakes).toEqual([]);
    setVisibility('visible');
    expect(wakes).toEqual(['returned']);
  });

  it('tells when the browser restores the page from its cache or the network comes back', () => {
    const { wakes } = listen();
    // jsdom has no PageTransitionEvent; the page reads only `persisted`.
    const restored = Object.assign(new Event('pageshow'), { persisted: true });
    act(() => void window.dispatchEvent(restored));
    act(() => void window.dispatchEvent(new Event('online')));
    expect(wakes).toEqual(['returned', 'returned']);
  });

  it('tells when the window gets focus again, apart from coming back', () => {
    const { wakes } = listen();
    act(() => void window.dispatchEvent(new Event('focus')));
    expect(wakes).toEqual(['focused']);
  });

  it('tells when the computer slept, seen as time that passed without the page', () => {
    const { wakes } = listen();
    act(() => {
      clock.advance(1000);
      vi.advanceTimersByTime(1000);
    });
    expect(wakes).toEqual([]);
    act(() => {
      // Asleep for an hour: the timer stood still while the clock went on.
      clock.advance(60 * 60 * 1000);
      vi.advanceTimersByTime(1000);
    });
    expect(wakes).toEqual(['returned']);
  });

  it('stops listening when the page no longer needs it', () => {
    const { wakes, unmount } = listen();
    unmount();
    setVisibility('hidden');
    setVisibility('visible');
    act(() => void window.dispatchEvent(new Event('online')));
    expect(wakes).toEqual([]);
  });
});
