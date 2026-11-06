import { FakeClock } from '@plastic-barrel/core';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClockContext } from '../../app/clock.ts';
import { useSlideshow } from './useSlideshow.ts';

describe('useSlideshow', () => {
  let clock: FakeClock;
  const onNext = vi.fn();

  function start(props: { playing?: boolean; intervalS?: number } = {}) {
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(ClockContext, { value: clock }, children);
    return renderHook(({ playing, intervalS }) => useSlideshow({ playing, intervalS, onNext }), {
      wrapper,
      initialProps: { playing: true, intervalS: 10, ...props },
    });
  }

  function pass(seconds: number) {
    for (let second = 0; second < seconds; second += 1) {
      act(() => {
        clock.advance(1000);
        vi.advanceTimersByTime(1000);
      });
    }
  }

  function setVisibility(state: 'hidden' | 'visible') {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('moves on after the interval and starts again', () => {
    start();
    pass(9);
    expect(onNext).not.toHaveBeenCalled();
    pass(1);
    expect(onNext).toHaveBeenCalledTimes(1);
    pass(10);
    expect(onNext).toHaveBeenCalledTimes(2);
  });

  it('does nothing while paused', () => {
    const { result } = start({ playing: false });
    pass(30);
    expect(onNext).not.toHaveBeenCalled();
    expect(result.current.startedAt).toBeNull();
  });

  it('a restart counts from full again', () => {
    const { result } = start();
    pass(7);
    act(() => result.current.restart());
    pass(9);
    expect(onNext).not.toHaveBeenCalled();
    pass(1);
    expect(onNext).toHaveBeenCalledOnce();
  });

  it('a hidden tab pauses the countdown and showing it resumes with the rest', () => {
    const { result } = start();
    pass(4);
    setVisibility('hidden');
    expect(result.current.startedAt).toBeNull();
    pass(60);
    expect(onNext).not.toHaveBeenCalled();
    setVisibility('visible');
    expect(result.current.startedAt).toBe(clock.now().getTime() - 4000);
    pass(5);
    expect(onNext).not.toHaveBeenCalled();
    pass(1);
    expect(onNext).toHaveBeenCalledOnce();
  });

  it('a new interval applies from the next countdown', () => {
    const { rerender, result } = start();
    pass(2);
    rerender({ playing: true, intervalS: 5 });
    pass(8);
    expect(onNext).toHaveBeenCalledTimes(1);
    pass(5);
    expect(onNext).toHaveBeenCalledTimes(2);
    expect(result.current.durationMs).toBe(5000);
  });

  it('starting again after a pause counts from full', () => {
    const { rerender } = start();
    pass(7);
    rerender({ playing: false, intervalS: 10 });
    pass(3);
    rerender({ playing: true, intervalS: 10 });
    pass(9);
    expect(onNext).not.toHaveBeenCalled();
    pass(1);
    expect(onNext).toHaveBeenCalledOnce();
  });
});
