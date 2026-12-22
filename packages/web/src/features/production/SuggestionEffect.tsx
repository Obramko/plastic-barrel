import { Add } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { ORDINARY } from '@plastic-barrel/core';
import { useState } from 'react';
import { Button } from '../../ui/Button.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useEffectName } from './effects.ts';
import type { ColourSuggestions, FilamentEffect } from './queries.ts';

export type SuggestedEffect = ColourSuggestions['rows'][number]['effect'];

/** A choice of something new, followed by its key. */
export const NEW = 'new:';

/** The list needs a value where the row has none: the filament's mark stays as it is. */
const NOT_MARKED = 'none';

/**
 * The effect in a row of the suggestions (filament effects spec, "The dialog"): a list where one was
 * found, a quiet button that opens it elsewhere.
 */
export function SuggestionEffect({
  filamentName,
  effects,
  suggested,
  value,
  mayCreate,
  newName,
  onChange,
  onRename,
}: {
  filamentName: string;
  /** The farm's effects, in the order they are listed. */
  effects: readonly FilamentEffect[];
  suggested: SuggestedEffect;
  /** An effect's id, `ordinary`, `new:` and a key, or null while nothing is chosen. */
  value: string | null;
  /** Whether the person may add effects (`catalog.manage`). */
  mayCreate: boolean;
  /** What the new effect with this key is called in this row. */
  newName: (key: string) => string;
  onChange: (value: string | null) => void;
  onRename: (name: string) => void;
}) {
  const { t } = useLingui();
  const nameOf = useEffectName();
  const [opened, setOpened] = useState(false);
  const label = t`Effect for ${filamentName}`;

  if (suggested === null && value === null && !opened) {
    return (
      <Button
        variant="quiet"
        aria-label={label}
        onPress={() => setOpened(true)}
        className="self-start desk:min-w-40 desk:justify-start"
      >
        <Add size={16} aria-hidden="true" />
        <Trans>Effect</Trans>
      </Button>
    );
  }
  const fromAi = (suggested?.signals ?? []).flatMap((signal) =>
    signal.newEffect === null ? [] : [signal.newEffect],
  );
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Select
        label={label}
        labelHidden
        autoFocus={opened}
        options={[
          { id: ORDINARY, label: t`Ordinary` },
          ...effects.map((effect) => ({ id: effect.id, label: nameOf(effect) })),
          ...fromAi.map((key) => {
            const name = newName(key);
            return {
              id: `${NEW}${key}`,
              label: t`New: ${name}`,
              isDisabled: !mayCreate,
              ...(mayCreate ? {} : { line: t`Only people who manage the catalog can add effects` }),
            };
          }),
          { id: NOT_MARKED, label: t`Not marked` },
        ]}
        value={value ?? NOT_MARKED}
        onChange={(next) => onChange(next === NOT_MARKED ? null : next)}
      />
      {value?.startsWith(NEW) === true && mayCreate && (
        <TextField
          label={t`Name of the new effect`}
          value={newName(value.slice(NEW.length))}
          onChange={onRename}
        />
      )}
    </div>
  );
}
