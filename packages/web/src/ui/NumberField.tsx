import { Add, Subtract } from '@carbon/icons-react';
import { type ReactNode, useId } from 'react';
import { NumberField as AriaNumberField, Button, Group, Input, Text } from 'react-aria-components';
import { FieldLabel, type FieldLabelSize } from './FieldLabel.tsx';

interface CommonProps {
  label: string;
  minValue: number;
  maxValue: number;
  /** The names of the step buttons, such as "More rows" and "Fewer rows". */
  incrementLabel: string;
  decrementLabel: string;
  /** Lines under the field, read with it: what the number means, where it comes from. */
  description?: ReactNode;
  isRequired?: boolean;
  /** Beside the label, such as the levels a setting can be set at. */
  labelAside?: ReactNode;
  /** The size of one step and the finest value typed in; 1 (whole numbers) by default, 0.01 for hundredths. */
  step?: number;
  labelSize?: FieldLabelSize;
  /** Keeps the label for assistive technology only, where a row already names the number. */
  labelHidden?: boolean;
  /** Greys the field, such as while the thing it sets refuses changes; say why nearby. */
  isDisabled?: boolean;
  /** Focuses the field when it appears and selects its number, so what a person types replaces it. */
  autoFocus?: boolean;
}

/** Always holds a number. */
interface FilledProps extends CommonProps {
  value: number;
  onChange: (value: number) => void;
  placeholder?: undefined;
}

/** May be left empty (null), for a value that is inherited until it is set. */
interface EmptiableProps extends CommonProps {
  value: number | null;
  onChange: (value: number | null) => void;
  /** Shown while the field is empty, such as the inherited value. */
  placeholder: string;
}

export type NumberFieldProps = FilledProps | EmptiableProps;

const STEP =
  'inline-flex size-11 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-muted outline-brass-hi hover:text-text data-[disabled]:cursor-default data-[disabled]:opacity-40 data-[focus-visible]:outline-2';

/**
 * How wide the typed number is: wide enough for the largest value with its group separators, so
 * "30,000" or "1 048 576" is never cut.
 */
function inputWidth(maxValue: number, step: number): string {
  const digits = String(Math.trunc(Math.abs(maxValue))).length + fractionDigits(step);
  if (digits <= 4) return 'w-12';
  if (digits <= 6) return 'w-20';
  return 'w-28';
}

/** How many decimals a step needs: 0 for 1, 2 for 0.01. */
function fractionDigits(step: number): number {
  return (String(step).split('.')[1] ?? '').length;
}

/**
 * A number within limits (whole unless `step` says otherwise), typed or stepped with 44 px buttons. A typed value out of range is
 * brought back into it when the field loses focus. With a `placeholder` the field may be emptied,
 * which hands over null.
 */
export function NumberField(props: NumberFieldProps) {
  const {
    label,
    value,
    minValue,
    maxValue,
    incrementLabel,
    decrementLabel,
    description,
    isRequired = false,
    labelAside,
    step = 1,
    labelHidden = false,
    isDisabled = false,
    autoFocus = false,
  } = props;
  // React Aria names a step button after the field as well ("More rows Rows"); its own name is enough.
  const incrementId = useId();
  const decrementId = useId();
  const fieldLabel = (
    <FieldLabel
      isRequired={isRequired}
      aside={labelAside}
      {...(props.labelSize === undefined ? {} : { labelSize: props.labelSize })}
    >
      {label}
    </FieldLabel>
  );
  return (
    <AriaNumberField
      value={value ?? Number.NaN}
      onChange={(next) => {
        if (!Number.isNaN(next)) props.onChange(next);
        else if (props.placeholder !== undefined) props.onChange(null);
      }}
      minValue={minValue}
      maxValue={maxValue}
      step={step}
      isRequired={isRequired}
      isDisabled={isDisabled}
      autoFocus={autoFocus}
      formatOptions={{ maximumFractionDigits: fractionDigits(step) }}
      className="flex flex-col gap-1.5"
    >
      {labelHidden ? <span className="sr-only">{fieldLabel}</span> : fieldLabel}
      <Group className="field inline-flex w-fit items-center outline-brass-hi data-[focus-within]:outline-2 data-[focus-within]:outline-offset-2">
        <Button slot="decrement" aria-labelledby={decrementId} className={STEP}>
          <span id={decrementId} className="sr-only">
            {decrementLabel}
          </span>
          <Subtract size={16} aria-hidden="true" />
        </Button>
        <Input
          {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })}
          {...(autoFocus ? { onFocus: (event) => event.currentTarget.select() } : {})}
          className={`mono min-h-11 ${inputWidth(maxValue, step)} border-0 bg-transparent px-0 text-center text-label text-text outline-none placeholder:text-faint placeholder:italic`}
        />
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
