import { Play } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { useEffectName } from '../production/effects.ts';
import { FILAMENT_PROFILES_KEY, spoolmanFilamentsQuery } from '../production/queries.ts';
import { useQueueName } from '../queues/queueText.ts';
import { SpoolLabel } from '../spools/SpoolLabel.tsx';
import { useConfirmationLines, usePlateName, useStartWhy } from './decisionText.tsx';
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
 * filament is not among them.
 */
export function StartConfirmation({
  printerId,
  printerName,
  start,
  onClose,
}: StartConfirmationProps) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const now = useNow();
  const plateName = usePlateName();
  const queueName = useQueueName();
  const why = useStartWhy()(start, now);
  const lines = useConfirmationLines()(start);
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
      <SpoolLabel spool={live} left={live.remainingG} />
    );
  };

  const effectName = useEffectName();
  const { offered, mismatched } = startLinks(start);
  const me = useMe().data;
  const links = me != null && can(me, 'filaments.map') ? offered : [];
  const [linking, setLinking] = useState<'links' | 'once'>('links');
  const saves = links.length > 0 && linking === 'links';
  const proposes = links.length > 0 || mismatched.length > 0;
  const spoolman = useQuery({ ...spoolmanFilamentsQuery(api), enabled: proposes });
  const filaments = spoolman.data?.filaments;
  // The person confirms filaments by name, so nothing is offered or confirmed before the names come.
  const naming = proposes && spoolman.isPending;
  const list = (words: Iterable<string>) =>
    new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(new Set(words));
  const filamentNames = (ids: string[]) =>
    list(
      ids.map((id) => {
        const filament = filaments?.find((entry) => entry.id === id);
        if (filament === undefined) return t`Filament ${id}`;
        const name = [filament.vendor, filament.name].filter(Boolean).join(' ');
        if (!filament.effect) return name;
        const effect = filament.effect.name ?? effectName(filament.effect).toLowerCase();
        return `${name} (${effect})`;
      }),
    );
  const earlier = list(links.map((link) => link.from.name));
  const linkedNames = filamentNames(links.flatMap((link) => link.filamentIds));

  async function confirm(): Promise<string | null> {
    const { data, error } = await api.POST('/api/printers/{id}/start-confirmation', {
      params: { path: { id: printerId } },
      body: saves
        ? {
            links: links.map(({ filamentProfileId, filamentIds }) => ({
              filamentProfileId,
              filamentIds,
            })),
          }
        : {},
    });
    if (data === undefined)
      return errorMessage(error) ?? t`The server did not take the confirmation.`;
    void queryClient.invalidateQueries({ queryKey: SCHEDULER_DECISIONS_KEY });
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
          mismatched.map(({ from, filamentIds, tool }) => {
            const closest = from.name;
            const suited = filamentNames(filamentIds);
            const head = `T${tool}`;
            return (
              <Alert key={`${from.id} ${tool}`} tone="warning">
                {tool === null
                  ? t`${closest}, the closest earlier profile, prints with ${suited}. The loaded spool is not one of them.`
                  : t`${closest}, the closest earlier profile, prints with ${suited}. The spool on ${head} is not one of them.`}
              </Alert>
            );
          })}
        {!naming && links.length > 0 && (
          <ChoiceCards
            label={t`What to do with the links`}
            labelHidden
            value={linking}
            onChange={setLinking}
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
        <p className="m-0 text-muted">
          {t`The bed heats as soon as you confirm, if the scheduler still picks this plate.`}
        </p>
      </div>
    </ConfirmDialog>
  );
}
