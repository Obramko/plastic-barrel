import { Information } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import type { PrinterView } from '../../app/api.ts';
import type { ControlActionName, ControlView, useControlRequest } from './queries.ts';
import { useRefusalText } from './refusals.ts';

export type Request = ReturnType<typeof useControlRequest>;

export interface BlockProps {
  printer: PrinterView;
  control: ControlView;
  request: Request;
  /** On a kiosk: dialogs with large buttons (kiosk design, section 8). */
  kiosk: boolean;
}

/** Why a control is greyed, under it (printer control spec 12.4). */
export function Refused({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-start gap-1.5 text-meta text-muted">
      <Information size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </span>
  );
}

/** A refusal line for an action, when it has one of its own. */
export function useRefusal(control: ControlView) {
  const text = useRefusalText();
  return (action: ControlActionName) => text(action, control.actions[action]);
}

/** A number with a fixed count of decimals in the app language, such as "0,025". */
export function useFixed() {
  const { i18n } = useLingui();
  return (value: number, digits: number) =>
    i18n.number(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
