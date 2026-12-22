import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type EveningReport,
  effectiveSettings,
  eveningReport,
  type MorningReport,
  morningReport,
  type PrinterView,
  type ReportNotification,
  type ReportPrinter,
} from '@plastic-barrel/core';
import type {
  ChannelRepository,
  NotificationRepository,
  QuietHoursRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { type QuietHoursService, REPORT_LATE_MS } from '../quiet-hours.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { chatQuiet } from './channels.ts';
import { groupChatSettings } from './chat-settings.ts';
import type { ForecastOut } from './visits-forecast.ts';

/** The notifications the morning report looks through; a night holds far fewer. */
const RECENT = 1000;

const Named = Type.Object({ name: Type.String(), endsAt: Type.Union([DateTime, Type.Null()]) });

const EveningBody = Type.Object({
  kind: Type.Literal('evening'),
  morningAt: DateTime,
  through: Type.Array(Named, { description: 'Prints that run past the morning.' }),
  beforeMorning: Type.Array(Type.Object({ name: Type.String(), endsAt: DateTime }), {
    description: 'Prints that finish before the morning and stand until then, soonest first.',
  }),
  free: Type.Array(Type.String(), { description: 'Printers free with nothing to do.' }),
});

const HeldBody = Type.Object({
  kind: Type.String(),
  printerName: Type.String(),
  reason: Type.Union([Type.String(), Type.Null()]),
  detail: Type.Union([Type.String(), Type.Null()]),
  createdAt: DateTime,
});

const MorningBody = Type.Object({
  kind: Type.Literal('morning'),
  finished: Type.Integer({ minimum: 0, description: 'Prints that finished in the night.' }),
  failed: Type.Array(
    Type.Object({
      name: Type.String(),
      reason: Type.Union([Type.String(), Type.Null()]),
      detail: Type.Union([Type.String(), Type.Null()], {
        description: 'Klipper’s own words for the failure, when it gave any.',
      }),
    }),
  ),
  waitingToClear: Type.Integer({ minimum: 0, description: 'Plates waiting to be cleared now.' }),
  firstVisitAt: Type.Union([DateTime, Type.Null()], {
    description: 'When the first planned visit is; null when none is planned.',
  }),
  held: Type.Array(HeldBody, {
    description:
      'What the chat’s quiet hours put into the report instead of sending, oldest first.',
  }),
});

function reportPrinter(view: PrinterView): ReportPrinter {
  return {
    id: view.id,
    name: view.name,
    state: view.state,
    locationId: view.location.id,
    needsCheck: view.needsCheck !== null,
    endsAt: view.endsAt,
  };
}

/**
 * The evening and morning reports of quiet hours (release spec 5.5). A channel extension sees in
 * `GET /api/channel-links` when a chat's report is due and takes it here: the first call for a
 * report gets what it says, every later one hears it was taken, so it goes out once.
 */
export function chatReportRoutes(
  app: FastifyInstance,
  deps: {
    channels: ChannelRepository;
    quietHours: QuietHoursRepository;
    quiet: QuietHoursService;
    settings: SettingsService;
    notifications: NotificationRepository;
    farm: { views(): readonly PrinterView[] };
    forecast: () => Promise<ForecastOut>;
    clock: { now(): Date };
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  api.post(
    '/api/channel-links/:channel/:address/reports',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension takes a report of quiet hours that `GET /api/channel-links` lists as due for the chat, at most two hours late, and gets what it says. 409 `report_taken` when it was taken already; 404 `report_not_due` for a report the chat does not have at that time.',
        params: Type.Object({ channel: Type.String(), address: Type.String() }),
        body: Type.Object({
          kind: Type.Union([Type.Literal('evening'), Type.Literal('morning')]),
          at: DateTime,
        }),
        response: {
          200: Type.Union([EveningBody, MorningBody]),
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { channel, address } = request.params;
      const now = deps.clock.now();
      const at = new Date(request.body.at);
      const link = await deps.channels.getLink(channel, address);
      const notDue = fail('report_not_due', 'The chat has no such report due now');
      if (link === null) return reply.code(404).send(notDue);
      const group = link.chatKind === 'group' ? groupChatSettings(link.settings) : null;
      const zone =
        group === null
          ? (await deps.settings.effective(link.userId)).timeZone
          : effectiveSettings(await deps.settings.farm(), {}).timeZone;
      const person =
        group === null ? { hours: await deps.quietHours.get(link.userId), zone } : undefined;
      const quiet = chatQuiet(link, group, person, zone, now);
      const due = quiet.reports.find(
        (report) =>
          report.kind === request.body.kind &&
          report.at.getTime() === at.getTime() &&
          report.at <= now &&
          now.getTime() - report.at.getTime() <= REPORT_LATE_MS,
      );
      if (due === undefined) return reply.code(404).send(notDue);
      const taken = await deps.quietHours.claimReport(
        { channel, address, kind: due.kind, dueAt: due.at },
        now,
      );
      if (!taken) return reply.code(409).send(fail('report_taken', 'The report was taken already'));
      const locationId = group?.locationId ?? null;
      const printers = deps.farm
        .views()
        .filter((view) => locationId === null || view.location.id === locationId)
        .map(reportPrinter);
      if (due.kind === 'evening') {
        const report: EveningReport = eveningReport(printers, due.to);
        return report;
      }
      const notifications: ReportNotification[] = (
        await deps.notifications.list({
          userId: link.userId,
          limit: RECENT,
          unreadOnly: false,
          everyone: group !== null,
        })
      )
        // A group's own location and the whole farm (group chat location spec 4).
        .filter((n) => locationId === null || (n.locationIds?.includes(locationId) ?? true))
        .map((n) => ({
          kind: n.kind,
          printerId: n.printerId,
          printerName: n.printerName,
          reason: n.reason,
          detail: n.detail ?? null,
          shelf: n.shelf ?? null,
          createdAt: n.createdAt,
        }));
      const forecast = await deps.forecast().catch(() => null);
      const firstVisitAt =
        forecast?.locations
          .filter((location) => locationId === null || location.locationId === locationId)
          .flatMap((location) => location.visits.map((visit) => visit.at))
          .filter((visitAt) => visitAt >= now)
          .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
      const report: MorningReport = morningReport({
        stretch: { from: due.from, to: due.to },
        notifications,
        printers,
        firstVisitAt,
        modes: quiet.modes,
        dangerRings: quiet.dangerRings,
      });
      return report;
    },
  );
}
