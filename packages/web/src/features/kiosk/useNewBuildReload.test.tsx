import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildContext, BuildWatch, resetReloading } from '../../app/build.ts';
import {
  KIOSK_RELOAD_IDLE_MS,
  keepSleepingAcrossReload,
  takeSleepingAfterReload,
  useNewBuildReload,
} from './useNewBuildReload.ts';

describe('a kiosk screen when the server serves a new build', () => {
  let reload: ReturnType<typeof vi.fn>;
  let watch: BuildWatch;

  beforeEach(() => {
    vi.useFakeTimers();
    reload = vi.fn();
    vi.stubGlobal('location', { ...location, reload });
    watch = new BuildWatch('whiskers-1');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    resetReloading();
    document.body.innerHTML = '';
  });

  function mount(kind: 'touch' | 'board', beforeReload = () => {}) {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <BuildContext value={watch}>{children}</BuildContext>
    );
    return renderHook(() => useNewBuildReload(kind, beforeReload), { wrapper });
  }

  it('does nothing while it runs the build the server serves', () => {
    mount('touch');
    act(() => watch.setServer('whiskers-1'));
    act(() => vi.advanceTimersByTime(10 * KIOSK_RELOAD_IDLE_MS));
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads a display board at once', () => {
    mount('board');
    act(() => watch.setServer('whiskers-2'));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads a touch screen once nobody has touched it for half a minute', () => {
    const beforeReload = vi.fn();
    mount('touch', beforeReload);
    act(() => watch.setServer('whiskers-2'));
    act(() => vi.advanceTimersByTime(KIOSK_RELOAD_IDLE_MS - 1000));
    window.dispatchEvent(new Event('pointerdown'));
    act(() => vi.advanceTimersByTime(KIOSK_RELOAD_IDLE_MS - 1000));
    expect(reload).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1000));
    expect(beforeReload).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('waits while a dialog is open', () => {
    mount('touch');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    act(() => watch.setServer('whiskers-2'));
    act(() => vi.advanceTimersByTime(3 * KIOSK_RELOAD_IDLE_MS));
    expect(reload).not.toHaveBeenCalled();
    dialog.remove();
    act(() => vi.advanceTimersByTime(KIOSK_RELOAD_IDLE_MS));
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe('the screen saver across a reload', () => {
  afterEach(() => sessionStorage.clear());

  it('comes back up after a reload it was up for, once', () => {
    keepSleepingAcrossReload(true);
    expect(takeSleepingAfterReload()).toBe(true);
    expect(takeSleepingAfterReload()).toBe(false);
    keepSleepingAcrossReload(false);
    expect(takeSleepingAfterReload()).toBe(false);
  });
});
