import { type ReactNode, useId } from 'react';

export interface FieldGroupProps {
  /** The name of the group, read before each field in it. */
  legend: string;
  /** What the fields mean together, read with the group. */
  description?: string;
  children: ReactNode;
}

/** Fields that make one setting together, such as both ends of a range, under one name. */
export function FieldGroup({ legend, description, children }: FieldGroupProps) {
  const descriptionId = useId();
  return (
    <fieldset
      {...(description === undefined ? {} : { 'aria-describedby': descriptionId })}
      className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
    >
      <legend className="mb-1 p-0 font-medium text-text">{legend}</legend>
      {description !== undefined && (
        <p id={descriptionId} className="m-0 max-w-prose text-meta text-muted">
          {description}
        </p>
      )}
      {children}
    </fieldset>
  );
}
