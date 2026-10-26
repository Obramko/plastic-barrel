import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  DEFAULT_VISIT_TOLERANCE_S,
  type FarmRuntime,
  nextVisits,
  type Visit,
} from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { DateTime } from '../schemas.ts';

export const DEFAULT_VISIT_TOLERANCE_MIN = DEFAULT_VISIT_TOLERANCE_S / 60;

const VisitSchema = Type.Object({
  at: DateTime,
  printers: Type.Array(Type.Object({ id: Type.String(), name: Type.String(), readyAt: DateTime })),
});

export const VisitPlanSchema = Type.Object({
  next: Type.Union([VisitSchema, Type.Null()]),
  after: Type.Union([VisitSchema, Type.Null()]),
  toleranceMin: Type.Integer(),
});

export interface VisitBody {
  next: VisitOut | null;
  after: VisitOut | null;
  toleranceMin: number;
}

interface VisitOut {
  at: Date;
  printers: Array<{ id: string; name: string; readyAt: Date }>;
}

function visitOut(visit: Visit | null): VisitOut | null {
  if (visit === null) return null;
  return {
    at: visit.at,
    printers: visit.printers.map(({ printer, readyAt }) => ({
      id: printer.id,
      name: printer.name,
      readyAt,
    })),
  };
}

/** The farm's next two visits as the API sends them, for `GET /api/visit` and the event stream. */
export function visitPlan(
  farm: Pick<FarmRuntime, 'views'>,
  clock: Clock,
  toleranceMin: number,
): VisitBody {
  const plan = nextVisits(farm.views(), clock.now(), { toleranceS: toleranceMin * 60 });
  return { next: visitOut(plan.next), after: visitOut(plan.after), toleranceMin };
}

/**
 * What a client would notice in a plan: which printers each visit holds and the minutes they are
 * due. An estimate that moves by seconds keeps the same key, so a ticking ETA does not resend it.
 */
export function visitPlanKey(body: VisitBody): string {
  const minute = (at: Date) => Math.round(at.getTime() / 60_000);
  const visit = (v: VisitOut | null) =>
    v === null ? null : [minute(v.at), v.printers.map((p) => [p.id, p.name, minute(p.readyAt)])];
  return JSON.stringify([visit(body.next), visit(body.after), body.toleranceMin]);
}

export function visitRoutes(
  app: FastifyInstance,
  deps: { farm: FarmRuntime; clock: Clock; visitToleranceMin?: number },
): void {
  const toleranceMin = deps.visitToleranceMin ?? DEFAULT_VISIT_TOLERANCE_MIN;
  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/visit',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printers'],
        description:
          'When a person should next come to the printers and which printers need them then, ' +
          'followed by the visit after that (spec 2.1.8). Printers ready within the tolerance of ' +
          'the first one share a visit, which is due when the last of them is ready.',
        response: { 200: VisitPlanSchema },
      },
    },
    async () => visitPlan(deps.farm, deps.clock, toleranceMin),
  );
}
