import type { ReactNode } from 'react';
import { Switch as AriaSwitch, type SwitchProps as AriaSwitchProps } from 'react-aria-components';

export interface SwitchProps extends Omit<AriaSwitchProps, 'className' | 'children'> {
  /** The visible label beside the switch. */
  children: ReactNode;
  className?: string;
}

/** An on/off switch on React Aria with a 44 px hit area; brass when on. */
export function Switch({ children, className = '', ...props }: SwitchProps) {
  return (
    <AriaSwitch
      {...props}
      className={`group inline-flex min-h-11 cursor-pointer items-center gap-3 font-medium outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60 ${className}`}
    >
      <span
        aria-hidden="true"
        className="field relative inline-flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 group-data-[selected]:border-brass group-data-[selected]:bg-brass group-data-[focus-visible]:outline-2 group-data-[focus-visible]:outline-brass-hi group-data-[focus-visible]:outline-offset-2"
      >
        <span className="size-4.5 rounded-full bg-muted transition-transform group-data-[selected]:translate-x-4 group-data-[selected]:bg-on-brass motion-reduce:transition-none" />
      </span>
      {children}
    </AriaSwitch>
  );
}
