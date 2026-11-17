import { ArrowLeft, Cube, Search } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { Input, SearchField } from 'react-aria-components';
import { imageUrl } from '../../app/models.ts';
import type { Plate } from './queries.ts';

/** A signed count with a real minus sign: "+2", "−1". */
export function signed(delta: number): string {
  return delta > 0 ? `+${delta}` : delta < 0 ? `−${-delta}` : '0';
}

/** A part's picture, or a quiet cube mark when it has none. */
export function PartThumb({
  imageId,
  className = 'size-11',
}: {
  imageId: string | null;
  className?: string;
}) {
  return imageId === null ? (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-control border border-rule text-faint ${className}`}
    >
      <Cube size={20} />
    </span>
  ) : (
    <img
      src={imageUrl(imageId)}
      alt=""
      loading="lazy"
      className={`shrink-0 rounded-control border border-rule bg-surface object-contain ${className}`}
    />
  );
}

/**
 * A small rounded label, such as a colour of a part or a product a part goes into. A long label is
 * cut with an ellipsis, or with `wrap` goes on to more lines, for names that must stay whole.
 */
export function Chip({
  children,
  tone = 'plain',
  wrap = false,
}: {
  children: ReactNode;
  tone?: 'plain' | 'brass';
  wrap?: boolean;
}) {
  return (
    <span
      className={`inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-full border px-2.5 text-meta ${wrap ? 'break-words py-0.5 text-left' : 'truncate'} ${tone === 'brass' ? 'border-brass/40 bg-brass-tint text-brass-hi' : 'border-rule text-muted'}`}
    >
      {children}
    </span>
  );
}

/** The mark of a service plate (plain printing 9.3): it gives no parts. */
export function ServiceMark() {
  const { t } = useLingui();
  return <Chip>{t({ message: 'Service', context: 'a service plate' })}</Chip>;
}

/**
 * A round swatch of a colour; several hexes split it into slices, and no hex draws an empty ring.
 * Always beside a name: the swatch only repeats it.
 */
export function Swatch({
  hexes,
  className = 'size-3.5',
}: {
  hexes: readonly string[];
  className?: string;
}) {
  const background =
    hexes.length === 0
      ? 'transparent'
      : hexes.length === 1
        ? hexes[0]
        : `conic-gradient(${hexes
            .map(
              (hex, i) => `${hex} ${(i / hexes.length) * 100}% ${((i + 1) / hexes.length) * 100}%`,
            )
            .join(', ')})`;
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 rounded-full border border-control-edge ${className}`}
      style={{ background }}
    />
  );
}

/** A Spoolman filament's maker and material, "Furball · PLA"; the material alone without a maker. */
export function makerAndMaterial(filament: { vendor: string | null; material: string }): string {
  const maker = filament.vendor?.trim() ?? '';
  return maker === '' ? filament.material : `${maker} · ${filament.material}`;
}

/** Spoolman hexes come without `#`; the swatch needs it. */
export function hexOf(value: string | null): string | null {
  if (value === null || value === '') return null;
  return value.startsWith('#') ? value : `#${value}`;
}

/** The way back from a detail page to its list. */
export function BackLink({
  to,
  children,
}: {
  to: '/parts' | '/products' | '/plates' | '/orders' | '/stock';
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      className="inline-flex min-h-11 items-center gap-2 self-start text-muted no-underline hover:text-text"
    >
      <ArrowLeft size={16} aria-hidden="true" />
      {children}
    </Link>
  );
}

/** The loading or failed line of a list or a page that waits for the server. */
export function LoadState({ failed, children }: { failed: boolean; children: ReactNode }) {
  return (
    <p role={failed ? 'alert' : 'status'} className="m-0 text-muted">
      {failed ? <Trans>Could not load this. Reload the page.</Trans> : children}
    </p>
  );
}

export const TH = 'border-rule border-b px-3 py-2.5 text-left font-medium text-meta text-muted';
export const ROW = '[&:not(:last-child)>td]:border-rule [&:not(:last-child)>td]:border-b';

/** A search field whose placeholder repeats its name; the name is what a screen reader hears. */
export function SearchBox({
  label,
  value,
  onChange,
  className = '',
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <SearchField
      aria-label={label}
      value={value}
      onChange={onChange}
      className={`relative ${className}`}
    >
      <Search
        size={16}
        aria-hidden="true"
        className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-3 text-muted"
      />
      <Input
        placeholder={label}
        className="field min-h-11 w-full pr-3 pl-9 text-text outline-brass-hi placeholder:text-faint data-[focus-visible]:outline-2"
      />
    </SearchField>
  );
}

/** The three hassle levels by name (scheduler spec 17.3). */
export function useHassleOptions(): Array<{ id: Plate['hassle']; label: string }> {
  const { t } = useLingui();
  return [
    { id: 'calm', label: t`Calm` },
    { id: 'normal', label: t`Normal` },
    { id: 'hassle', label: t({ message: 'Hassle', context: 'hassle level' }) },
  ];
}
