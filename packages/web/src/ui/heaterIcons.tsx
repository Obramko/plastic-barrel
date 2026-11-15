import type { SVGProps } from 'react';

/**
 * Icons Carbon lacks, drawn on its 32-unit grid with its stroke weight so they sit among its icons
 * (style guide, Icons). Use them like a Carbon icon, by `size`. They are always hidden from
 * assistive technology: a word beside them or the label of their button names what they show.
 */
export interface DrawnIconProps extends Omit<SVGProps<SVGSVGElement>, 'width' | 'height'> {
  size?: number;
}

function Drawn({ size = 16, children, ...props }: DrawnIconProps) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinejoin="round"
      strokeLinecap="round"
      {...props}
    >
      {children}
    </svg>
  );
}

/** A printer's nozzle: the heat break, the heater block and the tip. */
export function NozzleIcon(props: DrawnIconProps) {
  return (
    <Drawn {...props}>
      <path d="M13 2v5M19 2v5" />
      <rect x="7" y="7" width="18" height="10" rx="1" />
      <path d="M11 17l3 7h4l3-7M16 24v4" />
    </Drawn>
  );
}

/** A heated bed: the plate with heat rising from it. */
export function HeatedBedIcon(props: DrawnIconProps) {
  return (
    <Drawn {...props}>
      <rect x="3" y="20" width="26" height="5" rx="1" />
      <path d="M10 16c-2-2.5 2-4.5 0-8M16 16c-2-2.5 2-4.5 0-8M22 16c-2-2.5 2-4.5 0-8" />
    </Drawn>
  );
}

/** A spool seen from the front, the filament leaving it at the bottom (owner, 2026-11-15). */
export function SpoolIcon(props: DrawnIconProps) {
  return (
    <Drawn {...props}>
      <circle cx="14" cy="14" r="11" />
      <circle cx="14" cy="14" r="6" strokeDasharray="2 2.7" />
      <circle cx="14" cy="14" r="2" />
      <path d="M14 25h15" />
    </Drawn>
  );
}
