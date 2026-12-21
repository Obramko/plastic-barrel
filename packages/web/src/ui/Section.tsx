import { type ReactNode, useId } from 'react';

export interface SectionProps {
  title: ReactNode;
  /** Beside the heading, such as a count or one action. */
  aside?: ReactNode;
  children: ReactNode;
  /** A hairline above the heading; leave it out for the first section under the page header. */
  divider?: boolean;
  /** Names the region for a screen reader only, where the page around it already says what it is. */
  titleHidden?: boolean;
  className?: string;
}

/** A part of a page: a heading and a rule, no box. The heading names the region. */
export function Section({
  title,
  aside,
  children,
  divider = true,
  titleHidden = false,
  className = '',
}: SectionProps) {
  const titleId = useId();
  const heading = (
    <h2 id={titleId} className={`m-0 font-semibold text-heading ${titleHidden ? 'sr-only' : ''}`}>
      {title}
    </h2>
  );
  return (
    <section
      aria-labelledby={titleId}
      className={`flex min-w-0 flex-col gap-4 ${divider ? 'border-rule border-t pt-6' : ''} ${className}`}
    >
      {titleHidden && aside === undefined ? (
        heading
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {heading}
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}
