import { Add, Close, Draggable, OverflowMenuVertical } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { ConditionKind } from '@plastic-barrel/core';
import { createContext, type ReactNode, useContext, useRef, useState } from 'react';
import {
  Button as AriaButton,
  Header,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Popover,
  ToggleButton,
  useDrag,
  useDrop,
} from 'react-aria-components';
import { useDates } from '../../app/dates.ts';
import { useDevice } from '../../app/device.ts';
import { Button } from '../../ui/Button.tsx';
import { ClockTimeField } from '../../ui/ClockTimeField.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { Swatch } from '../calendar/DayList.tsx';
import type { Team } from '../calendar/teams.ts';
import {
  addTo,
  type DropPlace,
  duplicate,
  type EditGroup,
  type EditLeaf,
  type EditNode,
  hasValue,
  move,
  moveDown,
  moveUp,
  newGroup,
  newLeaf,
  remove,
  update,
  within,
} from './conditionTree.ts';
import { clockTime } from './PauseDialog.tsx';

/** A person a condition can name: an account that can be at the farm, with their calendar colour. */
export interface ConditionPerson {
  userId: string;
  name: string;
  colour: string;
}

/** The limits of a tree (queue condition groups spec, "Data and API"). */
const MAX_NODES = 50;
const MAX_DEPTH = 8;

const MENU_ITEM = 'popup-item desk:pointer-fine:min-h-9';

const NODE_TYPE = 'application/x-plastic-barrel-condition';

interface TreeState {
  root: EditGroup;
  change: (root: EditGroup) => void;
  people: ConditionPerson[] | undefined;
  teams: Team[] | undefined;
  dragging: string | null;
  setDragging: (key: string | null) => void;
  nodes: number;
}

const TreeContext = createContext<TreeState | null>(null);

function useTree(): TreeState {
  const state = useContext(TreeContext);
  if (state === null) throw new Error('outside a condition tree');
  return state;
}

function count(node: EditNode): number {
  return node.type === 'group'
    ? 1 + node.children.reduce((sum, child) => sum + count(child), 0)
    : 1;
}

/** The names of the nine conditions, in the order of the "+ Condition" menu. */
function useConditionNames(): Record<ConditionKind, string> {
  const { t } = useLingui();
  return {
    here: t`While someone is here`,
    away: t`Without people`,
    spoolLasts: t`Spool lasts until people come`,
    days: t`Days of the week`,
    window: t`Window`,
    only: t`Only these people`,
    notOnly: t`Not only these people`,
    someOf: t`Someone of these people`,
    noneOf: t`None of these people`,
  };
}

/**
 * The section "Conditions" of the queue dialog (queue condition groups spec): the root group of the
 * tree with its groups and conditions, AND or OR, NOT, drag and drop with the keyboard too, and up,
 * down, duplicate and remove in a "⋯" menu on each line.
 */
export function ConditionsField({
  value,
  onChange,
  people,
  teams,
}: {
  value: EditGroup;
  onChange: (value: EditGroup) => void;
  people: ConditionPerson[] | undefined;
  /** The farm's teams; undefined while they load. */
  teams: Team[] | undefined;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const state: TreeState = {
    root: value,
    change: onChange,
    people,
    teams,
    dragging,
    setDragging,
    nodes: count(value),
  };
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="mb-2 p-0 font-semibold">
        <Trans>Conditions</Trans>
      </legend>
      <TreeContext.Provider value={state}>
        <GroupView group={value} depth={1} />
      </TreeContext.Provider>
      <span className="text-meta text-muted">
        <Trans>A group with nothing in it lets any plate through. Drag ⋮⋮ to move a line.</Trans>
      </span>
    </fieldset>
  );
}

/** A place a dragged line can be dropped: before a line, or at the end of a group. */
function useDropPlace(place: DropPlace) {
  const tree = useTree();
  const ref = useRef<HTMLDivElement>(null);
  const target = 'before' in place ? place.before : place.end;
  const allowed = (key: string | null) =>
    key !== null && key !== target && !within(tree.root, key, target);
  const { dropProps, isDropTarget } = useDrop({
    ref,
    getDropOperation: (types) =>
      types.has(NODE_TYPE) && allowed(tree.dragging) ? 'move' : 'cancel',
    onDrop: () => {
      if (allowed(tree.dragging) && tree.dragging !== null) {
        tree.change(move(tree.root, tree.dragging, place));
      }
      tree.setDragging(null);
    },
  });
  return { ref, dropProps, isDropTarget };
}

/** The ⋮⋮ handle of a line: drag it, or press it and pick a place with Tab and Enter. */
function DragHandle({ nodeKey, label }: { nodeKey: string; label: string }) {
  const { t } = useLingui();
  const tree = useTree();
  const { dragProps, dragButtonProps } = useDrag({
    getItems: () => [{ [NODE_TYPE]: nodeKey, 'text/plain': label }],
    onDragStart: () => tree.setDragging(nodeKey),
    onDragEnd: () => tree.setDragging(null),
  });
  return (
    <span {...dragProps} className="flex shrink-0">
      <AriaButton
        {...dragButtonProps}
        aria-label={t`Move ${label}`}
        className="inline-flex size-11 cursor-grab items-center justify-center rounded-control text-muted outline-brass-hi hover:bg-surface-hover hover:text-text data-[focus-visible]:outline-2 desk:size-8"
      >
        <Draggable size={16} aria-hidden="true" />
      </AriaButton>
    </span>
  );
}

function NotToggle({ node, label }: { node: EditNode; label: string }) {
  const { t } = useLingui();
  const tree = useTree();
  return (
    <ToggleButton
      isSelected={node.not}
      onChange={(not) => tree.change(update(tree.root, node.key, (one) => ({ ...one, not })))}
      aria-label={t`NOT: turn ${label} over`}
      className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-control border border-control-edge px-3 font-semibold text-meta outline-brass-hi hover:bg-surface-hover data-[selected]:border-brass data-[selected]:bg-brass-tint data-[selected]:text-brass-hi data-[focus-visible]:outline-2 desk:min-h-8"
    >
      {t({ message: 'NOT', context: 'turns a condition or a group over' })}
    </ToggleButton>
  );
}

type LineAction = 'not' | 'up' | 'down' | 'duplicate' | 'remove';

/** The "⋯" menu of a line: on a phone NOT and remove too, which a computer shows on the line. */
function LineMenu({ node, label }: { node: EditNode; label: string }) {
  const { t } = useLingui();
  const tree = useTree();
  const phone = useDevice() === 'phone';
  const act = (action: LineAction) => {
    const root = tree.root;
    switch (action) {
      case 'not':
        return tree.change(update(root, node.key, (one) => ({ ...one, not: !one.not })));
      case 'up':
        return tree.change(moveUp(root, node.key));
      case 'down':
        return tree.change(moveDown(root, node.key));
      case 'duplicate':
        return tree.change(duplicate(root, node.key));
      case 'remove':
        return tree.change(remove(root, node.key));
    }
  };
  const full = tree.nodes + count(node) > MAX_NODES;
  return (
    <MenuTrigger>
      <Button variant="quiet" size="icon" aria-label={t`Actions for ${label}`}>
        <OverflowMenuVertical size={16} aria-hidden="true" />
      </Button>
      <Popover placement="bottom end" className="popup min-w-48 p-1">
        <Menu
          className="outline-none"
          onAction={(key) => act(key as LineAction)}
          disabledKeys={full ? ['duplicate'] : []}
        >
          {phone && (
            <MenuItem id="not" className={MENU_ITEM}>
              {node.not ? t`Take NOT off` : t`Turn over with NOT`}
            </MenuItem>
          )}
          <MenuItem id="up" className={MENU_ITEM}>
            <Trans>Move up</Trans>
          </MenuItem>
          <MenuItem id="down" className={MENU_ITEM}>
            <Trans>Move down</Trans>
          </MenuItem>
          <MenuItem id="duplicate" className={MENU_ITEM}>
            <Trans>Duplicate</Trans>
          </MenuItem>
          {phone && (
            <MenuItem id="remove" className={`${MENU_ITEM} text-err`}>
              <Trans>Remove</Trans>
            </MenuItem>
          )}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

function RemoveButton({ node, label }: { node: EditNode; label: string }) {
  const { t } = useLingui();
  const tree = useTree();
  return (
    <Button
      variant="quiet"
      size="icon"
      aria-label={t`Remove ${label}`}
      onPress={() => tree.change(remove(tree.root, node.key))}
    >
      <Close size={16} aria-hidden="true" />
    </Button>
  );
}

/** A group: its header, its children with "and" or "or" between them, and the buttons that add. */
function GroupView({ group, depth }: { group: EditGroup; depth: number }) {
  const { t } = useLingui();
  const tree = useTree();
  const phone = useDevice() === 'phone';
  const isRoot = depth === 1;
  const joined = group.op === 'and' ? t`All (AND)` : t`Any (OR)`;
  const label = isRoot ? t`the conditions` : t`the group ${joined}`;
  const before = useDropPlace({ before: group.key });
  const header = (
    <div className="flex flex-wrap items-center gap-2">
      {!isRoot && <DragHandle nodeKey={group.key} label={label} />}
      <SegmentedControl
        label={t`Joined by`}
        labelHidden
        value={group.op}
        onChange={(op) => tree.change(update(tree.root, group.key, (one) => ({ ...one, op })))}
        options={[
          { id: 'and', label: phone ? t`AND` : t`All (AND)` },
          { id: 'or', label: phone ? t`OR` : t`Any (OR)` },
        ]}
      />
      {(isRoot || !phone) && <NotToggle node={group} label={label} />}
      {!isRoot && (
        <span className="ml-auto flex items-center">
          <LineMenu node={group} label={label} />
          {!phone && <RemoveButton node={group} label={label} />}
        </span>
      )}
    </div>
  );
  const word =
    group.op === 'and'
      ? t({ message: 'and', context: 'between two conditions of a group' })
      : t({ message: 'or', context: 'between two conditions of a group' });
  return (
    <div
      ref={isRoot ? undefined : before.ref}
      {...(isRoot ? {} : before.dropProps)}
      className={`flex flex-col gap-2 ${before.isDropTarget ? 'border-brass border-t-2' : ''}`}
    >
      {header}
      <div className="ml-2 flex flex-col border-rule border-l pl-3 desk:ml-4 desk:pl-4">
        {group.children.map((child, index) => (
          <div key={child.key} className="flex flex-col">
            {index > 0 && (
              <span className="py-1 text-meta text-muted uppercase tracking-wide">{word}</span>
            )}
            {child.type === 'group' ? (
              <GroupView group={child} depth={depth + 1} />
            ) : (
              <LeafView leaf={child} />
            )}
          </div>
        ))}
        <GroupFooter group={group} depth={depth} />
      </div>
    </div>
  );
}

/** "+ Condition" and "+ Group" at the end of a group; a dragged line dropped here goes last in it. */
function GroupFooter({ group, depth }: { group: EditGroup; depth: number }) {
  const { t } = useLingui();
  const tree = useTree();
  const names = useConditionNames();
  const end = useDropPlace({ end: group.key });
  const full = tree.nodes >= MAX_NODES;
  const sections: Array<{ id: string; title: string; kinds: ConditionKind[] }> = [
    { id: 'ends', title: t`When the print ends`, kinds: ['here', 'away'] },
    { id: 'spool', title: t`Spool`, kinds: ['spoolLasts'] },
    { id: 'calendar', title: t`Calendar`, kinds: ['days', 'window'] },
    { id: 'shift', title: t`Who is on shift`, kinds: ['only', 'notOnly', 'someOf', 'noneOf'] },
  ];
  return (
    <div
      ref={end.ref}
      {...end.dropProps}
      className={`flex flex-wrap gap-2 pt-2 ${end.isDropTarget ? 'rounded-control outline-2 outline-brass' : ''}`}
    >
      <MenuTrigger>
        <Button variant="quiet" isDisabled={full}>
          <Add size={16} aria-hidden="true" />
          {t({ message: 'Condition', context: 'adds a condition to a group' })}
        </Button>
        <Popover placement="bottom start" className="popup min-w-56 p-1">
          <Menu
            aria-label={t`Add a condition`}
            className="outline-none"
            onAction={(key) =>
              tree.change(addTo(tree.root, group.key, newLeaf(key as ConditionKind)))
            }
          >
            {sections.map((section) => (
              <MenuSection key={section.id} id={section.id}>
                <Header className="px-3 pt-2 pb-1 text-meta text-muted uppercase tracking-wide">
                  {section.title}
                </Header>
                {section.kinds.map((kind) => (
                  <MenuItem key={kind} id={kind} className={MENU_ITEM}>
                    {names[kind]}
                  </MenuItem>
                ))}
              </MenuSection>
            ))}
          </Menu>
        </Popover>
      </MenuTrigger>
      <Button
        variant="quiet"
        isDisabled={full || depth >= MAX_DEPTH}
        onPress={() => tree.change(addTo(tree.root, group.key, newGroup()))}
      >
        <Add size={16} aria-hidden="true" />
        {t({ message: 'Group', context: 'adds a group to a group' })}
      </Button>
    </div>
  );
}

/** A condition's line: handle, name, value, NOT, remove and "⋯"; on a phone the value goes under. */
function LeafView({ leaf }: { leaf: EditLeaf }) {
  const { t } = useLingui();
  const phone = useDevice() === 'phone';
  const names = useConditionNames();
  const label = names[leaf.type];
  const before = useDropPlace({ before: leaf.key });
  const empty = !hasValue(leaf);
  const missing: Partial<Record<ConditionKind, string>> = {
    days: t`Choose the days`,
    window: t`Set a start or an end`,
    only: t`Choose the people`,
    notOnly: t`Choose the people`,
    someOf: t`Choose the people`,
    noneOf: t`Choose the people`,
  };
  return (
    <div
      ref={before.ref}
      {...before.dropProps}
      className={`flex flex-col gap-1 border-rule border-b py-2 ${before.isDropTarget ? 'border-brass border-t-2' : ''}`}
    >
      <div className="flex items-start gap-2">
        <DragHandle nodeKey={leaf.key} label={label} />
        <div className="flex min-w-0 flex-1 flex-col gap-1 desk:flex-row desk:items-start desk:gap-4">
          <span className="min-h-11 content-center font-semibold desk:min-h-8 desk:w-52 desk:shrink-0">
            {label}
          </span>
          {!phone && <LeafValue leaf={leaf} />}
        </div>
        <span className="flex shrink-0 items-center gap-1">
          {!phone && <NotToggle node={leaf} label={label} />}
          <LineMenu node={leaf} label={label} />
          {!phone && <RemoveButton node={leaf} label={label} />}
        </span>
      </div>
      {phone && (
        <div className="pl-12">
          {leaf.not && (
            <span className="mr-2 font-semibold text-brass-hi text-meta">
              {t({ message: 'NOT', context: 'turns a condition or a group over' })}
            </span>
          )}
          <LeafValue leaf={leaf} />
        </div>
      )}
      {empty && <span className="pl-12 text-caution text-meta">{missing[leaf.type]}</span>}
    </div>
  );
}

function LeafValue({ leaf }: { leaf: EditLeaf }): ReactNode {
  const { t } = useLingui();
  switch (leaf.type) {
    case 'here':
      return (
        <span className="min-h-8 content-center text-meta text-muted">
          <Trans>ends before today’s presence ends</Trans>
        </span>
      );
    case 'away':
      return (
        <span className="min-h-8 content-center text-meta text-muted">
          <Trans>ends after today’s presence</Trans>
        </span>
      );
    case 'spoolLasts':
      return (
        <span className="min-h-8 content-center text-meta text-muted">
          {t`no spool runs out while nobody is there`}
        </span>
      );
    case 'days':
      return <DaysValue leaf={leaf} />;
    case 'window':
      return <WindowValue leaf={leaf} />;
    default:
      return <PeopleValue leaf={leaf} />;
  }
}

function DaysValue({ leaf }: { leaf: Extract<EditLeaf, { type: 'days' }> }) {
  const { t } = useLingui();
  const tree = useTree();
  const dates = useDates();
  const set = (days: number[]) =>
    tree.change(update(tree.root, leaf.key, (one) => ({ ...one, days }) as EditNode));
  return (
    <fieldset aria-label={t`Days of the week`} className="m-0 flex flex-wrap gap-1.5 border-0 p-0">
      {[1, 2, 3, 4, 5, 6, 7].map((day) => (
        <ToggleButton
          key={day}
          isSelected={leaf.days.includes(day)}
          onChange={(on) =>
            set(on ? [...leaf.days, day].sort((a, b) => a - b) : leaf.days.filter((d) => d !== day))
          }
          className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full border border-control-edge px-3 outline-brass-hi hover:bg-surface-hover data-[selected]:border-brass data-[selected]:bg-brass-tint data-[selected]:text-brass-hi data-[focus-visible]:outline-2 desk:min-h-8 desk:min-w-8"
        >
          {dates.calendarDay(`2026-11-${String(22 + day).padStart(2, '0')}`, { weekday: 'short' })}
        </ToggleButton>
      ))}
    </fieldset>
  );
}

function WindowValue({ leaf }: { leaf: Extract<EditLeaf, { type: 'window' }> }) {
  const { t } = useLingui();
  const tree = useTree();
  const dates = useDates();
  const wall = (at: string | null) =>
    at === null
      ? { day: '', time: '' }
      : { day: dates.day(new Date(at)), time: dates.time(new Date(at)) };
  const [from, setFrom] = useState(wall(leaf.from));
  const [to, setTo] = useState(wall(leaf.to));
  // A day without a time: from its start, or to its end.
  const moment = (part: { day: string; time: string }, end: boolean): string | null => {
    if (part.day === '') return null;
    const time = clockTime(part.time);
    if (time !== null) return dates.instant(part.day, time).toISOString();
    const start = dates.instant(part.day, '00:00');
    return (end ? new Date(start.getTime() + 86_400_000) : start).toISOString();
  };
  const push = (nextFrom: typeof from, nextTo: typeof to) => {
    setFrom(nextFrom);
    setTo(nextTo);
    tree.change(
      update(
        tree.root,
        leaf.key,
        (one) => ({ ...one, from: moment(nextFrom, false), to: moment(nextTo, true) }) as EditNode,
      ),
    );
  };
  return (
    <div className="grid min-w-0 flex-1 gap-x-4 gap-y-2 desk:grid-cols-2">
      <TextField
        label={t`From, day`}
        labelSize="small"
        type="date"
        value={from.day}
        onChange={(day) => push({ ...from, day }, to)}
      />
      <ClockTimeField
        label={t`From, time`}
        labelSize="small"
        value={from.time}
        onChange={(time) => push({ ...from, time }, to)}
        description={t`Empty: from the start of the day.`}
      />
      <TextField
        label={t`To, day`}
        labelSize="small"
        type="date"
        value={to.day}
        onChange={(day) => push(from, { ...to, day })}
      />
      <ClockTimeField
        label={t`To, time`}
        labelSize="small"
        value={to.time}
        onChange={(time) => push(from, { ...to, time })}
        description={t`Empty: to the end of the day.`}
      />
    </div>
  );
}

function PeopleValue({
  leaf,
}: {
  leaf: Extract<EditLeaf, { type: 'only' | 'notOnly' | 'someOf' | 'noneOf' }>;
}) {
  const { t } = useLingui();
  const tree = useTree();
  const names = useConditionNames();
  const name = names[leaf.type];
  const people = tree.people ?? [];
  const byId = new Map(people.map((person) => [person.userId, person]));
  const left = people.filter((person) => !leaf.userIds.includes(person.userId));
  const teams = tree.teams ?? [];
  const teamIds = leaf.teamIds ?? [];
  const teamsLeft = teams.filter((team) => !teamIds.includes(team.id));
  const set = (value: { userIds: string[] } | { teamIds: string[] }) =>
    tree.change(update(tree.root, leaf.key, (one) => ({ ...one, ...value }) as EditNode));
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {teamIds.map((teamId) => {
        const team = teams.find((one) => one.id === teamId);
        const who = team?.name;
        return (
          <span key={teamId} className={CHIP}>
            {team !== undefined ? (
              <span>
                {team.name} · {team.userIds.length}
              </span>
            ) : (
              <span className="text-muted">
                {tree.teams === undefined ? '…' : <Trans>a deleted team</Trans>}
              </span>
            )}
            <TakeOut
              label={
                team === undefined
                  ? t`Take a deleted team out of ${name}`
                  : t`Take the team ${who} out of ${name}`
              }
              onPress={() => set({ teamIds: teamIds.filter((id) => id !== teamId) })}
            />
          </span>
        );
      })}
      {leaf.userIds.map((userId) => {
        const person = byId.get(userId);
        const who = person?.name;
        return (
          <span key={userId} className={CHIP}>
            {person === undefined ? (
              <span className="text-muted">
                <Trans>no account</Trans>
              </span>
            ) : (
              <>
                <Swatch colour={person.colour} />
                <span>{person.name}</span>
              </>
            )}
            <TakeOut
              label={
                person === undefined
                  ? t`Take a removed account out of ${name}`
                  : t`Take ${who} out of ${name}`
              }
              onPress={() => set({ userIds: leaf.userIds.filter((id) => id !== userId) })}
            />
          </span>
        );
      })}
      {left.length + teamsLeft.length > 0 && (
        <Select
          label={
            teams.length > 0 ? t`Add a person or a team to ${name}` : t`Add a person to ${name}`
          }
          labelHidden
          placeholder={teams.length > 0 ? t`Add a person or a team` : t`Add a person`}
          value=""
          options={[
            ...teamsLeft.map((team) => ({
              id: team.id,
              label: `${team.name} · ${team.userIds.length}`,
              section: t`Teams`,
            })),
            ...left.map((person) => ({
              id: person.userId,
              label: person.name,
              ...(teams.length > 0 ? { section: t`People` } : {}),
            })),
          ]}
          onChange={(id) => {
            if (teams.some((team) => team.id === id)) set({ teamIds: [...teamIds, id] });
            else if (id !== '') set({ userIds: [...leaf.userIds, id] });
          }}
        />
      )}
    </div>
  );
}

const CHIP =
  'inline-flex min-h-11 items-center gap-2 rounded-full border border-rule pr-1 pl-3 desk:min-h-8';

/** The cross on a person's or a team's chip. */
function TakeOut({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <AriaButton
      aria-label={label}
      onPress={onPress}
      className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted outline-brass-hi hover:bg-surface-hover hover:text-text data-[focus-visible]:outline-2 desk:size-7"
    >
      <Close size={16} aria-hidden="true" />
    </AriaButton>
  );
}
