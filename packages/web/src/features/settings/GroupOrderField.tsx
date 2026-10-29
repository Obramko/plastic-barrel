import { ArrowDown, ArrowUp, Draggable } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { AttentionGroup } from '@plastic-barrel/core';
import {
  DropIndicator,
  GridList,
  GridListItem,
  type Key,
  useDragAndDrop,
} from 'react-aria-components';
import { Button } from '../../ui/Button.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { useGroupLook } from '../farm/groupLooks.ts';

export interface GroupOrderFieldProps {
  /** The list's accessible name. */
  label: string;
  value: readonly AttentionGroup[];
  onChange: (order: AttentionGroup[]) => void;
}

/** `order` with the dragged groups moved before or after `target`. */
function moved(
  order: readonly AttentionGroup[],
  keys: ReadonlySet<Key>,
  target: Key,
  position: 'before' | 'after',
): AttentionGroup[] {
  const moving = order.filter((group) => keys.has(group));
  const rest = order.filter((group) => !keys.has(group));
  const at = rest.indexOf(target as AttentionGroup) + (position === 'after' ? 1 : 0);
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}

/**
 * The "Needs you" groups in the order they are listed, to put in another order. A group moves by
 * dragging its handle (a mouse, a finger, or the keyboard: Enter on the handle, the arrow keys, Enter
 * again) or one step at a time with its arrow buttons.
 */
export function GroupOrderField({ label, value, onChange }: GroupOrderFieldProps) {
  const { t } = useLingui();
  const looks = useGroupLook();
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) =>
      [...keys].map((key) => ({ 'text/plain': looks[key as AttentionGroup].label })),
    onReorder(event) {
      if (event.target.dropPosition === 'on') return;
      onChange(moved(value, event.keys, event.target.key, event.target.dropPosition));
    },
    renderDropIndicator: (target) => (
      <DropIndicator
        target={target}
        className="h-0.5 rounded-full bg-transparent data-[drop-target]:bg-brass"
      />
    ),
  });
  const step = (group: AttentionGroup, by: -1 | 1) => {
    const from = value.indexOf(group);
    const next = [...value];
    next.splice(from, 1);
    next.splice(from + by, 0, group);
    onChange(next);
  };

  return (
    <GridList
      aria-label={label}
      items={value.map((group) => ({ id: group }))}
      dragAndDropHooks={dragAndDropHooks}
      className="surface flex w-full max-w-[28rem] flex-col overflow-hidden p-0 outline-brass-hi data-[focus-visible]:outline-2"
    >
      {({ id: group }) => {
        const look = looks[group];
        const index = value.indexOf(group);
        return (
          <GridListItem
            id={group}
            textValue={look.label}
            data-group={group}
            className="flex min-h-12 items-center gap-1 border-rule border-t pr-1 pl-1 outline-brass-hi first:border-t-0 data-[dragging]:opacity-50 data-[focus-visible]:outline-2 data-[focus-visible]:-outline-offset-2"
          >
            <Button
              slot="drag"
              variant="quiet"
              size="icon"
              aria-label={t`Drag ${look.label}`}
              className="cursor-grab"
            >
              <Draggable size={16} aria-hidden="true" />
            </Button>
            <StatusMark
              icon={look.icon}
              tone={look.tone}
              label={look.label}
              className="min-w-0 flex-1"
            />
            <Button
              variant="quiet"
              size="icon"
              aria-label={t`Move ${look.label} up`}
              isDisabled={index === 0}
              onPress={() => step(group, -1)}
            >
              <ArrowUp size={16} aria-hidden="true" />
            </Button>
            <Button
              variant="quiet"
              size="icon"
              aria-label={t`Move ${look.label} down`}
              isDisabled={index === value.length - 1}
              onPress={() => step(group, 1)}
            >
              <ArrowDown size={16} aria-hidden="true" />
            </Button>
          </GridListItem>
        );
      }}
    </GridList>
  );
}
