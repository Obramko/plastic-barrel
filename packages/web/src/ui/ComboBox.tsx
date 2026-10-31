import { Checkmark, ChevronDown } from '@carbon/icons-react';
import type { ReactNode } from 'react';
import {
  ComboBox as AriaComboBox,
  Button,
  FieldError,
  Header,
  Input,
  type Key,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Popover,
  Text,
} from 'react-aria-components';
import { FieldLabel } from './FieldLabel.tsx';

export interface ComboBoxOption {
  id: string;
  /** What the list shows and what the field takes. */
  label: string;
}

export interface ComboBoxProps {
  label: string;
  /** The text in the field: a name from the list, or one typed. */
  value: string;
  onChange: (value: string) => void;
  options: readonly ComboBoxOption[];
  /** A heading over the options, saying where they come from. */
  optionsLabel?: string;
  /** A line under the options in the open list, such as how to enter what is not listed. */
  footer?: string;
  /** A hint under the field. */
  description?: ReactNode;
  /** Why the value is refused, shown under the field; the field is marked invalid. */
  errorMessage?: string | null | undefined;
  isRequired?: boolean;
  /** Names the field's values in the mono face, as pin and macro names are. */
  mono?: boolean;
  placeholder?: string;
}

/**
 * A text field with a list of usual values under it. A name that is not in the list can be typed
 * and is kept as it is: the list helps, it does not limit.
 */
export function ComboBox({
  label,
  value,
  onChange,
  options,
  optionsLabel,
  footer,
  description,
  errorMessage,
  isRequired = false,
  mono = false,
  placeholder,
}: ComboBoxProps) {
  const refused = errorMessage !== undefined && errorMessage !== null;
  return (
    <AriaComboBox
      allowsCustomValue
      menuTrigger="focus"
      inputValue={value}
      onInputChange={onChange}
      // The field holds the text; a pick only fills it in.
      onSelectionChange={(key: Key | null) => {
        const picked = options.find((option) => option.id === key);
        if (picked !== undefined) onChange(picked.label);
      }}
      // A dialog's form must not be blocked by the browser's own checks on this field.
      validationBehavior="aria"
      isInvalid={refused}
      isRequired={isRequired}
      className="flex flex-col gap-1.5"
    >
      <FieldLabel isRequired={isRequired}>{label}</FieldLabel>
      <div className="field flex w-full items-center outline-brass-hi has-[input[aria-invalid=true]]:border-err has-[input[data-focus-visible]]:outline-2 has-[input[data-focus-visible]]:outline-offset-2">
        <Input
          {...(placeholder === undefined ? {} : { placeholder })}
          spellCheck={false}
          autoComplete="off"
          className={`min-h-11 min-w-0 grow border-0 bg-transparent px-3 text-label text-text outline-none placeholder:text-faint desk:text-body ${mono ? 'mono' : ''}`}
        />
        <Button className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-muted outline-brass-hi hover:text-text data-[focus-visible]:outline-2">
          <ChevronDown size={16} aria-hidden="true" />
        </Button>
      </div>
      {description !== undefined && (
        <Text slot="description" className="max-w-prose text-meta text-muted">
          {description}
        </Text>
      )}
      <FieldError className="max-w-prose text-meta text-err">
        {refused ? errorMessage : undefined}
      </FieldError>
      <Popover className="surface max-h-80 min-w-(--trigger-width) overflow-auto p-1 shadow-surface">
        <ListBox className="outline-none">
          <ListBoxSection>
            {optionsLabel !== undefined && (
              <Header className="px-3 py-1.5 text-meta text-muted">{optionsLabel}</Header>
            )}
            {options.map((option) => (
              <ListBoxItem
                key={option.id}
                id={option.id}
                textValue={option.label}
                className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-control px-3 text-text outline-none data-[focused]:bg-surface-hover data-[focused]:shadow-[inset_0_0_0_1px_var(--color-control-edge)] desk:min-h-9 ${mono ? 'mono' : ''}`}
              >
                {({ isSelected }) => (
                  <>
                    {option.label}
                    {isSelected && (
                      <Checkmark size={16} aria-hidden="true" className="text-muted" />
                    )}
                  </>
                )}
              </ListBoxItem>
            ))}
          </ListBoxSection>
        </ListBox>
        {footer !== undefined && (
          <p className="m-0 border-rule border-t px-3 py-2 text-meta text-muted">{footer}</p>
        )}
      </Popover>
    </AriaComboBox>
  );
}
