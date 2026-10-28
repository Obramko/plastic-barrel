import { Add, Subtract } from '@carbon/icons-react';
import { type ReactNode, useId } from 'react';
import { NumberField as AriaNumberField, Button, Group, Input, Text } from 'react-aria-components';
import { FieldLabel } from './FieldLabel.tsx';

export interface NumberFieldProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
  minValue: number;
  maxValue: number;
  /** The names of the step buttons, such as "More rows" and "Fewer rows". */
  incrementLabel: string;
  decrementLabel: string;
  /** Lines under the field, read with it: what the number means, where it comes from. */
  description?: ReactNode;
  isRequired?: boolean;
}

const STEP =
  'inline-flex size-11 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-muted outline-brass-hi hover:text-text data-[disabled]:cursor-default data-[disabled]:opacity-40 data-[focus-visible]:outline-2';

/**
 * A whole number within limits, typed or stepped with 44 px buttons. A typed value out of range is
 * brought back into it when the field loses focus.
 */
export function NumberField({
  label,
  value,
  onChange,
  minValue,
  maxValue,
  incrementLabel,
  decrementLabel,
  description,
  isRequired = false,
}: NumberFieldProps) {
  // React Aria names a step button after the field as well ("More rows Rows"); its own name is enough.
  const incrementId = useId();
  const decrementId = useId();
  return (
    <AriaNumberField
      value={value}
      onChange={(next) => {
        if (!Number.isNaN(next)) onChange(next);
      }}
      minValue={minValue}
      maxValue={maxValue}
      step={1}
      isRequired={isRequired}
      formatOptions={{ maximumFractionDigits: 0 }}
      className="flex flex-col gap-1.5"
    >
      <FieldLabel isRequired={isRequired}>{label}</FieldLabel>
      <Group className="field inline-flex w-fit items-center outline-brass-hi data-[focus-within]:outline-2 data-[focus-within]:outline-offset-2">
        <Button slot="decrement" aria-labelledby={decrementId} className={STEP}>
          <span id={decrementId} className="sr-only">
            {decrementLabel}
          </span>
          <Subtract size={16} aria-hidden="true" />
        </Button>
        <Input className="mono min-h-11 w-12 border-0 bg-transparent px-0 text-center text-label text-text outline-none" />
        <Button slot="increment" aria-labelledby={incrementId} className={STEP}>
          <span id={incrementId} className="sr-only">
            {incrementLabel}
          </span>
          <Add size={16} aria-hidden="true" />
        </Button>
      </Group>
      {description !== undefined && (
        <Text slot="description" className="flex max-w-prose flex-col gap-0.5 text-meta text-muted">
          {description}
        </Text>
      )}
    </AriaNumberField>
  );
}
