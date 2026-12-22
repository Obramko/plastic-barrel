import { InProgress, SubtractAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ListBox, ListBoxItem } from 'react-aria-components';
import { type Api, ApiError, type PrinterView, useApi } from '../../app/api.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { type BedObjectMark, BedPicture } from '../bed/BedPicture.tsx';
import { controlErrorText } from './queries.ts';

/** The objects of the print on a printer (`GET /api/printers/{id}/print-objects`). */
export type PrintObjectsView =
  paths['/api/printers/{id}/print-objects']['get']['responses'][200]['content']['application/json'];

export function printObjectsKey(id: string) {
  return [...PRINTERS_KEY, id, 'print-objects'] as const;
}

/**
 * The objects of the print, asked of the printer. The one printing now changes without an event,
 * so the query asks again every few seconds while the dialog shows it.
 */
export function printObjectsQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: printObjectsKey(id),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/print-objects', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET print objects', response.status);
      return data;
    },
    refetchInterval: 5000,
  });
}

/** What the picture needs of the objects; the client types a point as an array of numbers. */
interface ObjectsShown {
  objects: ReadonlyArray<{
    name: string;
    center: readonly number[] | null;
    polygon: ReadonlyArray<readonly number[]> | null;
  }>;
  excluded: readonly string[];
  current: string | null;
}

/** The objects as the picture draws them, numbered from 1 in the file's order. */
export function objectMarks(view: ObjectsShown): BedObjectMark[] {
  const excluded = new Set(view.excluded.map((name) => name.toUpperCase()));
  return view.objects.map((object, index) => ({
    id: object.name,
    number: index + 1,
    polygon: object.polygon as BedObjectMark['polygon'],
    center: object.center as BedObjectMark['center'],
    look: excluded.has(object.name.toUpperCase())
      ? 'excluded'
      : object.name === view.current
        ? 'current'
        : 'plain',
  }));
}

export interface ExcludeObjectDialogProps {
  printer: PrinterView;
  onClose: () => void;
}

/**
 * Excluding an object of the running print on a picture of its bed (12.4bo), as Mainsail does: a
 * person picks the object on the picture or in the list beside it, then excludes it. The printer
 * skips it for the rest of the print, and its parts count as rejects once the run settles.
 */
export function ExcludeObjectDialog({ printer, onClose }: ExcludeObjectDialogProps) {
  const { t } = useLingui();
  return (
    <Modal
      title={t`Exclude an object on ${printer.name}`}
      isOpen
      onOpenChange={(open) => !open && onClose()}
      wide
    >
      <ExcludeObjectBody printer={printer} />
    </Modal>
  );
}

function ExcludeObjectBody({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const objects = useQuery(printObjectsQuery(api, printer.id));
  const [chosen, setChosen] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (objects.isPending) {
    return (
      <p role="status" className="m-0 text-muted">
        <Trans>Loading the objects of the print…</Trans>
      </p>
    );
  }
  if (objects.isError) {
    return (
      <p role="alert" className="m-0 text-err">
        <Trans>Could not load the objects of the print.</Trans>
      </p>
    );
  }
  const view = objects.data;
  if (view.objects.length === 0) {
    return (
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          This print defines no objects, so the printer cannot skip one. Turn on labelling objects
          in the slicer for the next prints.
        </Trans>
      </p>
    );
  }

  const marks = objectMarks(view);
  const pick = marks.find((mark) => mark.id === chosen && mark.look !== 'excluded') ?? null;
  const excludedKeys = marks.filter((mark) => mark.look === 'excluded').map((mark) => mark.id);
  const choose = (id: string | null) => {
    setChosen(id);
    setError(null);
  };

  const exclude = async (mark: BedObjectMark) => {
    setPending(true);
    setError(null);
    try {
      const { response, error: refusal } = await api.POST('/api/printers/{id}/exclude-object', {
        params: { path: { id: printer.id } },
        body: { name: mark.id },
      });
      if (response.ok) setChosen(null);
      else
        setError(controlErrorText(refusal) ?? t`The server did not answer. Try again in a moment.`);
    } catch {
      setError(t`The server did not answer. Try again in a moment.`);
    } finally {
      setPending(false);
      void queryClient.invalidateQueries({ queryKey: printObjectsKey(printer.id) });
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-6 desk:flex-row desk:items-start">
        <div className="mx-auto w-full max-w-80 desk:mx-0 desk:w-80 desk:shrink-0">
          <BedPicture
            bed={view.bed}
            objects={marks}
            selected={new Set(pick === null ? [] : [pick.id])}
            onPick={choose}
          />
        </div>
        <ListBox
          aria-label={t`Objects of the print`}
          selectionMode="single"
          selectedKeys={pick === null ? [] : [pick.id]}
          disabledKeys={excludedKeys}
          onSelectionChange={(keys) => {
            const [key] = keys === 'all' ? [] : [...keys];
            choose(key === undefined ? null : String(key));
          }}
          className="m-0 flex min-w-0 flex-1 flex-col outline-none kiosk:gap-1"
        >
          {marks.map((mark) => (
            <ListBoxItem
              key={mark.id}
              id={mark.id}
              textValue={`${mark.number} ${mark.id}`}
              className="flex min-h-11 kiosk:min-h-16 cursor-pointer items-center gap-3 rounded-control border border-transparent px-2 py-1.5 text-text outline-none data-[disabled]:cursor-default data-[focus-visible]:outline-2 data-[focus-visible]:outline-brass-hi data-[selected]:border-brass-hi data-[selected]:bg-brass-tint data-[hovered]:bg-surface-hover"
            >
              <span
                className={`mono flex size-7 shrink-0 items-center justify-center rounded-full border text-meta ${mark.look === 'excluded' ? 'border-rule text-faint' : 'border-control-edge'}`}
              >
                {mark.number}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span
                  className={`mono break-all ${mark.look === 'excluded' ? 'text-muted line-through' : ''}`}
                >
                  {mark.id}
                </span>
                {mark.look === 'current' && (
                  <StatusMark icon={InProgress} tone="text-busy" label={t`Printing now`} />
                )}
                {mark.look === 'excluded' && (
                  <StatusMark icon={SubtractAlt} tone="text-muted" label={t`Excluded`} />
                )}
              </span>
            </ListBoxItem>
          ))}
        </ListBox>
      </div>
      {pick === null ? (
        <p className="m-0 text-meta text-muted">
          <Trans>Pick the object to exclude on the bed or in the list.</Trans>
        </p>
      ) : (
        <div className="flex flex-col items-start gap-3 border-rule border-t pt-4">
          <p className="m-0 max-w-prose">
            <Trans>
              The printer skips object {pick.number} for the rest of the print. This cannot be
              undone, and its parts count as rejects.
            </Trans>
          </p>
          <Button variant="danger" isPending={pending} onPress={() => void exclude(pick)}>
            <Trans>Exclude object {pick.number}</Trans>
          </Button>
        </div>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
    </div>
  );
}
