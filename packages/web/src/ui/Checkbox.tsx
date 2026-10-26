import { Checkmark, Subtract } from '@carbon/icons-react';
import type { ReactNode } from 'react';
import {
  Checkbox as AriaCheckbox,
  type CheckboxProps as AriaCheckboxProps,
} from 'react-aria-components';

export interface CheckboxProps extends Omit<AriaCheckboxProps, 'className' | 'children'> {
  /** A visible label; without one, pass `aria-label`. */
  children?: ReactNode;
  className?: string;
}

/** A checkbox on React Aria with a 44 px hit area around an 18 px box with a 3:1 edge. */
export function Checkbox({ children, className = '', ...props }: CheckboxProps) {
  return (
    <AriaCheckbox
      {...props}
      className={`group inline-flex min-h-11 min-w-11 cursor-pointer items-center gap-2.5 outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60 ${className}`}
    >
      {({ isSelected, isIndeterminate }) => (
        <>
          <span
            aria-hidden="true"
            className="field inline-flex size-[1.125rem] shrink-0 items-center justify-center rounded-[0.25rem] text-on-brass group-data-[selected]:border-brass group-data-[indeterminate]:border-brass group-data-[selected]:bg-brass group-data-[indeterminate]:bg-brass group-data-[focus-visible]:outline-2 group-data-[focus-visible]:outline-brass-hi group-data-[focus-visible]:outline-offset-2"
          >
            {isIndeterminate ? <Subtract size={14} /> : isSelected ? <Checkmark size={14} /> : null}
          </span>
          {children}
        </>
      )}
    </AriaCheckbox>
  );
}
