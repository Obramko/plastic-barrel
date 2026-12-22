import { Edit, Link as LinkIcon, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { wordKey } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useQueueName } from '../queues/queueText.ts';
import { LoadState } from './bits.tsx';
import { SuggestButton } from './ColourSuggestionsDialog.tsx';
import { useEffectName, useMarkFilament } from './effects.ts';
import { Card, FilamentChip } from './filamentCards.tsx';
import { LinkFilamentsDialog } from './LinkFilamentsDialog.tsx';
import {
  FILAMENT_EFFECTS_KEY,
  type FilamentEffect,
  filamentEffectsQuery,
  SPOOLMAN_FILAMENTS_KEY,
  spoolmanFilamentsQuery,
} from './queries.ts';

/**
 * The farm's effects of filaments, such as matte (filament effects spec): a card for each with its
 * filaments. Changing the list needs `catalog.manage`; giving a filament its effect needs
 * `filaments.map`.
 */
export function EffectsSection({
  map,
  manage,
  adding,
  onAdded,
}: {
  map: boolean;
  manage: boolean;
  adding: boolean;
  onAdded: () => void;
}) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const effects = useQuery(filamentEffectsQuery(api));
  const filaments = useQuery(spoolmanFilamentsQuery(api));
  const nameOf = useEffectName();
  const mark = useMarkFilament();
  const [editing, setEditing] = useState<FilamentEffect | null>(null);
  const [linking, setLinking] = useState<FilamentEffect | null>(null);
  const linkingName = linking === null ? '' : nameOf(linking);
  const [error, setError] = useState<string | null>(null);
  const filamentOf = (id: string) => filaments.data?.filaments.find((entry) => entry.id === id);
  const sorted = [...(effects.data ?? [])].sort((a, b) =>
    nameOf(a).localeCompare(nameOf(b), i18n.locale),
  );

  return (
    <>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          An effect is what a filament has besides its colour, such as matte or glow. Colour rules
          can ask for it. A filament has one effect, and one without any counts as ordinary.
        </Trans>
      </p>
      {map && (
        <div>
          <SuggestButton mayCreate={manage} />
        </div>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      {effects.data === undefined ? (
        <LoadState failed={effects.isError}>
          <Trans>Loading the effects…</Trans>
        </LoadState>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {sorted.map((effect) => {
            const name = nameOf(effect);
            const others = effect.otherNames
              .filter((word) => wordKey(word) !== wordKey(name))
              .join(', ');
            return (
              <Card key={effect.id}>
                <div className="flex items-center gap-3">
                  <div className="flex min-w-0 grow flex-col">
                    <h2 className="m-0 font-semibold text-label">{name}</h2>
                    {others !== '' && (
                      <span className="text-meta text-muted">{t`Other names: ${others}`}</span>
                    )}
                  </div>
                  {manage && (
                    <Button
                      variant="quiet"
                      size="icon"
                      aria-label={t`Change ${name}`}
                      onPress={() => setEditing(effect)}
                    >
                      <Edit size={16} aria-hidden="true" />
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {effect.filamentIds.map((id) => (
                    <FilamentChip
                      key={id}
                      filament={filamentOf(id)}
                      name={filamentOf(id)?.name ?? t`Filament ${id}`}
                      // Ordinary, not unmarked: else its name would bring the effect back as a
                      // suggestion.
                      onUnlink={map ? async () => setError(await mark(id, null)) : undefined}
                    />
                  ))}
                  {map && (
                    <Button variant="quiet" onPress={() => setLinking(effect)}>
                      <LinkIcon size={16} aria-hidden="true" />
                      <Trans>Link a filament</Trans>
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      <EffectDialog
        effect={editing}
        isOpen={adding || editing !== null}
        onClose={() => {
          setEditing(null);
          onAdded();
        }}
      />
      <LinkFilamentsDialog
        title={t`Link filaments to ${linkingName}`}
        isOpen={linking !== null}
        onClose={() => setLinking(null)}
        exclude={linking?.filamentIds ?? []}
        onLink={async (ids) => {
          if (linking === null) return null;
          for (const id of ids) {
            const problem = await mark(id, linking.id);
            if (problem !== null) return problem;
          }
          return null;
        }}
      />
    </>
  );
}

/** Adds an effect or changes one: its name and other names; deleting it too. */
function EffectDialog({
  effect,
  isOpen,
  onClose,
}: {
  effect: FilamentEffect | null;
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const nameOf = useEffectName();
  const queueName = useQueueName();
  const [name, setName] = useState('');
  const [otherNames, setOtherNames] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the fields start again for each effect
  useEffect(() => {
    if (isOpen) {
      setName(effect === null ? '' : nameOf(effect));
      setOtherNames(effect?.otherNames.join(', ') ?? '');
      setError(null);
    }
  }, [isOpen, effect]);

  function done() {
    void queryClient.invalidateQueries({ queryKey: FILAMENT_EFFECTS_KEY });
    void queryClient.invalidateQueries({ queryKey: SPOOLMAN_FILAMENTS_KEY });
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === '') return;
    setPending(true);
    const words = otherNames
      .split(',')
      .map((word) => word.trim())
      .filter((word) => word !== '');
    // A built-in effect keeps its own name in every language while the name stays as shown.
    const own =
      effect?.builtin != null && trimmed === nameOf({ builtin: effect.builtin, name: null });
    const { data, error: refused } =
      effect === null
        ? await api.POST('/api/filament-effects', { body: { name: trimmed, otherNames: words } })
        : await api.PATCH('/api/filament-effects/{id}', {
            params: { path: { id: effect.id } },
            body: { name: own ? null : trimmed, otherNames: words },
          });
    setPending(false);
    if (data === undefined) setError(errorMessage(refused));
    else done();
  }

  async function remove() {
    if (effect === null) return;
    const { response, error: refused } = await api.DELETE('/api/filament-effects/{id}', {
      params: { path: { id: effect.id } },
    });
    if (response.ok) return done();
    if (refused !== undefined && 'usage' in refused) {
      const { order, queue } = refused.usage;
      const orderName = order?.name ?? '';
      const queueLabel = queue === null ? '' : queueName(queue);
      setError(
        order !== null
          ? t`The order “${orderName}” still asks for this effect.`
          : t`A row of the queue “${queueLabel}” still asks for this effect.`,
      );
    } else setError(errorMessage(refused));
  }

  return (
    <Modal
      title={effect === null ? t`Add an effect` : t`Change the effect`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <TextField label={t`Name`} value={name} onChange={setName} isRequired autoFocus />
        <TextField
          label={t`Other names`}
          value={otherNames}
          onChange={setOtherNames}
          description={t`Words that mean this effect in filament names, separated by commas. Suggestions look for them.`}
        />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {effect !== null ? (
            <Button variant="quietDanger" onPress={() => void remove()}>
              <TrashCan size={16} aria-hidden="true" />
              <Trans>Delete effect</Trans>
            </Button>
          ) : (
            <span />
          )}
          <div className="flex flex-wrap gap-2">
            <Button onPress={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              type="submit"
              variant="brass"
              isPending={pending}
              isDisabled={name.trim() === ''}
            >
              {effect === null ? <Trans>Add an effect</Trans> : <Trans>Save</Trans>}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
