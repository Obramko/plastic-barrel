import { Close } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { Button } from '../../ui/Button.tsx';
import { makerAndMaterial, Swatch } from './bits.tsx';
import { filamentHexes } from './LinkFilamentsDialog.tsx';
import type { SpoolmanFilament } from './queries.ts';

/** A linked filament: its swatch and name, with a way to unlink it for someone who may map. */
export function FilamentChip({
  filament,
  name,
  onUnlink,
}: {
  filament: SpoolmanFilament | undefined;
  name: string;
  onUnlink?: (() => void) | undefined;
}) {
  const { t } = useLingui();
  return (
    <span className="inline-flex min-h-11 items-center gap-2 rounded-full border border-rule pl-3">
      <Swatch hexes={filament === undefined ? [] : filamentHexes(filament)} />
      <span>{name}</span>
      {filament !== undefined && (
        <span className="text-meta text-muted">{makerAndMaterial(filament)}</span>
      )}
      {onUnlink !== undefined ? (
        <Button variant="quiet" size="icon" aria-label={t`Unlink ${name}`} onPress={onUnlink}>
          <Close size={14} aria-hidden="true" />
        </Button>
      ) : (
        <span className="w-3" />
      )}
    </span>
  );
}

/** One entry of a section of the Filaments page: a named colour, an effect or a profile. */
export function Card({ children }: { children: ReactNode }) {
  return <article className="surface flex min-w-0 flex-col gap-3 p-4">{children}</article>;
}
