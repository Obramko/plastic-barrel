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

/*
 * What a filament sensor says, as a spool (owner, 2026-12-22): full with its filament leaving it,
 * bare, bare with an exclamation mark, crossed out, dashed with a question mark. The shape tells the
 * states apart without the colour. `features/farm/FilamentMark.tsx` draws them everywhere.
 */

/** A full spool, the filament leaving it: the sensor sees filament. */
export function SpoolLoadedIcon(props: DrawnIconProps) {
  return (
    <Drawn {...props}>
      <circle cx="14" cy="15" r="8.5" strokeWidth="7" />
      <path d="M14 26.5h16" strokeWidth="3" />
    </Drawn>
  );
}

/** A bare spool: the sensor sees none. */
export function SpoolEmptyIcon(props: DrawnIconProps) {
  return (
    <Drawn {...props}>
      <circle cx="16" cy="16" r="12" />
      <circle cx="16" cy="16" r="3.5" />
    </Drawn>
  );
}

/** A bare spool and an exclamation mark: none, and the printer needs it. */
export function SpoolNeededIcon(props: DrawnIconProps) {
  return (
    <Drawn {...props}>
      <circle cx="12" cy="16" r="10.5" />
      <circle cx="12" cy="16" r="3" />
      <path d="M28.5 7v11" strokeWidth="3" />
      <path d="M28.5 24.4v.1" strokeWidth="3.6" />
    </Drawn>
  );
}

/** A spool crossed out: the sensor is switched off. */
export function SpoolOffIcon(props: DrawnIconProps) {
  return (
    <Drawn {...props}>
      <circle cx="16" cy="16" r="12" />
      <circle cx="16" cy="16" r="3.5" />
      <path d="M4 28L28 4" />
    </Drawn>
  );
}

/** A dashed spool and a question mark: what the sensor sees is not known. */
export function SpoolUnknownIcon(props: DrawnIconProps) {
  return (
    <Drawn {...props}>
      <circle cx="16" cy="16" r="12" strokeDasharray="3.4 4.1" />
      <path d="M13 13.4a3 3 0 1 1 4.4 2.7c-.9.5-1.4 1-1.4 2" />
      <path d="M16 21.4v.1" strokeWidth="2.6" />
    </Drawn>
  );
}
