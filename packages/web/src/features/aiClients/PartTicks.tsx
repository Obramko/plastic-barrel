import { useId } from 'react';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { usePartTexts } from './parts.ts';
import type { Part } from './queries.ts';

export interface PartTicksProps {
  /** The parts the person may let a client see, in the order they are shown. */
  offered: Part[];
  chosen: Part[];
  onChange: (chosen: Part[]) => void;
}

/**
 * A tick for each part of the farm an AI client may see. Customers go with the orders they belong
 * to: without Orders the tick is off and cannot be set.
 */
export function PartTicks({ offered, chosen, onChange }: PartTicksProps) {
  const texts = usePartTexts();
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      {offered.map((part) => (
        <Checkbox
          key={part}
          isSelected={chosen.includes(part)}
          isDisabled={part === 'customers' && !chosen.includes('orders')}
          aria-describedby={`${id}-${part}`}
          onChange={(on) =>
            onChange(
              offered.filter((one) =>
                one === part
                  ? on
                  : chosen.includes(one) && !(one === 'customers' && part === 'orders' && !on),
              ),
            )
          }
        >
          <span className="flex min-w-0 flex-col gap-0.5 py-1">
            <span className="font-medium">{texts[part].name}</span>
            <span id={`${id}-${part}`} className="text-meta text-muted">
              {texts[part].about}
            </span>
          </span>
        </Checkbox>
      ))}
    </div>
  );
}
