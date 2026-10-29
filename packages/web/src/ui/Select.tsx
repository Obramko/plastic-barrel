import { Checkmark, ChevronDown } from '@carbon/icons-react';
import {
  Select as AriaSelect,
  Button,
  type Key,
  ListBox,
  ListBoxItem,
  Popover,
  SelectValue,
} from 'react-aria-components';
import { FieldLabel } from './FieldLabel.tsx';

export interface SelectOption {
  id: string;
  label: string;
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
}: SelectProps) {
  return (
    <AriaSelect
      autoFocus={autoFocus}
      isRequired={isRequired}
      selectedKey={value}
      onSelectionChange={(key: Key | null) => {
        if (key !== null) onChange(String(key));
      }}
      className={`flex ${layout === 'inline' ? 'items-center gap-2' : 'flex-col items-stretch gap-1.5'} ${className}`}
    >
      <FieldLabel isRequired={isRequired}>{label}</FieldLabel>
      <Button className="field inline-flex min-h-11 min-w-40 cursor-pointer items-center justify-between gap-3 px-3 text-text outline-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 desk:min-h-10">
        <SelectValue className="truncate" />
        <ChevronDown size={16} aria-hidden="true" className="text-muted" />
      </Button>
      <Popover className="surface min-w-(--trigger-width) overflow-auto p-1 shadow-surface">
        <ListBox className="outline-none">
          {options.map((option) => (
            <ListBoxItem
              key={option.id}
              id={option.id}
              textValue={option.label}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-control px-3 text-text outline-none data-[focused]:bg-surface-hover data-[focused]:shadow-[inset_0_0_0_1px_var(--color-control-edge)] desk:min-h-9"
            >
              {({ isSelected }) => (
                <>
                  {option.label}
                  {isSelected && <Checkmark size={16} aria-hidden="true" className="text-muted" />}
                </>
              )}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
