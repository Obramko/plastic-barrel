import { Erase } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { Button } from '../../ui/Button.tsx';

/** How many digits a typed kiosk code has. */
export const CODE_LENGTH = 8;

export interface KeypadProps {
  /** The digits typed so far. */
  value: string;
  onChange: (value: string) => void;
  /** The code was refused: the boxes turn red until the next digit. */
  invalid: boolean;
  isDisabled?: boolean;
}

/**
 * Eight boxes in two groups of four and a keypad for a screen with no keyboard (kiosk design,
 * section 3): 1 to 9, then 0 and Delete. The keys are sized for a finger at the kiosk's size.
 */
export function Keypad({ value, onChange, invalid, isDisabled = false }: KeypadProps) {
  const { t } = useLingui();
  const press = (digit: string) => {
    if (value.length < CODE_LENGTH) onChange(value + digit);
  };
  const box = (index: number) => {
    const digit = value[index] ?? '';
    const current = index === value.length && !invalid;
    const edge = invalid ? 'border-err' : current ? 'border-brass-hi' : 'border-control-edge';
    return (
      <span
        key={index}
        className={`flex h-14 w-10 items-center justify-center rounded-control border-2 bg-field mono text-heading ${edge}`}
      >
        {digit}
      </span>
    );
  };
  return (
    <div className="flex flex-col items-center gap-4">
      <output
        aria-label={t`Code typed so far`}
        className="flex items-center gap-2"
        data-invalid={invalid || undefined}
      >
        <span className="flex gap-2">{[0, 1, 2, 3].map(box)}</span>
        <span className="w-2" />
        <span className="flex gap-2">{[4, 5, 6, 7].map(box)}</span>
      </output>
      <div className="grid grid-cols-3 gap-3">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
          <Button
            key={digit}
            onPress={() => press(digit)}
            isDisabled={isDisabled}
            className="min-h-12 w-19 mono text-heading"
          >
            {digit}
          </Button>
        ))}
        <Button
          onPress={() => press('0')}
          isDisabled={isDisabled}
          className="col-start-2 min-h-12 w-19 mono text-heading"
        >
          0
        </Button>
        <Button
          aria-label={t({ context: 'keypad', message: 'Delete' })}
          onPress={() => onChange(value.slice(0, -1))}
          isDisabled={isDisabled || value.length === 0}
          className="min-h-12 w-19"
        >
          <Erase size={20} aria-hidden />
        </Button>
      </div>
    </div>
  );
}
