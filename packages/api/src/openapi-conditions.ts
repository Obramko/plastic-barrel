/**
 * The tree of a queue's conditions in the OpenAPI document (queue condition groups spec). The routes
 * describe it as a plain object, since a recursive schema would need a shared `$id` in Fastify; the
 * document then points every such object at recursive component schemas, so the SDK types it whole.
 */
import { CONDITIONS_SHAPE } from './schemas.ts';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

/** The component schemas of the tree. */
export const CONDITION_SCHEMAS = {
  ConditionGroup: {
    type: 'object',
    description:
      'A group of a queue’s conditions: its children joined by AND or OR, turned over by NOT.',
    required: ['type', 'op', 'not', 'children'],
    additionalProperties: false,
    properties: {
      type: { type: 'string', const: 'group' },
      op: { type: 'string', enum: ['and', 'or'] },
      not: { type: 'boolean' },
      children: { type: 'array', items: ref('ConditionNode') },
    },
  },
  ConditionNode: {
    oneOf: [
      ref('ConditionGroup'),
      ref('ConditionFlag'),
      ref('ConditionDays'),
      ref('ConditionWindow'),
      ref('ConditionPeople'),
    ],
  },
  ConditionFlag: {
    type: 'object',
    description:
      '`here`: it ends while someone is here; `away`: it ends after today’s presence; `spoolLasts`: no spool runs out while nobody is there.',
    required: ['type', 'not'],
    additionalProperties: false,
    properties: {
      type: { type: 'string', enum: ['here', 'away', 'spoolLasts'] },
      not: { type: 'boolean' },
    },
  },
  ConditionDays: {
    type: 'object',
    description: 'Every day the print runs on is one of `days`, ISO weekdays 1 Monday to 7 Sunday.',
    required: ['type', 'not', 'days'],
    additionalProperties: false,
    properties: {
      type: { type: 'string', const: 'days' },
      not: { type: 'boolean' },
      days: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 7 } },
    },
  },
  ConditionWindow: {
    type: 'object',
    description: 'The print starts at `from` or later and ends at `to` or earlier; null: no limit.',
    required: ['type', 'not', 'from', 'to'],
    additionalProperties: false,
    properties: {
      type: { type: 'string', const: 'window' },
      not: { type: 'boolean' },
      from: { type: ['string', 'null'], format: 'date-time' },
      to: { type: ['string', 'null'], format: 'date-time' },
    },
  },
  ConditionPeople: {
    type: 'object',
    description:
      'Who is at the location when the plate can be taken off: `only` these people, `notOnly` them, `someOf` them, `noneOf` them. The people are `userIds` and everyone in the teams of `teamIds`; at least one of either.',
    required: ['type', 'not', 'userIds'],
    additionalProperties: false,
    properties: {
      type: { type: 'string', enum: ['only', 'notOnly', 'someOf', 'noneOf'] },
      not: { type: 'boolean' },
      userIds: { type: 'array', items: { type: 'string' } },
      teamIds: { type: 'array', items: { type: 'string' } },
    },
  },
} as const;

/** The document with every tree pointed at `ConditionGroup` and the tree's schemas added. */
export function withConditionSchemas<T extends object>(document: T): T {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (typeof value !== 'object' || value === null) return value;
    const object = value as Record<string, unknown>;
    if (object.description === CONDITIONS_SHAPE) {
      return { ...ref('ConditionGroup'), description: CONDITIONS_SHAPE };
    }
    return Object.fromEntries(Object.entries(object).map(([key, inner]) => [key, visit(inner)]));
  };
  const visited = visit(document) as T & { components?: { schemas?: object } };
  return {
    ...visited,
    components: {
      ...visited.components,
      schemas: { ...visited.components?.schemas, ...CONDITION_SCHEMAS },
    },
  };
}
