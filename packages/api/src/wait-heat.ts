import {
  type Clock,
  type FarmRuntime,
  type PowerClaim,
  type PowerPurpose,
  StartRefused,
} from '@plastic-barrel/core';
import type { MoonrakerDispatcher } from './dispatcher.ts';

export interface WaitHeatDeps {
  dispatcher: Pick<MoonrakerDispatcher, 'warm' | 'heatersOff' | 'home'>;
  power: {
    tryClaim(printerId: string, purpose: PowerPurpose, now: Date): PowerClaim | null;
  } | null;
  farm: Pick<FarmRuntime, 'printerSettings'>;
  clock: Clock;
  onError: (error: unknown) => void;
}

/**
 * The heat of a cleared printer while it waits for the rest of its visit (rethink spec 7.3a): its
 * bed heats to the lowest temperature among the plates it could take, with the farm's power, and it
 * homes when it homes while heating. The start that follows takes the heat and the power over; a
 * wait that ends without one switches them off.
 */
export class WaitHeat {
  readonly #deps: WaitHeatDeps;
  readonly #claims = new Map<string, PowerClaim | null>();

  constructor(deps: WaitHeatDeps) {
    this.#deps = deps;
  }

  /** The printers it heats now. */
  warming(): string[] {
    return [...this.#claims.keys()];
  }

  /** Heats the printer's bed for its wait, once; nothing without power to spare. */
  async start(printerId: string, bedTempC: number): Promise<void> {
    if (this.#claims.has(printerId)) return;
    const { dispatcher, power, farm, clock } = this.#deps;
    const claim = power === null ? null : power.tryClaim(printerId, 'preheat', clock.now());
    if (power !== null && claim === null) return;
    try {
      await dispatcher.warm(printerId, bedTempC);
    } catch (error) {
      claim?.release();
      // A printer that is not ready for it, such as one a person took over, waits cold.
      if (!(error instanceof StartRefused)) this.#deps.onError(error);
      return;
    }
    this.#claims.set(printerId, claim);
    if (farm.printerSettings(printerId)?.homeWhileHeating.value === 'on') {
      // A homing that fails changes nothing here: the start homes again and stops on a failure.
      dispatcher.home(printerId).catch(() => {});
    }
  }

  /** The start that follows takes the heat and the power over. */
  handOver(printerId: string): void {
    this.#claims.delete(printerId);
  }

  /** Switches the wait's heat off and frees its power. */
  async stop(printerId: string): Promise<void> {
    if (!this.#claims.has(printerId)) return;
    const claim = this.#claims.get(printerId) ?? null;
    this.#claims.delete(printerId);
    try {
      await this.#deps.dispatcher.heatersOff(printerId);
    } catch (error) {
      this.#deps.onError(error);
    } finally {
      claim?.release();
    }
  }
}
