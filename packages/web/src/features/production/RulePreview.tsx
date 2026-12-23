import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { ApiError, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { CorrectedMark, type GramsLeft, isCorrected } from '../spools/SpoolGrams.tsx';
import { hexOf, makerAndMaterial, Swatch } from './bits.tsx';
import {
  type ColourRule,
  type NamedColour,
  type RulePreview as Preview,
  spoolmanFilamentsQuery,
} from './queries.ts';

/** Filaments the preview lists before it folds the rest into a count. */
const SHOWN = 8;

export interface RulePreviewProps {
  /** The rule as it stands, or null while it misses a material or a value. */
  rule: ColourRule | null;
  /** The colour distance the person set, sent only after they moved it. */
  deltaE: number | undefined;
  /** The order being changed: its own colour distance applies. */
  orderId: string | undefined;
  named: readonly NamedColour[];
}

/** The grams left on these spools together; one of unknown weight adds nothing. */
function gramsOf(spools: readonly GramsLeft[]): number {
  return spools.reduce((sum, spool) => sum + (spool.remainingG ?? 0), 0);
}

/**
 * What a colour rule accepts before it is saved (spec 2.6): the farm's Spoolman filaments it takes,
 * with their spools on hand. Says so when Spoolman is down, refuses the farm's login, or is missing.
 */
export function RulePreview({ rule, deltaE, orderId, named }: RulePreviewProps) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const titleId = useId();
  const body =
    rule === null
      ? null
      : {
          materials: rule.materials ?? null,
          mode: rule.mode,
          values: rule.values,
          effects: rule.effects ?? null,
          ...(deltaE === undefined ? {} : { deltaE }),
          ...(orderId === undefined ? {} : { orderId }),
        };
  const spoolman = useQuery(spoolmanFilamentsQuery(api));
  const preview = useQuery({
    queryKey: ['rule-preview', body],
    enabled: body !== null,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<Preview> => {
      const { data, response } = await api.POST('/api/colour-rules/preview', {
        body: body ?? { mode: 'any', values: [] },
      });
      if (data === undefined) throw new ApiError('POST /api/colour-rules/preview', response.status);
      return data;
    },
  });

  const valueName = (value: string | null): string | null => {
    if (value === null || rule?.mode === 'filament') return null;
    if (rule?.mode === 'named') return named.find((colour) => colour.id === value)?.name ?? null;
    return value;
  };

  const data = body === null ? undefined : preview.data;
  const rows =
    data?.groups.flatMap((group) =>
      group.filaments.map((filament) => {
        const known = spoolman.data?.filaments.find((candidate) => candidate.id === filament.id);
        return {
          ...filament,
          group: valueName(group.value),
          detail: known === undefined ? null : makerAndMaterial(known),
        };
      }),
    ) ?? [];
  const all = rows.flatMap((row) => row.spools);
  const grams = gramsOf(all);
  const corrected = (some: typeof all) => {
    if (!some.some(isCorrected)) return null;
    const counted = i18n.number(
      Math.round(some.reduce((sum, spool) => sum + (spool.spoolmanG ?? spool.remainingG ?? 0), 0)),
    );
    return (
      <CorrectedMark
        text={t`Corrected for the printers the spools were on. Spoolman has ${counted} g.`}
      />
    );
  };
  const summary = [
    t({ message: plural(rows.length, { one: '# filament', other: '# filaments' }) }),
    t({ message: plural(all.length, { one: '# spool', other: '# spools' }) }),
    ...(grams > 0 ? [t`${i18n.number(Math.round(grams))} g on hand`] : []),
  ].join(', ');

  return (
    <div className="flex flex-col gap-3">
      {data?.spoolman === 'unavailable' && (
        <Alert tone="warning">
          <strong className="block">
            <Trans>Spoolman cannot be reached</Trans>
          </strong>
          <Trans>
            The preview cannot say which filaments this rule accepts. You can still save the rule;
            the scheduler will not use it until Spoolman answers.
          </Trans>
        </Alert>
      )}
      {data?.spoolman === 'rejected' && (
        <Alert tone="warning">
          <strong className="block">
            <Trans>Spoolman refused the farm’s login</Trans>
          </strong>
          <Trans>
            The preview cannot say which filaments this rule accepts. Check the login and password
            under Farm settings, External services.
          </Trans>
        </Alert>
      )}
      {data?.spoolman === 'unconfigured' && (
        <Alert tone="info">
          <strong className="block">
            <Trans>The farm has no Spoolman</Trans>
          </strong>
          <Trans>
            Colour rules need Spoolman: only “Any filament” works. Add one under Farm settings,
            External services.
          </Trans>
        </Alert>
      )}
      <section
        aria-labelledby={titleId}
        className="flex flex-col gap-2 rounded-control border border-rule border-dashed p-3"
      >
        <p id={titleId} className="m-0 text-meta text-muted">
          <Trans>This rule accepts</Trans>
        </p>
        {body === null ? (
          <p className="m-0 text-muted">
            <Trans>The list appears once the rule has a material and a value.</Trans>
          </p>
        ) : data === undefined ? (
          <p role={preview.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {preview.isError ? (
              <Trans>Could not load this. Reload the page.</Trans>
            ) : (
              <Trans>Looking up the filaments…</Trans>
            )}
          </p>
        ) : (
          <>
            <p className="m-0 flex items-center gap-1.5 font-semibold">
              {summary}
              {corrected(all)}
            </p>
            {rule?.mode === 'any' && rule.materials === null && (
              <p className="m-0 text-muted">
                <Trans>Nothing is filtered for this colour.</Trans>
              </p>
            )}
            {rows.length === 0 && data.spoolman === 'available' && (
              <p className="m-0 text-muted">
                <Trans>No Spoolman filament fits this rule yet.</Trans>
              </p>
            )}
            {rows.length > 0 && (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {rows.slice(0, SHOWN).map((row) => {
                  const hex = hexOf(row.colourHex);
                  const rowGrams = gramsOf(row.spools);
                  return (
                    <li
                      key={`${row.group ?? ''}-${row.id}`}
                      className="flex items-center justify-between gap-3"
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <Swatch hexes={hex === null ? [] : [hex]} className="size-6" />
                        <span className="flex min-w-0 flex-col">
                          <span className="font-medium">{row.name}</span>
                          {(row.detail !== null || row.group !== null) && (
                            <span className="text-meta text-muted">
                              {[row.detail, row.group].filter((part) => part !== null).join(' · ')}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-muted">
                        {[
                          t({
                            message: plural(row.spools.length, {
                              one: '# spool',
                              other: '# spools',
                            }),
                          }),
                          ...(rowGrams > 0 ? [t`${i18n.number(Math.round(rowGrams))} g`] : []),
                        ].join(', ')}
                        {corrected(row.spools)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {rows.length > SHOWN && (
              <p className="m-0 text-muted">
                {t({
                  message: plural(rows.length - SHOWN, {
                    one: 'And # more filament.',
                    other: 'And # more filaments.',
                  }),
                })}
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
