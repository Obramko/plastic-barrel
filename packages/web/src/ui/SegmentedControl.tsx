import type { CarbonIconType } from '@carbon/icons-react';
import type { ReactNode } from 'react';
import { Radio, RadioGroup, Text } from 'react-aria-components';
import { FieldLabel } from './FieldLabel.tsx';

export interface SegmentedOption<K extends string> {
  id: K;
  label: string;
  icon?: CarbonIconType;
  /** The language of the label, when it differs from the page, such as a language's own name. */
  lang?: string;
}

export interface SegmentedControlProps<K extends string> {
  label: string;
  options: readonly SegmentedOption<K>[];
  value: K;
  onChange: (value: K) => void;
  isDisabled?: boolean;
  /** `inline` puts the label beside the segments, `stacked` above them. */
  layout?: 'inline' | 'stacked';
  /** A line under the segments, read with the group, such as where the value comes from. */
  description?: string;
  isRequired?: boolean;
  /** Beside the label, such as the levels a setting can be set at. */
  labelAside?: ReactNode;
  /** Names the group for screen readers only, where a table column header already says it. */
  labelHidden?: boolean;
  /**
   * Shows only the icons, for a narrow screen; each label stays for screen readers. Every option
   * needs an icon.
   */
  iconsOnly?: boolean;
  /** The segments share the full width below the desk breakpoint, as the mode switch on a phone. */
  fill?: boolean;
}

/** One choice of a few, shown all at once: a radio group drawn as joined segments. */
export function SegmentedControl<K extends string>({
  label,
  options,
  value,
  onChange,
  isDisabled = false,
  layout = 'inline',
  description,
  isRequired = false,
  labelAside,
  labelHidden = false,
  iconsOnly = false,
  fill = false,
}: SegmentedControlProps<K>) {
  return (
    <RadioGroup
      {...(labelHidden ? { 'aria-label': label } : {})}
      value={value}
      onChange={(next) => {
        const option = options.find((candidate) => candidate.id === next);
        if (option !== undefined) onChange(option.id);
      }}
      isDisabled={isDisabled}
      isRequired={isRequired}
      orientation="horizontal"
      className={`flex gap-2 ${layout === 'inline' ? 'flex-wrap items-center' : 'flex-col items-start'} ${fill ? 'w-full desk:w-auto' : ''}`}
    >
      {!labelHidden && (
        <FieldLabel isRequired={isRequired} aside={labelAside}>
          {label}
        </FieldLabel>
      )}
      <div
        className={`field max-w-full gap-0.5 p-0.5 ${fill ? 'flex w-full desk:inline-flex desk:w-auto' : 'inline-flex flex-wrap'}`}
      >
        {options.map((option) => {
          const Icon = option.icon;
          return (
            <Radio
              key={option.id}
              value={option.id}
              {...(option.lang === undefined ? {} : { lang: option.lang })}
              className={`${fill ? 'flex-1 whitespace-nowrap px-2 desk:flex-none desk:px-3' : 'px-3'} inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-[0.25rem] font-medium text-muted outline-brass-hi hover:text-text data-[disabled]:cursor-progress data-[selected]:bg-surface-hover data-[selected]:text-text data-[selected]:shadow-[inset_0_0_0_1px_var(--color-control-edge)] data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-1`}
            >
              {Icon !== undefined && <Icon size={16} aria-hidden="true" />}
              {iconsOnly ? <span className="sr-only">{option.label}</span> : option.label}
            </Radio>
          );
        })}
      </div>
      {description !== undefined && (
        <Text slot="description" className="text-meta text-muted">
          {description}
        </Text>
      )}
    </RadioGroup>
  );
}
