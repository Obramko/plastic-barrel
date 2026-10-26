import type { HeaterReading, PrinterSnapshot, SensorReading } from './printer.ts';

/** What a line on a temperature chart stands for. Heaters have targets and powers; sensors do not. */
export type SeriesKind = 'bed' | 'extruder' | 'heater' | 'mcu' | 'host' | 'sensor';

/**
 * One heater or sensor on a regular time grid: value `i` belongs to point `i`. Null where nothing is
 * known, such as while the printer was offline.
 */
export interface TemperatureSeries {
  id: string;
  kind: SeriesKind;
  temperatures: Array<number | null>;
  /** Null for a sensor, which has no target. */
  targets: Array<number | null> | null;
  /** Share of the heater's maximum power, 0..1. Null for a sensor. */
  powers: Array<number | null> | null;
}

/** A stretch of temperature history; every series has one value per point. */
export interface TemperatureHistoryView {
  intervalS: number;
  /** When the first point begins; point `i` begins `i * intervalS` seconds later. */
  from: Date;
  series: TemperatureSeries[];
}

/** One point per this many seconds, about what a chart over an hour can show. */
export const TEMPERATURE_INTERVAL_S = 5;
/** How far back the history goes. */
export const TEMPERATURE_KEEP_S = 2 * 60 * 60;

interface Point {
  temperature: number;
  target: number | null;
  power: number | null;
}

/**
 * One heater or sensor: a ring of `capacity` slots per field, slot `s` at index `s mod capacity`,
 * NaN where nothing is known. Sensors have no targets and powers.
 */
interface Track {
  kind: SeriesKind;
  heater: boolean;
  temperatures: Float32Array;
  targets: Float32Array | null;
  powers: Float32Array | null;
  /** The newest slot that holds a value, so a track nobody reports any more can be forgotten. */
  newest: number;
  /** The track's latest reading taken here, which a connected printer holds until the next one. */
  last: { slot: number; point: Point } | null;
}

const HEATER_SERIES: Record<HeaterReading['kind'], SeriesKind> = {
  bed: 'bed',
  extruder: 'extruder',
  other: 'heater',
};

const SENSOR_SERIES: Record<SensorReading['kind'], SeriesKind> = {
  mcu: 'mcu',
  host: 'host',
  other: 'sensor',
};

function round(value: number, digits: number): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function point(temperature: number, target: number | null, power: number | null): Point {
  return {
    temperature: round(temperature, 1),
    target: target === null ? null : round(target, 1),
    power: power === null ? null : round(power, 2),
  };
}

/**
 * The recent temperatures of one printer, in memory (spec 4.13). Each slot of `intervalS` seconds
 * keeps the latest reading that arrived in it. A printer reports a value only when it changes, so
 * while it stays connected the slots after a reading hold it; after `stopHolding` (the printer went
 * away) they stay empty until the next reading. Memory is fixed: each track is a ring of typed
 * arrays as long as the window kept, allocated once.
 */
export class TemperatureHistory {
  readonly #intervalS: number;
  readonly #capacity: number;
  readonly #tracks = new Map<string, Track>();
  /** The slot of the last reading while the printer is connected, or null after it went away. */
  #holdFrom: number | null = null;
  /** The newest slot seen; the window kept is the `capacity` slots up to it. */
  #newest = Number.NEGATIVE_INFINITY;
  /**
   * Slots in which the printer was connected but Klipper was not ready (1): known to have no
   * readings, so a backfill leaves them empty although the printer's store repeats the last value.
   */
  readonly #gaps: Uint8Array;
  /** The first slot of the stretch Klipper is down in now, and the last slot marked so far. */
  #gap: { from: number; to: number } | null = null;

  constructor(
    options: { intervalS: number; keepS: number } = {
      intervalS: TEMPERATURE_INTERVAL_S,
      keepS: TEMPERATURE_KEEP_S,
    },
  ) {
    this.#intervalS = options.intervalS;
    this.#capacity = Math.max(1, Math.floor(options.keepS / options.intervalS));
    this.#gaps = new Uint8Array(this.#capacity);
  }

  /** Takes the heaters and sensors of a snapshot from a connected, ready printer. */
  record(at: Date, snapshot: PrinterSnapshot): void {
    const slot = this.#slot(at);
    this.#prune(slot);
    this.#hold(slot);
    if (this.#gap !== null) this.#markGap(slot - 1);
    this.#gap = null;
    for (const heater of snapshot.heaters) {
      this.#take(
        this.#track(heater.id, HEATER_SERIES[heater.kind], true),
        slot,
        point(heater.temperature, heater.target, heater.power),
      );
    }
    for (const sensor of snapshot.sensors) {
      this.#take(
        this.#track(sensor.id, SENSOR_SERIES[sensor.kind], false),
        slot,
        point(sensor.temperature, null, null),
      );
    }
    this.#holdFrom = slot;
  }

  /** The printer went away or stopped reporting: nothing is known until its next reading. */
  stopHolding(): void {
    this.#holdFrom = null;
    this.#gap = null;
  }

  /**
   * The printer is connected but Klipper is not ready, such as after a shutdown: the readings held
   * so far end here, and the slots until the next reading stay empty, even after a backfill.
   */
  klipperDown(at: Date): void {
    const slot = this.#slot(at);
    this.#prune(slot);
    this.#hold(slot);
    this.#holdFrom = null;
    this.#gap ??= { from: slot, to: slot - 1 };
    this.#markGap(slot);
  }

  /**
   * Fills slots that have no reading from series sampled every `intervalS` seconds, the last value
   * taken at `endsAt`, such as the printer's own store after a reconnect. Readings taken here win,
   * and stretches in which Klipper was seen down stay empty.
   */
  backfill(endsAt: Date, intervalS: number, series: TemperatureSeries[]): void {
    const end = endsAt.getTime();
    const newest = this.#slot(endsAt);
    this.#prune(newest);
    for (const input of series) {
      const track = this.#track(
        input.id,
        input.kind,
        input.targets !== null || input.powers !== null,
      );
      const filled = new Map<number, Point>();
      const count = input.temperatures.length;
      input.temperatures.forEach((temperature, i) => {
        if (temperature === null) return;
        const slot = this.#slot(new Date(end - (count - 1 - i) * intervalS * 1000));
        if (!this.#kept(slot) || slot > newest || this.#has(track, slot)) return;
        if (this.#gaps[this.#index(slot)] === 1) return;
        filled.set(slot, point(temperature, input.targets?.[i] ?? null, input.powers?.[i] ?? null));
      });
      for (const [slot, value] of filled) this.#write(track, slot, value);
      if (!this.#kept(track.newest) && this.#held(track) === undefined) {
        this.#tracks.delete(input.id);
      }
    }
  }

  /** The last `sinceS` seconds up to `now`, starting at the first point with any reading. */
  read(now: Date, sinceS: number): TemperatureHistoryView {
    const current = this.#slot(now);
    this.#prune(current);
    const wanted = Math.max(1, Math.min(this.#capacity, Math.floor(sinceS / this.#intervalS)));
    const windowStart = Math.max(current - wanted + 1, this.#keepFrom());
    const value = (track: Track, slot: number): Point | undefined => {
      const stored = this.#point(track, slot);
      if (stored !== undefined || this.#holdFrom === null || slot <= this.#holdFrom) return stored;
      return this.#held(track);
    };

    let first = current + 1;
    for (const track of this.#tracks.values()) {
      for (let s = windowStart; s < first; s++) {
        if (value(track, s) !== undefined) {
          first = s;
          break;
        }
      }
    }
    const series: TemperatureSeries[] = [];
    for (const [id, track] of this.#tracks) {
      const values: Array<Point | undefined> = [];
      for (let s = first; s <= current; s++) values.push(value(track, s));
      if (values.every((v) => v === undefined)) continue;
      series.push({
        id,
        kind: track.kind,
        temperatures: values.map((v) => v?.temperature ?? null),
        targets: track.heater ? values.map((v) => v?.target ?? null) : null,
        powers: track.heater ? values.map((v) => v?.power ?? null) : null,
      });
    }
    return { intervalS: this.#intervalS, from: this.#time(Math.min(first, current)), series };
  }

  /**
   * How many tracks and stored values the history holds: at most the capacity per field of each
   * track plus one per slot for the gap marks, however long it runs.
   */
  footprint(): { tracks: number; values: number } {
    let values = this.#gaps.length;
    for (const track of this.#tracks.values()) {
      values +=
        track.temperatures.length + (track.targets?.length ?? 0) + (track.powers?.length ?? 0);
    }
    return { tracks: this.#tracks.size, values };
  }

  /** Writes the held readings into the slots before `slot`, where the printer reported nothing. */
  #hold(slot: number): void {
    if (this.#holdFrom === null) return;
    for (const track of this.#tracks.values()) {
      const held = this.#held(track);
      if (held === undefined) continue;
      for (let s = Math.max(this.#holdFrom + 1, this.#keepFrom()); s < slot; s++) {
        if (!this.#has(track, s)) this.#write(track, s, held);
      }
    }
  }

  /** Marks the stretch Klipper is down in as a gap up to `slot`. */
  #markGap(slot: number): void {
    const gap = this.#gap;
    if (gap === null) return;
    for (let s = Math.max(gap.to + 1, gap.from, this.#keepFrom()); s <= slot; s++) {
      this.#gaps[this.#index(s)] = 1;
    }
    gap.to = Math.max(gap.to, slot);
  }

  /** What a track holds after the last reading: its own value from that reading, if it had one. */
  #held(track: Track): Point | undefined {
    return track.last !== null && track.last.slot === this.#holdFrom ? track.last.point : undefined;
  }

  #take(track: Track, slot: number, value: Point): void {
    this.#write(track, slot, value);
    track.last = { slot, point: value };
  }

  #track(id: string, kind: SeriesKind, heater: boolean): Track {
    let track = this.#tracks.get(id);
    if (track === undefined) {
      const ring = () => new Float32Array(this.#capacity).fill(Number.NaN);
      track = {
        kind,
        heater,
        temperatures: ring(),
        targets: heater ? ring() : null,
        powers: heater ? ring() : null,
        newest: Number.NEGATIVE_INFINITY,
        last: null,
      };
      this.#tracks.set(id, track);
    }
    return track;
  }

  #write(track: Track, slot: number, value: Point): void {
    if (!this.#kept(slot)) return;
    const i = this.#index(slot);
    track.temperatures[i] = value.temperature;
    if (track.targets !== null) track.targets[i] = value.target ?? Number.NaN;
    if (track.powers !== null) track.powers[i] = value.power ?? Number.NaN;
    track.newest = Math.max(track.newest, slot);
  }

  #has(track: Track, slot: number): boolean {
    return this.#kept(slot) && !Number.isNaN(track.temperatures[this.#index(slot)] ?? Number.NaN);
  }

  /** The stored reading of a slot; values come back rounded as they went in. */
  #point(track: Track, slot: number): Point | undefined {
    if (!this.#has(track, slot)) return undefined;
    const i = this.#index(slot);
    const target = track.targets?.[i] ?? Number.NaN;
    const power = track.powers?.[i] ?? Number.NaN;
    return {
      temperature: round(track.temperatures[i] ?? 0, 1),
      target: Number.isNaN(target) ? null : round(target, 1),
      power: Number.isNaN(power) ? null : round(power, 2),
    };
  }

  /**
   * Moves the window forward to end at `newest`, emptying the slots it takes over: amortised one
   * step per slot, and never more than the capacity.
   */
  #prune(newest: number): void {
    if (newest <= this.#newest) return;
    const from = Math.max(this.#newest + 1, newest - this.#capacity + 1);
    for (let s = from; s <= newest; s++) {
      const i = this.#index(s);
      this.#gaps[i] = 0;
      for (const track of this.#tracks.values()) {
        track.temperatures[i] = Number.NaN;
        if (track.targets !== null) track.targets[i] = Number.NaN;
        if (track.powers !== null) track.powers[i] = Number.NaN;
      }
    }
    this.#newest = newest;
    for (const [id, track] of this.#tracks) {
      if (!this.#kept(track.newest) && this.#held(track) === undefined) this.#tracks.delete(id);
    }
  }

  /** The oldest slot kept. */
  #keepFrom(): number {
    return this.#newest - this.#capacity + 1;
  }

  #kept(slot: number): boolean {
    return slot >= this.#keepFrom() && slot <= this.#newest;
  }

  #index(slot: number): number {
    return ((slot % this.#capacity) + this.#capacity) % this.#capacity;
  }

  #slot(at: Date): number {
    return Math.floor(at.getTime() / (this.#intervalS * 1000));
  }

  #time(slot: number): Date {
    return new Date(slot * this.#intervalS * 1000);
  }
}
