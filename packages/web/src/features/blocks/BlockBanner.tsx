import { CircleDash, WarningFilled } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import {
  blocksInForce,
  useBlockWarnings,
  usePrintBlocks,
  usePrintBlocksFeature,
} from '../../app/blocks.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { can, useMe } from '../../app/session.ts';
import { useScopeName } from './scope.ts';

/**
 * A strip at the top of every screen while a print block is in force (plan Task 4.6): its note,
 * where it holds, since when, who set it and that nothing new starts. With the print blocks
 * feature off there is none.
 */
export function BlockBanner() {
  const me = useMe().data;
  const on = usePrintBlocksFeature();
  if (!on || me == null || !can(me, 'printers.view')) return null;
  return <ActiveBlocks />;
}

function ActiveBlocks() {
  const { t } = useLingui();
  const answer = usePrintBlocks();
  const now = useNow(60_000);
  const dates = useDates();
  const scopeName = useScopeName();
  const active = blocksInForce(answer, now);
  if (active.length === 0) return null;
  return (
    <div
      role="status"
      className="flex flex-col gap-1 rounded-control border border-check bg-[color-mix(in_srgb,var(--color-check)_14%,var(--color-ground))] px-3 py-2.5"
    >
      {active.map((block) => {
        const note = block.note;
        const where = scopeName(block.scope);
        const by = block.setBy;
        const since =
          block.timing.kind === 'once' && block.timing.from !== null
            ? dates.time(new Date(block.timing.from))
            : null;
        return (
          <p key={block.id} className="m-0 flex min-w-0 items-start gap-2">
            <CircleDash size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-check" />
            <span className="min-w-0 grow">
              <span className="font-semibold">
                <Trans>Print block in force: {note}</Trans>
              </span>{' '}
              <span className="text-muted">
                {since === null
                  ? t`${where}, set by ${by}. Nothing new starts.`
                  : t`${where}, since ${since}, set by ${by}. Nothing new starts.`}
              </span>
            </span>
            <Link to="/print-blocks" className="shrink-0 font-medium text-brass-hi">
              <Trans>Details</Trans>
            </Link>
          </p>
        );
      })}
    </div>
  );
}

/**
 * The red warning under a block (spec 5.7): a running print that will not end before a block's
 * window plus its overrun, by name, with when it ends and the block it runs into.
 */
export function OverrunWarnings() {
  const warnings = useBlockWarnings();
  const on = usePrintBlocksFeature();
  const dates = useDates();
  if (!on || warnings.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {warnings.map((warning) => {
        const name = warning.printerName;
        const note = warning.note;
        const ends = dates.time(new Date(warning.endsAt));
        const limit = dates.time(new Date(warning.limit));
        return (
          <div
            key={`${warning.printerId}:${warning.blockId}`}
            role="alert"
            className="flex items-start gap-2 rounded-control border border-err/70 bg-[color-mix(in_srgb,var(--color-err)_12%,var(--color-ground))] px-3 py-2.5"
          >
            <WarningFilled size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-err" />
            <p className="m-0 min-w-0">
              <span className="font-semibold">
                <Trans>
                  {name} will not end before {note}.
                </Trans>
              </span>{' '}
              <Trans>
                It ends at {ends}; it must end by {limit}.
              </Trans>{' '}
              <Link to="/print-blocks" className="font-medium text-brass-hi">
                <Trans>Open the block</Trans>
              </Link>
            </p>
          </div>
        );
      })}
    </div>
  );
}
