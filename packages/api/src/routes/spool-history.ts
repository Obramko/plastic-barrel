import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { SpoolStretch } from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody, UntrackedEntrySchema } from '../schemas.ts';

/** Where the stretches of spools on printers are read from. */
export interface SpoolHistoryLog {
  list(filter: { printerId?: string; from?: Date; to?: Date }): Promise<SpoolStretch[]>;
  /** Whether a spool sits on any tool of any printer now. */
  isLoaded(spoolId: string): Promise<boolean>;
  /** The printers each Spoolman spool stood on, by spool id, each printer once. */
  printersBySpool(): Promise<Map<string, string[]>>;
  /** The printers each loaded Spoolman spool sits on now, by spool id. */
  holders(leftSince?: Date): Promise<Map<string, string[]>>;
  /** Builds a printer's past from its job history, once; how many stretches it added. */
  fillFromHistory(
    printerId: string,
    filamentOf: (spoolId: string) => string | null,
  ): Promise<number>;
}

const Cause = Type.Union(
  [
    Type.Literal('printer'),
    Type.Literal('picked'),
    Type.Literal('replaced'),
    Type.Literal('taken'),
    Type.Literal('archived'),
    Type.Literal('unlinked'),
    Type.Literal('history'),
  ],
  {
    description:
      '`printer`: the printer reported it; `picked`: a person picked the spool or entered the filament by hand; `replaced`: "spool replaced" picked it; `taken`: the spool went to another printer; `archived`: the printer was archived; `unlinked`: a person unlinked the spool, leaving the printer empty or with filament the farm does not track; `history`: built from the printer\'s own job history, which knows only the first and the last job with the spool.',
  },
);

const SpoolStretchSchema = Type.Object({
  printerId: Type.String({ format: 'uuid' }),
  tool: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()], {
    description:
      "The tool, from 0, as the printer's T0, T1… macros name it; null for the active spool of a printer without tool macros, and for a stretch from the printer's job history, which does not say the tool.",
  }),
  spoolId: Type.Union([Type.String(), Type.Null()], {
    description:
      "The spool's id in the farm's Spoolman; null for a filament entered by hand or filament without tracking.",
  }),
  filamentId: Type.Union([Type.String(), Type.Null()], {
    description: "The spool's filament in Spoolman when it was loaded; null when not known.",
  }),
  manual: Type.Union(
    [Type.Object({ material: Type.String(), colour: Type.String() }), Type.Null()],
    {
      description:
        'The filament a person entered by hand, material and colour as entered; null otherwise.',
    },
  ),
  untracked: Type.Union([Type.Array(UntrackedEntrySchema), Type.Null()], {
    description:
      'Filament without tracking: what a person said may be loaded, as last saved while the stretch was open; null otherwise.',
  }),
  loadedAt: Type.String({
    format: 'date-time',
    description: 'For a `history` stretch, the start of the first job with the spool.',
  }),
  loadedBy: Cause,
  unloadedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
    description: 'When the spool left the tool; null while it is still on it.',
  }),
  unloadedBy: Type.Union([Cause, Type.Null()]),
});

/** Which spool sat on which printer and tool, from when to when (spec 4.5.13). */
export function spoolHistoryRoutes(app: FastifyInstance, deps: { history: SpoolHistoryLog }): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/spool-history',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printers'],
        description:
          "Which spool sat on which printer and tool, from when to when (spec 4.5.13): a Spoolman spool or a filament entered by hand, in the order the stretches began. The farm learns of a change when a printer reports it or a person puts a spool on, so a change while the manager was down counts from when it was seen. Before the farm began recording, stretches come from the printer's own job history (cause `history`). `printerId` keeps one printer; `from` and `to` keep the stretches that overlap the span, either end open.",
        querystring: Type.Object({
          printerId: Type.Optional(Type.String({ format: 'uuid' })),
          from: Type.Optional(Type.String({ format: 'date-time' })),
          to: Type.Optional(Type.String({ format: 'date-time' })),
        }),
        response: { 200: Type.Array(SpoolStretchSchema), 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const { printerId, from, to } = request.query;
      const filter = {
        ...(printerId === undefined ? {} : { printerId }),
        ...(from === undefined ? {} : { from: new Date(from) }),
        ...(to === undefined ? {} : { to: new Date(to) }),
      };
      if (filter.from !== undefined && filter.to !== undefined && filter.to <= filter.from) {
        return reply.code(400).send(fail('invalid_request', '`to` must come after `from`'));
      }
      const stretches = await deps.history.list(filter);
      return stretches.map(({ id: _, loadedAt, unloadedAt, ...stretch }) => ({
        ...stretch,
        loadedAt: loadedAt.toISOString(),
        unloadedAt: unloadedAt?.toISOString() ?? null,
      }));
    },
  );
}
