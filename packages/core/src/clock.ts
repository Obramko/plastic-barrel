/** Source of the current time. Domain code receives a Clock instead of reading the system time. */
export interface Clock {
  now(): Date;
}

/** The real clock, for production wiring only. */
export const systemClock: Clock = {
  now: () => new Date(),
};

/** A clock that only moves when told to, for tests and simulations. */
export class FakeClock implements Clock {
  #ms: number;

  constructor(start: Date) {
    this.#ms = start.getTime();
  }

  now(): Date {
    return new Date(this.#ms);
  }

  advance(ms: number): void {
    if (ms < 0) {
      throw new RangeError(`FakeClock cannot move backwards (advance by ${ms} ms)`);
    }
    this.#ms += ms;
  }

  set(at: Date): void {
    this.#ms = at.getTime();
  }
}
