import { Trans } from '@lingui/react/macro';
import { useId } from 'react';
import { Checkbox, type CheckboxProps } from '../../ui/Checkbox.tsx';

/** The tick of a plate whose file repeats it: its code takes the parts off the bed. */
export function ClearsItselfTick(
  props: Pick<CheckboxProps, 'isSelected' | 'isDisabled' | 'onChange'>,
) {
  const hintId = useId();
  return (
    <div className="flex flex-col gap-1">
      <Checkbox {...props} aria-describedby={hintId}>
        <Trans>The code clears the plate itself</Trans>
      </Checkbox>
      <p id={hintId} className="m-0 max-w-prose text-meta text-muted">
        <Trans>
          After the print the farm starts the next one with nobody there. When it is off, the plate
          waits for a person.
        </Trans>
      </p>
    </div>
  );
}
