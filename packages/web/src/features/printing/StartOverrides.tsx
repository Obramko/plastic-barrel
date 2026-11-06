import { Trans, useLingui } from '@lingui/react/macro';
import { useNow } from '../../app/clock.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { useTimeText } from '../farm/time.ts';
import type { StartPreview } from './queries.ts';

export interface StartOverridesProps {
  printerName: string;
  preview: StartPreview;
  canOverride: boolean;
  throughBlock: boolean;
  onThroughBlock: (through: boolean) => void;
  power: 'wait' | 'over_budget';
  onPower: (power: 'wait' | 'over_budget') => void;
}

/** A print block and a full power source: what they stop and who may go past them (spec 5.6). */
export function StartOverrides(props: StartOverridesProps) {
  const { printerName, preview, canOverride, throughBlock, onThroughBlock, power, onPower } = props;
  const { t } = useLingui();
  const time = useTimeText();
  const now = useNow();
  const { block } = preview;
  const source = preview.power?.source ?? '';
  const until = block?.endsAt == null ? null : time.clock(new Date(block.endsAt), now);
  const note = block?.note ?? '';
  return (
    <>
      {block !== null && (
        <div className="flex flex-col gap-2">
          <Alert tone="warning">
            {until === null ? (
              <Trans>Print block “{note}” is in force until someone lifts it.</Trans>
            ) : (
              <Trans>
                Print block “{note}” is in force until {until}.
              </Trans>
            )}{' '}
            <Trans>Nothing new starts there until then.</Trans>
          </Alert>
          {canOverride ? (
            <Checkbox isSelected={throughBlock} onChange={onThroughBlock}>
              <span>
                <Trans>Start anyway, during the block</Trans>{' '}
                <span className="text-muted">
                  <Trans>Recorded on the print and in {printerName}’s log.</Trans>
                </span>
              </span>
            </Checkbox>
          ) : (
            <p className="m-0 text-muted text-sm">
              <Trans>Only an admin can start through a print block. Ask one, or start later.</Trans>
            </p>
          )}
        </div>
      )}
      {preview.power !== null &&
        (preview.power.free ? (
          <p className="m-0 text-muted text-sm">
            <Trans>Power: the {source} source has a free slot.</Trans>
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <Alert tone="warning">
              <Trans>The {source} source is full.</Trans>
            </Alert>
            <ChoiceCards
              label={t`When to start`}
              labelHidden
              value={power}
              onChange={onPower}
              options={[
                {
                  id: 'wait',
                  label: t`Start when power is free`,
                  description: t`${printerName} waits and starts by itself. You can cancel while it waits.`,
                },
                ...(canOverride
                  ? [
                      {
                        id: 'over_budget' as const,
                        label: t`Start now, over the limit`,
                        description: t`Admins only; recorded on the print and in ${printerName}’s log.`,
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        ))}
    </>
  );
}
