import type { ReactNode, Ref } from 'react';
import { Button as AriaButton, type ButtonProps as AriaButtonProps } from 'react-aria-components';

const VARIANTS = {
  /** The one main action of a view. */
  brass:
    'bg-linear-to-b from-brass-hi to-brass-lo text-on-brass shadow-brass hover:from-brass-hover-hi hover:to-brass-hover-lo',
  /** Lets a waiting machine go on: Resume, and nothing else. */
  go: 'bg-done text-on-done hover:bg-done/85',
  plain: 'border border-control-edge bg-transparent text-text hover:bg-surface-hover',
  quiet: 'bg-transparent text-muted hover:text-text',
  /** Confirms deleting or revoking something. */
  danger: 'border border-err/60 bg-transparent text-err hover:bg-surface-hover',
  /** Halts a machine: the one button meant to be found at a glance, whatever else the page holds. */
  alarm: 'bg-err text-on-err font-semibold hover:bg-err/85',
  /** Starts deleting something from a list; quiet until hovered, so a column of them stays calm. */
  quietDanger: 'bg-transparent text-muted hover:text-err',
} as const;

const SIZES = {
  md: 'min-h-11 px-4 text-body',
  /** The main action on a phone. */
  lg: 'min-h-13 px-5 text-label',
  /** A square button holding only an icon; it needs an `aria-label`. */
  icon: 'size-11 shrink-0 px-0',
  /** The same on a kiosk or beside `lg` buttons. */
  iconLg: 'size-13 shrink-0 px-0',
} as const;

export interface ButtonProps extends Omit<AriaButtonProps, 'className' | 'children'> {
  variant?: keyof typeof VARIANTS;
  size?: keyof typeof SIZES;
  children?: ReactNode;
  /** The button element, for moving focus to it. */
  ref?: Ref<HTMLButtonElement>;
  /** Layout only, such as width or alignment; looks come from `variant` and `size`. */
  className?: string;
}

const BASE =
  'inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-control font-medium outline-brass-hi data-[disabled]:cursor-default data-[pending]:cursor-progress data-[disabled]:opacity-60 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2';

/**
 * The look of a button for something that is not one, such as a link that leaves the app. Links do
 * not get React Aria's focus attributes, so focus uses `focus-visible:` here.
 */
export function buttonClass(
  variant: keyof typeof VARIANTS = 'plain',
  size: keyof typeof SIZES = 'md',
) {
  return `${BASE} focus-visible:outline-2 focus-visible:outline-offset-2 no-underline ${SIZES[size]} ${VARIANTS[variant]}`;
}

function Spinner() {
  return (
    <svg
      data-spinner
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-4 shrink-0 animate-spin"
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.3"
        strokeWidth="2"
      />
      <path
        d="M8 2a6 6 0 0 1 6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** A button on React Aria. While `isPending` it shows a spinner and ignores presses. */
export function Button({
  variant = 'plain',
  size = 'md',
  className = '',
  children,
  ...props
}: ButtonProps) {
  return (
    <AriaButton {...props} className={`${BASE} ${SIZES[size]} ${VARIANTS[variant]} ${className}`}>
      {({ isPending }) => (
        <>
          {isPending && <Spinner />}
          {children}
        </>
      )}
    </AriaButton>
  );
}
