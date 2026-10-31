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
} from '@plastic-barrel/core';
import type {
  LightRepository,
  PrinterLogRepository,
  PrinterModelRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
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

/** One command to a light as a line of the printer log. */
export function lightLogSubject(name: string, event: LightLogEvent): string {
  const holders = event.holders.length === 0 ? 'nobody' : event.holders.map(holderText).join(', ');
  const outcome = event.ok ? 'done' : `failed: ${event.error ?? 'unknown'}`;
  const level =
    event.level === null
      ? ''
      : ` ${event.level.brightnessPct} %${event.level.colour === null ? '' : ` ${event.level.colour}`}`;
  return `${name} ${event.action}${level} (${event.reason}; held by ${holders}): ${outcome}`;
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
  },
  settings: SettingsService,
): Promise<LightService> {
  const names = new Map<string, string>();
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
    settingValues: async (context) => {
      const values = await settings.valuesFor(context);
      if (context.user !== undefined) {
        values.user = { [context.user]: await settings.mine(context.user) };
      }
      return values;
    },
    wledDriver:
      deps.wledDriver ??
      ((address) =>
        createWledDriver(address, { allowPublicAddresses: deps.allowPublicLightAddresses })),
    log: (event) => {
      const name = names.get(event.lightId) ?? service.light(event.lightId)?.name ?? event.lightId;
      names.set(event.lightId, name);
      const at = deps.clock.now();
      for (const printerId of event.printerIds) {
        deps.printerLog
          .addEvent(
            printerId,
            { condition: 'light_command', subject: lightLogSubject(name, event) },
            at,
          )
          .catch((error: unknown) =>
            app.log.warn({ err: error, printerId }, 'Could not log a light command'),
          );
      }
    },
    onError: (error) => app.log.warn({ err: error }, 'Camera light failed'),
  });
  await service.start();
  // A person's own values only matter to their leases, which read them on every renewal.
  const stopSettings = settings.onChange((change) => {
    if (change.userId === null) void service.reload();
  });
  const stopOverrides = settings.onOverridesChange(() => {
    void service.reload();
  });
  app.addHook('onClose', async () => {
    stopSettings();
    stopOverrides();
    service.stop();
  });
  return service;
}
