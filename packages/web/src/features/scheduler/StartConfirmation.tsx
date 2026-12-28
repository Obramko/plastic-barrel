import { Play } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import {
  OtherFilamentWarning,
  useFilamentNames,
  useWordList,
} from '../production/LinkProposal.tsx';
import { FILAMENT_PROFILES_KEY } from '../production/queries.ts';
import { useQueueName } from '../queues/queueText.ts';
import { SpoolLabel } from '../spools/SpoolLabel.tsx';
import {
  needsLinks,
  useConfirmationFix,
  useConfirmationLines,
  usePlateName,
  useStartWhy,
} from './decisionText.tsx';
import { LinkFilamentsLink } from './LinkFilamentsGroup.tsx';
import { SCHEDULER_DECISIONS_KEY, type StartDecision } from './queries.ts';
import { startLinks } from './startLinks.ts';

export interface StartConfirmationProps {
  printerId: string;
  printerName: string;
  start: StartDecision;
  onClose: () => void;
}

/**
 * Confirms a start the scheduler holds for a person (`POST /api/printers/{id}/start-confirmation`):
 * the plate, its queue and why it was chosen, the loaded spool and why a person confirms it. For a
 * new filament profile it offers the links of the closest earlier one, or warns when the loaded
 * filament is not among them; for a profile linked to other filaments it offers the loaded one.
 */
export function StartConfirmation({
  printerId,
  printerName,
  start,
  onClose,
}: StartConfirmationProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const now = useNow();
  const plateName = usePlateName();
  const queueName = useQueueName();
  const why = useStartWhy()(start, now);
  // Two heads with the same filament say the same.
  const lines = [...new Set(useConfirmationLines()(start))];
  // Each head's, on a plate that several print; any other has the one `loadedSpool`.
  const heads = start.loadedTools ?? [];
  // The printer's own spool draws the label; the decision's words stand in until the list loads.
  const printer = useQuery(printersQuery(api)).data?.find((p) => p.id === printerId);
  const spoolLabel = (spool: NonNullable<StartDecision['loadedSpool']>) => {
    const live = [printer?.spool, ...(printer?.tools ?? []).map((tool) => tool.spool)].find(
      (one) => one != null && one.id === spool.spoolId,
    );
    return live == null ? (
      <span>{spool.label}</span>
    ) : (
      <SpoolLabel spool={live} left={live} printerId={printerId} />
    );
  };

  const list = useWordList();
  const fix = useConfirmationFix();
  const { offered, mismatched, loadedOnly, notLinked } = startLinks(start);
  const me = useMe().data;
  const canMap = me != null && can(me, 'filaments.map');
  const links = canMap ? offered : [];
  // The links of a filament the closest earlier profile does not print with: the person's own call.
  const own = canMap && links.length === 0 ? loadedOnly : [];
  // The loaded filament of a profile that has links: the farm knows its material suits.
  const added = canMap ? notLinked : [];
  const [chosen, setChosen] = useState<'links' | 'once' | null>(null);
  const linking =
    chosen ?? (own.length === 0 && links.length + added.length > 0 ? 'links' : 'once');
  const saved = linking === 'once' ? [] : [...links, ...own, ...added];
  const saves = saved.length > 0;
  const {
    pending: naming,
    nameOf,
    namesOf,
  } = useFilamentNames(links.length > 0 || mismatched.length > 0);
  const earlier = list(links.map((link) => link.from.name));
  const addedNames = [...new Set(added.map((link) => link.filamentName))];
  const linkedNames = list([
    ...links.flatMap((link) => link.filamentIds.map(nameOf)),
    ...addedNames,
  ]);
  const ownNames = list([...own.flatMap((link) => link.filamentIds.map(nameOf)), ...addedNames]);

  async function confirm(): Promise<string | null> {
    const { data, error } = await api.POST('/api/printers/{id}/start-confirmation', {
      params: { path: { id: printerId } },
      body: {
        ...(start.waitId === undefined ? {} : { waitId: start.waitId }),
        ...(saves
          ? {
              links: saved.map(({ filamentProfileId, filamentIds }) => ({
                filamentProfileId,
                filamentIds,
              })),
            }
          : {}),
      },
    });
    void queryClient.invalidateQueries({ queryKey: SCHEDULER_DECISIONS_KEY });
    if (data === undefined)
      return errorMessage(error) ?? t`The server did not take the confirmation.`;
    if (saves) void queryClient.invalidateQueries({ queryKey: FILAMENT_PROFILES_KEY });
    return null;
  }

  return (
    <ConfirmDialog
      title={t`Confirm the start on ${printerName}`}
      isOpen
      onClose={onClose}
      tone="brass"
      confirmIcon={Play}
      confirmLabel={saves ? t`Link and start` : t`Confirm start`}
      isConfirmDisabled={naming}
      onConfirm={confirm}
    >
      <div className="flex flex-col gap-4 text-text">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold">{plateName(start.plateName)}</span>
          <span className="text-muted">{t`From ${queueName(start.queue)}: it ${why}.`}</span>
        </div>
        {(start.loadedSpool !== null || heads.length > 0) && (
          <div className="flex flex-col gap-0.5">
            <span className="font-medium text-meta text-muted">{t`Loaded`}</span>
            {start.loadedSpool !== null && spoolLabel(start.loadedSpool)}
            {heads.map(({ tool, spool, untracked }) => (
              <div key={tool} className="flex min-w-0 items-baseline gap-2">
                <span className="text-muted">{`T${tool}`}</span>
                {spool === null ? <span>{untracked ?? t`No known spool`}</span> : spoolLabel(spool)}
              </div>
            ))}
          </div>
        )}
        {lines.map((line) => (
          <p key={line} className="m-0">
            {line}
          </p>
        ))}
        {!naming &&
          mismatched.map(({ from, filamentIds, tool }) => (
            <OtherFilamentWarning
              key={`${from.id} ${tool}`}
              closest={from.name}
              suited={namesOf(filamentIds)}
              tool={tool}
            />
          ))}
        {!naming && links.length > 0 && (
          <ChoiceCards
            label={t`What to do with the links`}
            labelHidden
            value={linking}
            onChange={setChosen}
            options={[
              {
                id: 'links',
                label: t`Link as ${earlier}`,
                description: t`Links ${linkedNames}. Later starts need no confirmation.`,
              },
              {
                id: 'once',
                label: t`This time only`,
                description: t`The profile stays without links.`,
              },
            ]}
          />
        )}
        {!naming && links.length === 0 && own.length + added.length > 0 && (
          <ChoiceCards
            label={t`What to do with the link`}
            labelHidden
            value={linking}
            onChange={setChosen}
            options={[
              {
                id: 'links',
                label: t`Link ${ownNames}`,
                description: t`Later starts with this filament need no confirmation.`,
              },
              {
                id: 'once',
                label: t`This time only`,
                description:
                  added.length > 0
                    ? t`The profile’s links stay as they are.`
                    : t`The profile stays without links.`,
              },
            ]}
          />
        )}
        {needsLinks(start) && links.length + own.length + added.length === 0 && (
          <div className="flex flex-col items-start text-muted">
            <p className="m-0">{fix(start)}</p>
            <LinkFilamentsLink />
          </div>
        )}
        <p className="m-0 text-muted">
          {t`The bed heats as soon as you confirm, if the scheduler still picks this plate.`}
        </p>
      </div>
    </ConfirmDialog>
  );
}
