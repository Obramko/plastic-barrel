import { Trans, useLingui } from '@lingui/react/macro';
import { useNow } from '../../app/clock.ts';
import { Alert } from '../../ui/Alert.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { useTimeText } from '../farm/time.ts';
import { OtherFilamentWarning, useFilamentNames } from '../production/LinkProposal.tsx';
import type { ProfileLinkSuggestion } from '../production/queries.ts';
import type { StartPreview } from './queries.ts';

export interface SpoolWarningsProps {
  printerName: string;
  preview: StartPreview;
  canMap: boolean;
  /** The links proposed for a slot's new profile; null while they load. */
  proposals: ReadonlyMap<number, ProfileLinkSuggestion> | null;
  /** The slots whose spool's link to the file's profile gets saved. */
  saved: number[];
  onSaveLink: (slot: number, save: boolean) => void;
}

/** What to say about the loaded spool (spec 5.5); none of it refuses the start. */
export function SpoolWarnings(props: SpoolWarningsProps) {
  const { printerName, preview, canMap, proposals, saved, onSaveLink } = props;
  const { t } = useLingui();
  /** On several tools a warning names its tool; on one spool there is only that one to mean. */
  const severalTools = preview.tools.length > 0;
  const spoolOf = (slot: number) =>
    severalTools
      ? (preview.tools.find((tool) => tool.slot === slot)?.spool ?? null)
      : preview.spool;
  const { pending, namesOf } = useFilamentNames((proposals?.size ?? 0) > 0);
  const naming = proposals === null || pending;
  return (
    <>
      {preview.warnings.map((warning) => {
        const tool = `T${warning.slot}`;
        const said = severalTools ? `${tool}: ` : '';
        if (warning.kind === 'not_linked') {
          const profile = preview.names.profiles[warning.profileId ?? ''] ?? '';
          const spoolName = spoolOf(warning.slot)?.material ?? '';
          const proposal = proposals?.get(warning.slot);
          const suits = proposal?.filamentIds.includes(warning.filamentId ?? '') === true;
          const earlier = proposal?.from.name ?? '';
          const linkedNames = namesOf(proposal?.filamentIds ?? []);
          return (
            <div key={`${warning.kind}-${warning.slot}`} className="flex flex-col gap-2">
              <Alert tone="warning">
                {said}
                <Trans>
                  {spoolName} is not linked to {profile}, the file’s profile.
                </Trans>
              </Alert>
              {!naming && proposal !== undefined && !suits && (
                <OtherFilamentWarning
                  closest={earlier}
                  suited={linkedNames}
                  tool={severalTools ? warning.slot : null}
                />
              )}
              {canMap && !naming && (
                <ChoiceCards
                  label={t`What to do with the link`}
                  labelHidden
                  columns={2}
                  value={saved.includes(warning.slot) ? 'save' : 'once'}
                  onChange={(value) => onSaveLink(warning.slot, value === 'save')}
                  options={[
                    { id: 'once', label: t`This time only` },
                    suits
                      ? {
                          id: 'save',
                          label: t`Link as ${earlier}`,
                          description: t`Links ${linkedNames}. Later starts need no confirmation.`,
                        }
                      : { id: 'save', label: t`Save the link` },
                  ]}
                />
              )}
            </div>
          );
        }
        if (warning.kind === 'may_run_short') {
          const left = Math.round(warning.remainingG ?? 0);
          const needed = Math.round(warning.neededG ?? 0);
          return (
            <Alert key={`${warning.kind}-${warning.slot}`} tone="warning">
              {said}
              <Trans>
                About {left} g left, the plate needs {needed} g: a spool change during the print.
              </Trans>{' '}
              {spoolOf(warning.slot)?.correction == null ? (
                <Trans>
                  Spoolman tends to count high; the filament sensor pauses {printerName} if it runs
                  out.
                </Trans>
              ) : (
                <Trans>The filament sensor pauses {printerName} if it runs out.</Trans>
              )}
            </Alert>
          );
        }
        return null;
      })}
      {preview.runout.map((runout) => (
        <RunoutAdvice
          key={`runout-${runout.slot}`}
          runout={runout}
          tool={severalTools ? `T${runout.slot}: ` : ''}
        />
      ))}
    </>
  );
}

/**
 * When a spool of the start runs out, and whether to use it up or change it first (scheduler spec
 * 17.6, main design 4.5.14): "It runs out between 20:50 and 21:20, nobody comes until 08:00: a pause
 * of about 11 h. Change the spool now."
 */
function RunoutAdvice({ runout, tool }: { runout: StartPreview['runout'][number]; tool: string }) {
  const { t } = useLingui();
  const now = useNow();
  const time = useTimeText();
  const from = time.clock(new Date(runout.from), now);
  const to = time.clock(new Date(runout.to), now);
  const when = runout.untilEnd
    ? t`The spool may run out after ${from}, or last to the end.`
    : t`The spool runs out between ${from} and ${to}.`;
  const swap = runout.swapAt === null ? null : time.clock(new Date(runout.swapAt), now);
  const idle = time.duration(runout.idleS);
  const wait =
    swap === null
      ? t`No visit is planned after it.`
      : runout.idleS < 60
        ? t`Someone is there to change it.`
        : t`Nobody comes until ${swap}: a pause of about ${idle}.`;
  if (runout.advice === 'change_now') {
    return (
      <Alert tone="warning">
        {tool}
        {when} {wait} <strong>{t`Change the spool now.`}</strong>
      </Alert>
    );
  }
  return (
    <Alert tone="info">
      {tool}
      {when} {wait} <strong>{t`Use the spool up.`}</strong>
    </Alert>
  );
}
