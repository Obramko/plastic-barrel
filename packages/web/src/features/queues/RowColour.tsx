import { Edit } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import {
  BASE_MATERIALS,
  ColourRuleEditor,
  type RuleDraft,
  ruleBody,
  ruleProblem,
} from '../production/ColourRuleEditor.tsx';
import { namedColoursQuery } from '../production/queries.ts';
import type { QueueCatalog } from './catalog.ts';
import { useRuleLine } from './RowLine.tsx';

/** A row's colour rules while a person edits them, by part. */
export type RuleDrafts = Record<string, RuleDraft[]>;

/** A rule as a row stores it: the editor's body with its materials and effects always named. */
function stored(rule: RuleDraft) {
  const body = ruleBody(rule);
  return { ...body, materials: body.materials ?? null, effects: body.effects ?? null };
}

/**
 * The rules a row stores for `parts`: a rule that allows any colour of any material with any effect
 * says nothing and is left out.
 */
export function storedRules(rules: RuleDrafts, parts: readonly string[]) {
  return Object.fromEntries(
    Object.entries(rules)
      .filter(([partId]) => parts.includes(partId))
      .map(([partId, list]) => [
        partId,
        list
          .filter((rule) => rule.mode !== 'any' || rule.materials !== null || rule.effects !== null)
          .map(stored),
      ]),
  );
}

/** Whether a rule still needs something before it can be saved. */
export function rulesIncomplete(rules: RuleDrafts): boolean {
  return Object.values(rules)
    .flat()
    .some((rule) => ruleProblem(rule) !== null);
}

/**
 * A row's colour (scheduler rethink spec 5.1): the rules as one line with "Change", which opens the
 * colour rule editor for each colour of each part.
 */
export function RowColour({
  parts,
  rules,
  onChange,
  catalog,
  note,
  orderId,
  showProblem,
}: {
  /** The parts the row makes. */
  parts: readonly string[];
  rules: RuleDrafts;
  onChange: (rules: RuleDrafts) => void;
  catalog: QueueCatalog;
  /** A line under the rules, such as where they came from. */
  note?: ReactNode;
  orderId?: string | undefined;
  /** Shows what each unfinished rule lacks, as after a try to save. */
  showProblem: boolean;
}) {
  const api = useApi();
  const ruleLine = useRuleLine();
  const named = useQuery(namedColoursQuery(api));
  const [editing, setEditing] = useState(false);

  const rolesOf = (partId: string) => catalog.parts.find((part) => part.id === partId)?.roles ?? [];
  const draftOf = (partId: string, roleId: string): RuleDraft =>
    rules[partId]?.find((rule) => rule.roleId === roleId) ?? {
      roleId,
      materials: null,
      mode: 'any',
      values: [],
      effects: null,
    };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-medium text-label">
        <Trans>Colour</Trans>
      </span>
      {!editing ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {ruleLine(
              {
                rules: Object.fromEntries(
                  Object.entries(rules).map(([partId, list]) => [partId, list.map(stored)]),
                ),
              },
              catalog,
            )}
            {note !== undefined && <span className="block text-meta text-muted">{note}</span>}
          </span>
          <Button onPress={() => setEditing(true)}>
            <Edit size={16} aria-hidden="true" />
            <Trans>Change</Trans>
          </Button>
        </div>
      ) : (
        parts.flatMap((partId) =>
          rolesOf(partId).map((role) => (
            <ColourRuleEditor
              key={`${partId}-${role.id}`}
              title={
                role.name === ''
                  ? catalog.partName(partId)
                  : `${catalog.partName(partId)}, ${role.name}`
              }
              rule={draftOf(partId, role.id)}
              onChange={(rule) =>
                onChange({
                  ...rules,
                  [partId]: [
                    ...(rules[partId] ?? []).filter((other) => other.roleId !== role.id),
                    rule,
                  ],
                })
              }
              materials={BASE_MATERIALS}
              named={named.data ?? []}
              distance={{ value: 5, farm: 5, touched: false, onChange: () => {} }}
              orderId={orderId}
              showProblem={showProblem}
              plain
            />
          )),
        )
      )}
    </div>
  );
}
