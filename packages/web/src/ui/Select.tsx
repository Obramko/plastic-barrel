import { ChevronDown } from '@carbon/icons-react';
import {
  Select as AriaSelect,
  Button,
  type Key,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  SelectValue,
} from 'react-aria-components';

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
}

/** A labelled single choice on React Aria, with the label beside the field. */
export function Select({ label, options, value, onChange, className = '' }: SelectProps) {
  return (
    <AriaSelect
      selectedKey={value}
      onSelectionChange={(key: Key | null) => {
        if (key !== null) onChange(String(key));
      }}
      className={`flex items-center gap-2 ${className}`}
    >
      <Label className="text-muted">{label}</Label>
      <Button className="well inline-flex min-h-11 min-w-40 cursor-pointer items-center justify-between gap-3 border-0 px-3 text-text outline-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 desk:min-h-10">
        <SelectValue className="truncate" />
        <ChevronDown size={16} aria-hidden="true" className="text-muted" />
      </Button>
      <Popover className="nested min-w-(--trigger-width) overflow-auto p-1">
        <ListBox className="outline-none">
          {options.map((option) => (
            <ListBoxItem
              key={option.id}
              id={option.id}
              className="flex min-h-11 cursor-pointer items-center rounded-well px-3 text-text outline-none data-[focused]:bg-nested-hover data-[selected]:text-brass-hi desk:min-h-9"
            >
              {option.label}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
