import { Link as LinkIcon } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { colourWithEffect } from '@plastic-barrel/core';
import { type ReactNode, useState } from 'react';
import { Button } from '../../ui/Button.tsx';
import { makerAndMaterial, Swatch } from './bits.tsx';
import { useEffectName } from './effects.ts';
import { filamentHexes } from './LinkFilamentsDialog.tsx';
import type { ProfileLinkSuggestion, SpoolmanFilament } from './queries.ts';

export interface SuggestedLinksProps {
  suggestion: ProfileLinkSuggestion;
  filamentOf: (id: string) => SpoolmanFilament | undefined;
  /** Links the filaments to the profile; the page shows a refusal. */
  onLink: (filamentIds: string[]) => Promise<void>;
  /** The way to link other filaments, beside the button. */
  children: ReactNode;
}

/**
 * The links of the closest earlier profile, proposed for one that has none: what they are and one
 * button that links them all.
 */
export function SuggestedLinks({ suggestion, filamentOf, onLink, children }: SuggestedLinksProps) {
  const { t } = useLingui();
  const effectName = useEffectName();
  const [pending, setPending] = useState(false);
  const earlier = suggestion.from.name;
  const count = suggestion.filamentIds.length;

  async function link() {
    setPending(true);
    try {
      await onLink(suggestion.filamentIds);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 border-rule border-t pt-3">
      <span className="font-medium">
        <Trans>The same filaments as {earlier}?</Trans>
      </span>
      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
        {suggestion.filamentIds.map((id) => {
          const filament = filamentOf(id);
          return (
            <li key={id} className="inline-flex min-h-8 items-center gap-2">
              <Swatch hexes={filament === undefined ? [] : filamentHexes(filament)} />
              <span>{filament?.name ?? t`Filament ${id}`}</span>
              {filament !== undefined && (
                <span className="text-meta text-muted">
                  {colourWithEffect(
                    makerAndMaterial(filament),
                    filament.effect ? effectName(filament.effect) : null,
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button isPending={pending} onPress={() => void link()}>
          {!pending && <LinkIcon size={16} aria-hidden="true" />}
          {t({
            message: plural(count, { one: 'Link this filament', other: 'Link these # filaments' }),
          })}
        </Button>
        {children}
      </div>
    </div>
  );
}
