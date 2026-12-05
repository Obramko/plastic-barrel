import { act } from '@testing-library/react';

/** An observer the test drives by hand, as the browser would when the box scrolls in or out. */
export class FakeObserver {
  static all: FakeObserver[] = [];
  callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    FakeObserver.all.push(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    FakeObserver.all = FakeObserver.all.filter((observer) => observer !== this);
  }
  takeRecords() {
    return [];
  }
  /** Reports whether the box is in the viewport now. */
  static show(isIntersecting: boolean) {
    act(() => {
      for (const observer of FakeObserver.all) {
        observer.callback(
          [{ isIntersecting } as IntersectionObserverEntry],
          observer as unknown as IntersectionObserver,
        );
      }
    });
  }
}
