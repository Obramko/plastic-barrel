import { useLingui } from '@lingui/react/macro';
import type { GroupPick } from '@plastic-barrel/core';
import { type ChoiceCard, ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { SettingLevels } from './SettingLevels.tsx';

export interface GroupPickFieldProps {
  /** The level whose value this is. */
  editing: 'farm' | 'location' | 'queue';
  /** The level's own value; null follows the level above. */
  value: GroupPick | null;
  /** What applies one level up and the level that holds it; null on the farm. */
  inherited: { value: GroupPick; from: 'farm' | 'location' } | null;
  onChange: (value: GroupPick | null) => void;
}

/**
 * What a queue takes first from a group with several rows of one order (order dates spec). A
 * location may follow the farm and a queue its location; that choice names the value it would take.
 */
export function GroupPickField({ editing, value, inherited, onChange }: GroupPickFieldProps) {
  const { t } = useLingui();
  const now = (pick: GroupPick) =>
    pick === 'missing_part' ? t`There now: the missing part first.` : t`There now: less idle time.`;
  const nowAsOnFarm = (pick: GroupPick) =>
    pick === 'missing_part'
      ? t`There now: the missing part first, as on the farm.`
      : t`There now: less idle time, as on the farm.`;
  const inherit: ChoiceCard<GroupPick | 'inherit'>[] =
    inherited === null
      ? []
      : [
          {
            id: 'inherit',
            label: editing === 'queue' ? t`As in the location` : t`As on the farm`,
            description:
              editing === 'queue' && inherited.from === 'farm'
                ? nowAsOnFarm(inherited.value)
                : now(inherited.value),
          },
        ];
  return (
    <ChoiceCards<GroupPick | 'inherit'>
      label={t`What to take from a group first`}
      labelAside={<SettingLevels setting="groupPick" editing={editing} />}
      description={t`When a group has several rows of one order, this decides which of them prints first. Other orders and the order of groups are not affected.`}
      value={value ?? 'inherit'}
      onChange={(next) => onChange(next === 'inherit' ? null : next)}
      options={[
        ...inherit,
        {
          id: 'missing_part',
          label: t`The missing part first`,
          description: t`Even if the printer then stands idle longer.`,
        },
        {
          id: 'least_idle',
          label: t`Less idle time`,
          description: t`The plate after which the printer waits less for a person.`,
        },
      ]}
    />
  );
}
