import { type ReactNode, useId } from 'react';
import { InGroupContext } from './FieldLabel.tsx';

export interface FieldGroupProps {
  /** The name of the group, read before each field in it. */
  legend: string;
  /** What the fields mean together, read with the group. */
  description?: string;
  /** Beside the legend, such as the levels the setting can be set at. */
  legendAside?: ReactNode;
  children: ReactNode;
}

/** Fields that make one setting together, such as both ends of a range, under one name. */
export function FieldGroup({ legend, description, legendAside, children }: FieldGroupProps) {
  const descriptionId = useId();
  return (
    <fieldset
      {...(description === undefined ? {} : { 'aria-describedby': descriptionId })}
      className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
    >
      {/* With an aside, 2 px more under the legend keep the aside's tap area off what follows. */}
      <legend
        className={`${legendAside === undefined ? 'mb-1' : 'mb-1.5'} p-0 font-semibold text-heading text-text`}
      >
        {legendAside === undefined ? (
          legend
        ) : (
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1.5">
            {legend}
            {legendAside}
          </span>
        )}
      </legend>
      {description !== undefined && (
        <p id={descriptionId} className="m-0 max-w-prose text-meta text-muted">
          {description}
        </p>
      )}
      <InGroupContext.Provider value={true}>{children}</InGroupContext.Provider>
    </fieldset>
  );
}
