import type { ReactNode } from 'react';
import { Label, Radio, RadioGroup, Text } from 'react-aria-components';

export interface ChoiceCard<K extends string> {
  id: K;
  label: string;
  /** A line under the label that says what the choice does. */
  description?: string;
  /** A drawn example under the description; decorative, so it is not part of the card's name. */
  example?: ReactNode;
  /** Stands out from the others before it is chosen, such as the choice that fits best. */
  highlighted?: boolean;
}

export interface ChoiceCardsProps<K extends string> {
  label: string;
  options: readonly ChoiceCard<K>[];
  value: K;
  onChange: (value: K) => void;
  /** Cards side by side from the desk breakpoint; one under another by default. */
  columns?: 1 | 2;
  /** Beside the label, such as the levels a setting can be set at. */
  labelAside?: ReactNode;
  /** Names the group for screen readers only, where a heading above already says it. */
  labelHidden?: boolean;
  /** A line under the label, read with the group: what the choice is about. */
  description?: string;
}

/**
 * One choice of a few where each needs a line of explanation: a radio group drawn as cards, the
 * chosen one tinted brass.
 */
export function ChoiceCards<K extends string>({
  label,
  options,
  value,
  onChange,
  columns = 1,
  labelAside,
  labelHidden = false,
  description,
}: ChoiceCardsProps<K>) {
  return (
    <RadioGroup
      {...(labelHidden ? { 'aria-label': label } : {})}
      value={value}
      onChange={(next) => {
        const option = options.find((candidate) => candidate.id === next);
        if (option !== undefined) onChange(option.id);
      }}
      className="flex min-w-0 flex-col gap-2"
    >
      {!labelHidden && (
        <div className="flex flex-wrap items-center gap-x-2">
          <Label className="font-semibold">{label}</Label>
          {labelAside}
        </div>
      )}
      {description !== undefined && (
        <Text slot="description" className="text-meta text-muted">
          {description}
        </Text>
      )}
      <div className={`grid gap-2 ${columns === 2 ? 'desk:grid-cols-2' : ''}`}>
        {options.map((option) => (
          <Radio
            key={option.id}
            value={option.id}
            className={`group flex min-h-11 cursor-pointer items-start gap-3 rounded-surface border ${option.highlighted === true ? 'border-brass/40' : 'border-rule'} px-3.5 py-3 outline-brass-hi hover:bg-surface-hover data-[selected]:border-brass/70 data-[selected]:bg-brass-tint data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2`}
          >
            <span
              aria-hidden="true"
              className="mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-full border border-control-edge group-data-[selected]:border-brass"
            >
              <span className="hidden size-2.5 rounded-full bg-brass group-data-[selected]:block" />
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium">{option.label}</span>
              {option.description !== undefined && (
                // Part of the card's name; a description slot here would take the group's id.
                <span className="text-meta text-muted">{option.description}</span>
              )}
              {option.example !== undefined && (
                <span aria-hidden="true" className="mt-1.5 flex flex-wrap gap-1.5">
                  {option.example}
                </span>
              )}
            </span>
          </Radio>
        ))}
      </div>
    </RadioGroup>
  );
}
