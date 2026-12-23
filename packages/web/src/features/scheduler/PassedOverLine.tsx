import { Checkmark, ChevronDown, ChevronRight, Close } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { useConditionWords } from '../queues/queueText.ts';
import { type NodeResult, type Tried, usePassedOverText } from './decisionText.tsx';
import type { PassedOver } from './queries.ts';

type TreeNode = Tried['conditions'] | Tried['conditions']['children'][number];

/**
 * A queue passed over, as one line (queue condition groups spec): a queue its conditions held back
 * opens to its tree with a tick or a cross on every condition and group, for the plate it tried.
 */
export function PassedOverLine({ passed }: { passed: PassedOver }) {
  const { t } = useLingui();
  const text = usePassedOverText()(passed);
  const [open, setOpen] = useState(false);
  const tried = passed.tried;
  if (tried === undefined) return <li>{text}</li>;
  return (
    <li className="flex flex-col items-start">
      <span>{text}</span>
      <AriaButton
        aria-expanded={open}
        onPress={() => setOpen(!open)}
        className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-control font-semibold text-text outline-brass-hi hover:text-brass-hi data-[focus-visible]:outline-2 desk:min-h-8"
      >
        {open ? (
          <ChevronDown size={16} aria-hidden="true" />
        ) : (
          <ChevronRight size={16} aria-hidden="true" />
        )}
        {t({ context: 'a queue passed over', message: 'Conditions' })}
      </AriaButton>
      {open && (
        <ConditionTicks
          node={tried.conditions}
          result={tried.result as NodeResult}
          teams={tried.teams ?? []}
          top
        />
      )}
    </li>
  );
}

/** The tree with a tick on every node that passed and a cross on every one that failed, after NOT. */
function ConditionTicks({
  node,
  result,
  teams,
  top = false,
}: {
  node: TreeNode;
  result: NodeResult | undefined;
  teams: NonNullable<Tried['teams']>;
  top?: boolean;
}) {
  const { t } = useLingui();
  const words = useConditionWords()(teams);
  const pass = result?.pass ?? false;
  const mark = pass ? (
    <Checkmark size={16} className="shrink-0 text-done" aria-label={t`passes`} />
  ) : (
    <Close size={16} className="shrink-0 text-err" aria-label={t`fails`} />
  );
  if (node.type !== 'group') {
    const label = words.node(node);
    return (
      <span className="flex items-start gap-1.5">
        {mark}
        <span>{label}</span>
      </span>
    );
  }
  const joined = node.op === 'and' ? t`All (AND)` : t`Any (OR)`;
  const label = node.not ? t`NOT ${joined}` : joined;
  return (
    <div className={top ? 'mb-2 flex flex-col gap-1' : 'flex flex-col gap-1'}>
      <span className="flex items-start gap-1.5">
        {mark}
        <span className="font-semibold">{label}</span>
      </span>
      <ul className="m-0 ml-2 flex list-none flex-col gap-1 border-rule border-l p-0 pl-3">
        {node.children.map((child, index) => (
          // The tree from a decision has no ids; its order does not change.
          // biome-ignore lint/suspicious/noArrayIndexKey: the order is fixed for a stored decision
          <li key={index}>
            <ConditionTicks node={child} result={result?.children?.[index]} teams={teams} />
          </li>
        ))}
      </ul>
    </div>
  );
}
