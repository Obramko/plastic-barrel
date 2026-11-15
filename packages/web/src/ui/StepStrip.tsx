import { Checkmark } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';

export interface StepStripProps {
  /** The steps' names, in order. */
  steps: readonly string[];
  /** The step under way, from 0. */
  current: number;
}

/**
 * Where a flow of steps in a dialog stands (style guide, "Steps in a dialog"): a numbered strip on
 * a computer, "Step 2 of 4" and a thin scale on a phone. The dialog holds the buttons.
 */
export function StepStrip({ steps, current }: StepStripProps) {
  const number = current + 1;
  const total = steps.length;
  return (
    <>
      <ol className="m-0 hidden list-none flex-wrap items-center gap-x-4 gap-y-2 p-0 desk:flex">
        {steps.map((name, index) => {
          const done = index < current;
          const now = index === current;
          return (
            <li
              key={name}
              className="flex items-center gap-1.5"
              {...(now ? { 'aria-current': 'step' as const } : {})}
            >
              <span
                aria-hidden="true"
                className={`inline-flex size-6 items-center justify-center rounded-full text-meta ${
                  now
                    ? 'bg-brass text-on-brass'
                    : done
                      ? 'border border-done text-done'
                      : 'border border-control-edge text-muted'
                }`}
              >
                {done ? <Checkmark size={14} /> : index + 1}
              </span>
              <span className={now ? 'font-semibold' : 'text-muted'}>{name}</span>
            </li>
          );
        })}
      </ol>
      <div className="flex flex-col gap-2 desk:hidden">
        <span className="text-muted">
          <Trans>
            Step {number} of {total}: {steps[current]}
          </Trans>
        </span>
        <div aria-hidden="true" className="flex gap-1">
          {steps.map((name, index) => (
            <span
              key={name}
              className={`h-1 flex-1 rounded-full ${index <= current ? 'bg-brass' : 'bg-field'}`}
            />
          ))}
        </div>
      </div>
    </>
  );
}
