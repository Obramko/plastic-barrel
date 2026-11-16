import type { CarbonIconType } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { cornerLayout } from '@plastic-barrel/core';
import type { ReactNode } from 'react';

/** A screw on the bed picture: where it is, how its state looks, and what stands beside it. */
export interface ScrewMark {
  id: string;
  x: number;
  y: number;
  icon: CarbonIconType;
  /** The state's colour, such as `text-check`. */
  tone: string;
  /** Its name, state and numbers, beside the screw or in the list. */
  label: ReactNode;
}

export interface BedLimits {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface BedScrewsProps {
  marks: ScrewMark[];
  /** The bed's limits in mm; null draws the area around the screws. */
  bed: BedLimits | null;
  /** A smaller bed, for the kiosk's larger text. */
  compact?: boolean;
}

/** The area the screws stand in, with a margin, when the printer does not say where its bed is. */
function boundsOf(marks: ScrewMark[]): BedLimits {
  const xs = marks.map((mark) => mark.x);
  const ys = marks.map((mark) => mark.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const margin = Math.max(maxX - minX, maxY - minY, 1) * 0.15;
  return { minX: minX - margin, minY: minY - margin, maxX: maxX + margin, maxY: maxY + margin };
}

function share(value: number, min: number, max: number): number {
  return max > min ? Math.min(Math.max((value - min) / (max - min), 0), 1) : 0.5;
}

/** The bed outline as a person in front of the printer sees it, the back at the top. */
function BedBox({
  marks,
  bed,
  numbered,
}: {
  marks: ScrewMark[];
  bed: BedLimits;
  numbered: boolean;
}) {
  const width = Math.max(bed.maxX - bed.minX, 1);
  const height = Math.max(bed.maxY - bed.minY, 1);
  return (
    <div
      aria-hidden="true"
      className="relative w-full rounded-surface border border-control-edge bg-field"
      style={{ aspectRatio: `${width} / ${height}` }}
    >
      {marks.map((mark, index) => {
        const Icon = mark.icon;
        return (
          <span
            key={mark.id}
            className={`absolute flex size-9 -translate-x-1/2 translate-y-1/2 items-center justify-center rounded-full border-2 border-current bg-ground ${mark.tone}`}
            style={{
              left: `${share(mark.x, bed.minX, bed.maxX) * 100}%`,
              bottom: `${share(mark.y, bed.minY, bed.maxY) * 100}%`,
            }}
          >
            {numbered ? (
              <span className="mono font-medium text-text">{index + 1}</span>
            ) : (
              <Icon size={20} />
            )}
          </span>
        );
      })}
    </div>
  );
}

function Back() {
  return (
    <span className="text-center text-meta text-muted">
      <Trans context="the far side of a printer's bed">Back</Trans>
    </span>
  );
}

function Front() {
  return (
    <span className="text-center text-meta text-muted">
      <Trans>Front, where you stand</Trans>
    </span>
  );
}

/** The labels of the screws on one side of the bed, each at its screw's height. */
function SideLabels({
  marks,
  limits,
  left,
}: {
  marks: ScrewMark[];
  limits: BedLimits;
  left: boolean;
}) {
  return (
    <div className="relative">
      {marks.map((mark) => (
        <span
          key={mark.id}
          className={`absolute flex translate-y-1/2 flex-col gap-0.5 ${left ? 'right-0 items-end text-right' : 'left-0 items-start'}`}
          style={{ bottom: `${share(mark.y, limits.minY, limits.maxY) * 100}%` }}
        >
          {mark.label}
        </span>
      ))}
    </div>
  );
}

/**
 * The bed screws on a picture of the bed (bed screws 7.3). Four screws in the corners have their
 * labels beside them, left of the bed for the left ones and right of it for the right ones; on a
 * phone the back screws' labels stand above the bed and the front ones' below it. Any other bed
 * numbers its screws and lists them beside it, under it on a phone.
 */
export function BedScrews({ marks, bed, compact = false }: BedScrewsProps) {
  if (marks.length === 0) return null;
  const limits = bed ?? boundsOf(marks);
  if (!cornerLayout(marks, limits)) {
    return (
      <div className="flex flex-col gap-6 desk:flex-row desk:items-center">
        <div
          className={`flex w-full flex-col gap-1.5 self-center desk:shrink-0 ${compact ? 'max-w-48' : 'max-w-48 desk:max-w-64'}`}
        >
          <Back />
          <BedBox marks={marks} bed={limits} numbered />
          <Front />
        </div>
        <ol className="m-0 flex min-w-0 flex-1 list-none flex-col p-0">
          {marks.map((mark, index) => (
            <li
              key={mark.id}
              className="flex items-start gap-3 border-rule border-t py-3 first:border-t-0 first:pt-0"
            >
              <span className="mono flex size-7 shrink-0 items-center justify-center rounded-full border border-control-edge text-meta">
                {index + 1}
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">{mark.label}</span>
            </li>
          ))}
        </ol>
      </div>
    );
  }

  const midX = (limits.minX + limits.maxX) / 2;
  const midY = (limits.minY + limits.maxY) / 2;
  const side = (left: boolean) => marks.filter((mark) => mark.x < midX === left);
  const row = (back: boolean) =>
    marks.filter((mark) => mark.y >= midY === back).sort((a, b) => a.x - b.x);
  return (
    <>
      <div
        className={`hidden gap-x-4 gap-y-1.5 desk:grid ${compact ? 'grid-cols-[1fr_12rem_1fr]' : 'grid-cols-[1fr_16rem_1fr]'}`}
      >
        <span />
        <Back />
        <span />
        <SideLabels marks={side(true)} limits={limits} left />
        <BedBox marks={marks} bed={limits} numbered={false} />
        <SideLabels marks={side(false)} limits={limits} left={false} />
        <span />
        <Front />
        <span />
      </div>
      <div className="flex flex-col gap-3 desk:hidden">
        <div className="grid grid-cols-2 gap-3">
          {row(true).map((mark) => (
            <span key={mark.id} className="flex flex-col gap-0.5">
              {mark.label}
            </span>
          ))}
        </div>
        <div
          className={`mx-auto flex w-full flex-col gap-1.5 ${compact ? 'max-w-40' : 'max-w-48'}`}
        >
          <Back />
          <BedBox marks={marks} bed={limits} numbered={false} />
          <Front />
        </div>
        <div className="grid grid-cols-2 gap-3">
          {row(false).map((mark) => (
            <span key={mark.id} className="flex flex-col gap-0.5">
              {mark.label}
            </span>
          ))}
        </div>
      </div>
    </>
  );
}
