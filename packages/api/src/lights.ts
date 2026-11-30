import { createWledDriver } from '@plastic-barrel/adapter-wled';
import {
  type Clock,
  type FarmHooks,
  type FarmRuntime,
  type LeaseHolder,
  type LightDriver,
  type LightLogEvent,
  LightService,
  type Scheduler,
  type SettingContext,
  type SettingValues,
} from '@plastic-barrel/core';
import type {
  LightRepository,
  PrinterLogEventEntry,
  PrinterLogRepository,
  PrinterModelRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import { type DebugLog, NO_DEBUG_LOG } from './log-book.ts';
import type { SettingsService } from './settings.ts';

/** How a holder appears in the printer log. */
function holderText(holder: LeaseHolder): string {
  switch (holder.kind) {
    case 'user':
      return `user ${holder.userId}`;
    case 'token':
      return `token ${holder.tokenId}`;
    case 'system':
      return holder.purpose;
  }
}

/**
 * One command to a light as a printer log event: the line, and the device's message apart from it.
 * The message can name a pin or an address, so the printer log shows it only to `lights.manage`.
 */
export function lightLogEntry(name: string, event: LightLogEvent): PrinterLogEventEntry {
  const holders = event.holders.length === 0 ? 'nobody' : event.holders.map(holderText).join(', ');
  const outcome = event.ok ? 'done' : 'failed';
  const level =
    event.level === null
      ? ''
      : ` ${event.level.brightnessPct} %${event.level.colour === null ? '' : ` ${event.level.colour}`}`;
  return {
    condition: 'light_command',
    subject: `${name} ${event.action}${level} (${event.reason}; held by ${holders}): ${outcome}`,
    message: event.ok ? null : event.error,
  };
}

/**
 * The setting values light leases read, kept until a setting changes. Every watched camera renews
 * its lease every 15 s, and each renewal asks for the values again; without this each one would
 * query the database. `forget` drops them all, and a read that started before it is not kept.
 */
export class LightSettingValues {
  readonly #settings: SettingsService;
  readonly #kept = new Map<string, SettingValues>();
  #generation = 0;

  constructor(settings: SettingsService) {
    this.#settings = settings;
  }

  async read(context: SettingContext): Promise<SettingValues> {
    const key = JSON.stringify(Object.entries(context).sort());
    const kept = this.#kept.get(key);
    if (kept !== undefined) return kept;
    const generation = this.#generation;
    const values = await this.#settings.valuesFor(context);
    if (context.user !== undefined) {
      values.user = { [context.user]: await this.#settings.mine(context.user) };
    }
    if (generation === this.#generation) this.#kept.set(key, values);
    return values;
  }

  forget(): void {
    this.#generation += 1;
    this.#kept.clear();
  }
}

/**
 * Starts the farm's lights (camera light spec): the service, its store, the WLED driver with the
 * network limits, and the printer log of every command. Lights follow every settings change.
 */
export async function startLights(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    hooks: FarmHooks;
    clock: Clock;
    lights: LightRepository;
    models: PrinterModelRepository;
    printerLog: PrinterLogRepository;
    schedule: Scheduler;
    /** Lifts the private-network limit of WLED over HTTP; only from the environment. */
    allowPublicLightAddresses: boolean;
    /** Replaces the WLED driver; tests use it so no address is ever called. */
    wledDriver?: (address: string) => LightDriver;
    /** Where light commands and failures go when the `lights` category is on. */
    debug?: DebugLog;
  },
  settings: SettingsService,
): Promise<LightService> {
  const debug = deps.debug ?? NO_DEBUG_LOG;
  const names = new Map<string, string>();
  const values = new LightSettingValues(settings);
  const service: LightService = new LightService({
    store: {
      descriptors: () => deps.lights.descriptors(),
      sharedLights: () => deps.lights.sharedLights(),
      modes: () => deps.lights.modes(),
      saveMode: (lightId, mode, level, by) =>
        deps.lights.setMode(lightId, mode, level, by, deps.clock.now()),
      profileModels: async () =>
        new Map((await deps.models.listProfiles()).map((profile) => [profile.id, profile.modelId])),
    },
    farm: deps.farm,
    hooks: deps.hooks,
    clock: deps.clock,
    schedule: deps.schedule,
    settingValues: (context) => values.read(context),
    wledDriver:
      deps.wledDriver ??
      ((address) =>
        createWledDriver(address, { allowPublicAddresses: deps.allowPublicLightAddresses })),
    log: (event) => {
      const name = names.get(event.lightId) ?? service.light(event.lightId)?.name ?? event.lightId;
      names.set(event.lightId, name);
      debug.write('lights', 'Light command', { ...event, name });
      const at = deps.clock.now();
      for (const printerId of event.printerIds) {
        deps.printerLog
          .addEvent(printerId, lightLogEntry(name, event), at)
          .catch((error: unknown) =>
            app.log.warn({ err: error, printerId }, 'Could not log a light command'),
          );
      }
    },
    onError: (error) => {
      app.log.warn({ err: error }, 'Camera light failed');
      debug.write('lights', 'Camera light failed', { err: error });
    },
  });
  await service.start();
  // Every change reaches the next renewal of a lease. A person's own values only matter to their
  // leases, so only the farm's and the overrides make the lights resolve again.
  const stopSettings = settings.onChange((change) => {
    values.forget();
    if (change.userId === null) void service.reload();
  });
  const stopOverrides = settings.onOverridesChange(() => {
    values.forget();
    void service.reload();
  });
  app.addHook('onClose', async () => {
    stopSettings();
    stopOverrides();
    service.stop();
  });
  return service;
}
