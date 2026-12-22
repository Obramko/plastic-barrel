import { Checkmark } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { ORDINARY } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { Checkbox, CheckboxGroup, Label, Text } from 'react-aria-components';
import { useApi } from '../../app/api.ts';
import { CHIP } from './bits.tsx';
import { useDeletedText } from './deleted.ts';
import { useEffectName } from './effects.ts';
import { allFilamentEffectsQuery } from './queries.ts';

const ANY = '*';

/**
 * The effects a colour rule takes, as chips: several at once, or "Any effect", which clears the
 * others and comes back when the last one is turned off. Offers the effects the farm's filaments
 * have and those the rule names, deleted ones too; draws nothing while there are none.
 */
export function EffectChips({
  value,
  onChange,
}: {
  value: readonly string[] | null;
  onChange: (value: string[] | null) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const effects = useQuery(allFilamentEffectsQuery(api));
  const nameOf = useEffectName();
  const deletedText = useDeletedText();
  const offered = (effects.data ?? []).filter(
    (effect) => effect.filamentIds.length > 0 || value?.includes(effect.id),
  );
  if (offered.length === 0 && value === null) return null;
  const chips = [
    { id: ORDINARY as string, label: t`Ordinary` },
    ...offered.map((effect) => ({
      id: effect.id,
      label: deletedText(nameOf(effect), effect.deleted),
    })),
    { id: ANY, label: t`Any effect` },
  ];
  return (
    <CheckboxGroup
      value={value === null ? [ANY] : [...value]}
      onChange={(next) => {
        const chosen = next.filter((id) => id !== ANY);
        const any = chosen.length === 0 || (next.includes(ANY) && value !== null);
        onChange(any ? null : chosen);
      }}
      className="flex flex-col gap-2"
    >
      <Label className="font-medium">
        <Trans>Effect</Trans>
      </Label>
      <div className="flex flex-wrap gap-2">
        {chips.map(({ id, label }) => (
          <Checkbox key={id} value={id} className={CHIP}>
            {({ isSelected }) => (
              <>
                {isSelected && <Checkmark size={16} aria-hidden="true" />}
                {label}
              </>
            )}
          </Checkbox>
        ))}
      </div>
      <Text slot="description" className="text-meta text-muted">
        <Trans>
          Only filaments with these effects are taken. Listed are the effects your filaments have.
        </Trans>
      </Text>
    </CheckboxGroup>
  );
}
