/** The room a simulated printer stands in: heaters without a target cool down to this. */
const AMBIENT_C = 22;
const DEFAULT_RATE_C_PER_S = 1.5;
/** The share of power a heater uses to hold its target. */
const HOLDING_POWER = 0.3;

/** The fields a heater object has in Klipper's status. */
export interface HeaterStatus {
  temperature: number;
  target: number;
  power: number;
}

/** The curve of a printer's heaters: each moves towards its target as time ticks. */
export class SimHeaters {
  #rates = new Map<string, number>();

  setRate(heater: string, cPerS: number): void {
    this.#rates.set(heater, cPerS);
  }

  /** Where a heater stands `seconds` later. */
  advance(heater: string, status: HeaterStatus, seconds: number): HeaterStatus {
    const goal = Math.max(status.target, AMBIENT_C);
    const step = (this.#rates.get(heater) ?? DEFAULT_RATE_C_PER_S) * seconds;
    const distance = goal - status.temperature;
    const temperature =
      Math.abs(distance) <= step ? goal : status.temperature + Math.sign(distance) * step;
    return {
      temperature,
      target: status.target,
      power: status.target === 0 ? 0 : temperature < status.target ? 1 : HOLDING_POWER,
    };
  }
}
