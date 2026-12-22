import { Checkmark, ChevronDown } from '@carbon/icons-react';
import type { ReactNode } from 'react';
import {
  Select as AriaSelect,
  Button,
  Header,
  type Key,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Popover,
  SelectValue,
  Text,
} from 'react-aria-components';
import { FieldLabel, type FieldLabelSize } from './FieldLabel.tsx';

export interface SelectOption {
  id: string;
  label: string;
  /** A second line under the label in the list, such as what the choice means; the field shows the label alone. */
  line?: string;
  /**
   * What the field shows once the option is chosen, when the label needs its section to be clear. It
   * wraps rather than being cut, since its end is what tells two options apart.
   */
  fieldText?: string;
  /** The heading of the section the option stands under; options of a section follow each other. */
  section?: string;
  /** Shown but not choosable; say why in its `line` or near the field. */
  isDisabled?: boolean;
}

/** Consecutive options grouped by their section. */
function sectionsOf(options: SelectOption[]): Array<{ name: string; options: SelectOption[] }> {
  const sections: Array<{ name: string; options: SelectOption[] }> = [];
  for (const option of options) {
    const name = option.section ?? '';
    const last = sections.at(-1);
    if (last !== undefined && last.name === name) last.options.push(option);
    else sections.push({ name, options: [option] });
  }
  return sections;
}

function Option({ option }: { option: SelectOption }) {
  return (
    <ListBoxItem
      id={option.id}
      textValue={option.fieldText ?? option.label}
      isDisabled={option.isDisabled === true}
      className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-control px-3 py-1 text-text outline-none data-[focused]:bg-surface-hover data-[focused]:shadow-[inset_0_0_0_1px_var(--color-control-edge)] data-[disabled]:cursor-default data-[disabled]:text-muted desk:min-h-9"
    >
      {({ isSelected }) => (
        <>
          {option.line === undefined ? (
            option.label
          ) : (
            <span className="flex min-w-0 flex-col">
              <Text slot="label">{option.label}</Text>
              <Text slot="description" className="text-meta text-muted">
                {option.line}
              </Text>
            </span>
          )}
          {isSelected && <Checkmark size={16} aria-hidden="true" className="shrink-0 text-muted" />}
        </>
      )}
    </ListBoxItem>
  );
}

export interface SelectProps {
  label: string;
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
  autoFocus?: boolean;
  isRequired?: boolean;
  /** `inline` puts the label beside the field, `stacked` above it at the full width. */
  layout?: 'inline' | 'stacked';
  /** Beside the label, such as the levels a setting can be set at. */
  labelAside?: ReactNode;
  /** Lines under the field, read with it: what the choice means, where it comes from. */
  description?: ReactNode;
  /** Keeps the label for assistive technology only, where a row already names the choice. */
  labelHidden?: boolean;
  labelSize?: FieldLabelSize;
  /** Shown while nothing is chosen, such as "Choose a plate". */
  placeholder?: string;
}

/** A labelled single choice on React Aria, with the label beside the field or above it. */
export function Select({
  label,
  options,
  value,
  onChange,
  className = '',
  autoFocus = false,
  isRequired = false,
  layout = 'inline',
  labelAside,
  description,
  labelHidden = false,
  labelSize,
  placeholder,
}: SelectProps) {
  const fieldLabel = (
    <FieldLabel
      isRequired={isRequired}
      aside={labelAside}
      {...(labelSize === undefined ? {} : { labelSize })}
    >
      {label}
    </FieldLabel>
  );
  const wraps = options.find((option) => option.id === value)?.fieldText !== undefined;
  return (
    <AriaSelect
      autoFocus={autoFocus}
      isRequired={isRequired}
      selectedKey={value}
      {...(placeholder === undefined ? {} : { placeholder })}
      onSelectionChange={(key: Key | null) => {
        if (key !== null) onChange(String(key));
      }}
      className={`flex ${layout === 'inline' ? 'items-center gap-2' : 'flex-col items-stretch gap-1.5'} ${className}`}
    >
      {labelHidden ? <span className="sr-only">{fieldLabel}</span> : fieldLabel}
      <Button className="field inline-flex min-h-11 min-w-40 cursor-pointer items-center justify-between gap-3 px-3 text-text outline-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 desk:min-h-10">
        <SelectValue className={wraps ? 'min-w-0 break-words py-1.5 text-left' : 'truncate'}>
          {({ selectedText, isPlaceholder, defaultChildren }) =>
            isPlaceholder ? defaultChildren : selectedText
          }
        </SelectValue>
        <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-muted" />
      </Button>
      {description !== undefined && (
        <Text slot="description" className="flex max-w-prose flex-col gap-0.5 text-meta text-muted">
          {description}
        </Text>
      )}
      <Popover className="surface min-w-(--trigger-width) overflow-auto p-1 shadow-surface">
        <ListBox className="outline-none">
          {options.some((option) => option.section !== undefined)
            ? // Two sections can have no name, so the first option tells them apart.
              sectionsOf(options).map((section) => (
                <ListBoxSection key={section.options[0]?.id} className="flex flex-col">
                  {section.name !== '' && (
                    <Header className="px-3 pt-2 pb-1 font-medium text-meta text-muted">
                      {section.name}
                    </Header>
                  )}
                  {section.options.map((option) => (
                    <Option key={option.id} option={option} />
                  ))}
                </ListBoxSection>
              ))
            : options.map((option) => <Option key={option.id} option={option} />)}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
