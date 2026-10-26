import { Button as AriaButton, type ButtonProps as AriaButtonProps } from 'react-aria-components';

const VARIANTS = {
  brass:
    'bg-linear-to-b from-brass-hi to-brass-lo text-on-brass shadow-brass hover:from-brass-hover-hi hover:to-brass-hover-lo',
  plain: 'bg-nested text-text shadow-raised hover:bg-nested-hover',
  quiet: 'bg-transparent text-muted hover:text-text',
  /** Deletes or revokes something. */
  danger: 'bg-nested text-err shadow-raised hover:bg-nested-hover',
} as const;

export interface ButtonProps extends Omit<AriaButtonProps, 'className'> {
  variant?: keyof typeof VARIANTS;
  className?: string;
}

/** A button on React Aria; `brass` is the one main action of a view. */
export function Button({ variant = 'plain', className = '', ...props }: ButtonProps) {
  return (
    <AriaButton
      {...props}
      className={`inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-nested px-4 font-medium outline-brass-hi data-[disabled]:cursor-default data-[pending]:cursor-progress data-[disabled]:opacity-60 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 ${VARIANTS[variant]} ${className}`}
    />
  );
}
