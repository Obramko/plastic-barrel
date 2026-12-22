import { Edit, Unlink } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { type PrinterView, useApi } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import { hexOf, Swatch } from '../production/bits.tsx';
import { filamentProfilesQuery, namedColoursQuery } from '../production/queries.ts';
import { listLines, useSinceText } from './untracked.ts';

export interface UnlinkedPanelProps {
  printer: PrinterView;
  /** The tool it speaks of, on a printer that keeps a spool per tool. */
  tool?: number | null;
  canOperate: boolean;
  /** "Choose a spool": the spool picker, which turns tracking back on. */
  onChoose: () => void;
  /** "Change the list" or "Spool not tracked": the unlink dialog on its second card. */
  onList: () => void;
}

/**
 * The Filament panel's body for a printer that is empty or holds filament without tracking
 * (untracked filament design 6.6, 10.1): since when, the list, and the ways back to a spool.
 */
export function UnlinkedPanel({
  printer,
  tool = null,
  canOperate,
  onChoose,
  onList,
}: UnlinkedPanelProps) {
  const api = useApi();
  const since = useSinceText();
  const untracked = printer.untracked ?? null;
  const profiles = useQuery({ ...filamentProfilesQuery(api), enabled: untracked !== null });
  const named = useQuery({ ...namedColoursQuery(api), enabled: untracked !== null });
  // Until the names are in, a line would read "any colour" for a list that names colours.
  const lines =
    untracked === null || profiles.data === undefined || named.data === undefined
      ? []
      : listLines(untracked.entries, profiles.data, named.data);
  const at = untracked?.since ?? printer.empty?.since ?? null;
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="m-0 inline-flex items-center gap-2 font-medium">
        <Unlink size={16} aria-hidden="true" className="text-muted" />
        {untracked !== null ? (
          <Trans>Tracking off since {at === null ? '' : since(at)}</Trans>
        ) : (
          <Trans>Empty since {at === null ? '' : since(at)}</Trans>
        )}
      </p>
      {untracked !== null && (
        <>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {lines.map((line) => (
              <li key={line.profile} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-semibold text-label">{line.profile}</span>
                {line.colours.length === 0 ? (
                  <span className="text-muted">
                    <Trans>any colour</Trans>
                  </span>
                ) : (
                  line.colours.map((colour) => (
                    <span key={colour.id} className="inline-flex items-center gap-1.5">
                      <Swatch hexes={[hexOf(colour.hex)].flatMap((hex) => hex ?? [])} />
                      {colour.name}
                    </span>
                  ))
                )}
              </li>
            ))}
          </ul>
          <p className="m-0 text-meta text-muted">
            <Trans>Nothing counts grams; no warnings about the spool running out.</Trans>
          </p>
        </>
      )}
      {untracked === null && (
        <p className="m-0 max-w-prose text-muted">
          {tool === null ? (
            <Trans>Nothing starts here until a spool is chosen or filament is loaded.</Trans>
          ) : (
            <Trans>
              No plate that prints with T{tool} starts until you choose a spool or a list.
            </Trans>
          )}
        </p>
      )}
      {canOperate && (
        <div className="flex flex-wrap gap-2">
          {/* Next to another tool's "Spool replaced", the one brass action of the panel. */}
          <Button variant={tool === null ? 'brass' : 'plain'} onPress={onChoose}>
            <Trans>Choose a spool</Trans>
          </Button>
          <Button onPress={onList}>
            {untracked !== null ? (
              <>
                <Edit size={16} aria-hidden="true" />
                <Trans>Change the list</Trans>
              </>
            ) : (
              <Trans>Spool not tracked</Trans>
            )}
          </Button>
        </div>
      )}
    </div>
  );
}
