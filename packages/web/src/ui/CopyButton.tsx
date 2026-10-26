import { Checkmark, Copy } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { useEffect, useState } from 'react';
import { Button, type ButtonProps } from './Button.tsx';

export interface CopyButtonProps extends Omit<ButtonProps, 'onPress' | 'children'> {
  /** What goes to the clipboard. */
  text: string;
  /** The button text; "Copy" when left out. */
  label?: string;
}

/** Copies a text and says "Copied" for a moment; says so when the browser refuses. */
export function CopyButton({ text, label, ...props }: CopyButtonProps) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  return (
    <Button
      {...props}
      onPress={async () => {
        try {
          // The clipboard is missing outside secure contexts, such as plain HTTP on a LAN address.
          await navigator.clipboard.writeText(text);
          setState('copied');
        } catch {
          setState('failed');
        }
      }}
    >
      {state === 'copied' ? (
        <Checkmark size={16} aria-hidden="true" />
      ) : (
        <Copy size={16} aria-hidden="true" />
      )}
      {state === 'copied' ? (
        <Trans>Copied</Trans>
      ) : state === 'failed' ? (
        <Trans>Copy it by hand</Trans>
      ) : (
        (label ?? <Trans>Copy</Trans>)
      )}
    </Button>
  );
}
