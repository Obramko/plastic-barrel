import { Download, Upload } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { FileTrigger } from 'react-aria-components';
import { ApiError, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { LinkFileDialog } from '../files/LinkFileDialog.tsx';
import { AlreadyDialog, SendingProgress, useFileUploads } from '../files/UploadButton.tsx';
import { useSize } from '../files/VersionFiles.tsx';
import { Chip, LoadState } from '../production/bits.tsx';
import { type Part, PLATES_KEY, type Plate } from '../production/queries.ts';

type FilledBed =
  paths['/api/plates/{id}/filled-bed']['get']['responses'][200]['content']['application/json'];

/** How many of each part the bed holds, in the order of the objects; an unknown part by its object. */
function contentsOf({ objects, count }: FilledBed, parts: readonly Part[] | undefined) {
  const totals = new Map<string, { key: string; name: string; count: number }>();
  for (const object of objects) {
    const key = object.partId ?? `object:${object.name}`;
    const name = parts?.find((part) => part.id === object.partId)?.name ?? object.name;
    const before = totals.get(key)?.count ?? 0;
    totals.set(key, { key, name, count: before + object.count * count });
  }
  return [...totals.values()];
}

/**
 * What a plate made for a filled bed waits for (fill the plate design 6): the parts and the printer,
 * the project to slice, and the ways its file gets here.
 */
export function FilledBedSection({
  plate,
  parts,
  printer,
}: {
  plate: Plate;
  parts: readonly Part[] | undefined;
  /** The name of the printer profile. */
  printer: string;
}) {
  const { t } = useLingui();
  const api = useApi();
  const bed = useQuery({
    // Under the plates, so that a file that comes or a plate made again reads it anew.
    queryKey: [...PLATES_KEY, plate.id, 'filled-bed'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/plates/{id}/filled-bed', {
        params: { path: { id: plate.id } },
      });
      if (data === undefined)
        throw new ApiError('GET /api/plates/{id}/filled-bed', response.status);
      return data;
    },
  });
  return (
    <Section title={t`The bed to slice`} divider={false}>
      {bed.data === undefined ? (
        <LoadState failed={bed.isError}>
          <Trans>Loading the bed…</Trans>
        </LoadState>
      ) : (
        <>
          <dl className="m-0 flex flex-wrap gap-x-8 gap-y-3">
            <Fact name={t`Parts`}>
              {contentsOf(bed.data, parts).map(({ key, name, count }) => (
                <Chip key={key}>{`${name} ×${count}`}</Chip>
              ))}
            </Fact>
            <Fact name={t`Printer`}>{printer}</Fact>
          </dl>
          <Steps plate={plate} bed={bed.data} />
        </>
      )}
    </Section>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-meta text-muted">{name}</dt>
      <dd className="m-0 flex flex-wrap gap-1">{children}</dd>
    </div>
  );
}

function Steps({ plate, bed }: { plate: Plate; bed: FilledBed }) {
  const size = useSize();
  const me = useMe().data;
  const mayAdd = me != null && can(me, 'files.upload') && can(me, 'files.confirm');
  const { project, source } = bed;
  const plates = project?.plates ?? 1;
  const number = project?.plate ?? 1;
  return (
    <ol className="m-0 flex max-w-prose list-decimal flex-col gap-4 pl-5">
      <li className="pl-1">
        {project === null ? (
          <div className="flex flex-col items-start gap-3">
            <Trans>Open the project of this bed in OrcaSlicer.</Trans>
            <Alert tone="warning">
              <p className="m-0">
                <Trans>
                  The farm does not have the project. If you still have the file that was
                  downloaded, open that one.
                </Trans>{' '}
                {source === null ? (
                  <Trans>
                    The plate its parts came from is gone, so the bed cannot be filled again.
                  </Trans>
                ) : (
                  <Trans>
                    Otherwise fill the bed again with the same parts and count: the project goes to
                    this plate and stays on the farm.
                  </Trans>
                )}
              </p>
            </Alert>
            {source !== null && (
              <Link
                to="/plates/$plateId/fill"
                params={{ plateId: source.plateId }}
                className={buttonClass('brass')}
              >
                <Trans>Fill the bed again</Trans>
              </Link>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <span>
              <Trans>Download the project and open it in OrcaSlicer.</Trans>
              {plates > 1 && (
                <>
                  {' '}
                  <Trans>
                    It holds several beds; this plate’s is number {number} of {plates}.
                  </Trans>
                </>
              )}
            </span>
            <a
              href={`/api/plates/${plate.id}/project`}
              download={`${bed.fileName}.3mf`}
              className={buttonClass('brass')}
            >
              <Download size={16} aria-hidden="true" />
              <Trans>Download the project</Trans>
              <span className="font-normal">{size(project.sizeBytes)}</span>
            </a>
          </div>
        )}
      </li>
      <li className="pl-1">
        <Trans>
          Slice the bed. Keep the names of the file and the bed: the farm knows the bed by them.
        </Trans>
      </li>
      <li className="pl-1">
        <div className="flex flex-col items-start gap-3">
          <span>
            <Trans>
              Send it with the farm’s plugin, and it becomes version 1 of this plate by itself.
            </Trans>
            {mayAdd && (
              <>
                {' '}
                <Trans>Without the plugin, save the G-code and add it here.</Trans>
              </>
            )}
          </span>
          {mayAdd && <AddFile plate={plate} />}
        </div>
      </li>
    </ol>
  );
}

/** "Add the sliced file": sends a gcode file and links it to this plate. */
function AddFile({ plate }: { plate: Plate }) {
  const { t } = useLingui();
  const [linking, setLinking] = useState<string | null>(null);
  const uploads = useFileUploads(setLinking);
  return (
    <>
      <FileTrigger
        acceptedFileTypes={['.gcode', 'text/x-gcode']}
        onSelect={(list) => {
          if (list !== null && list.length > 0) void uploads.send([...list]);
        }}
      >
        <Button isPending={uploads.sending}>
          <Upload size={16} aria-hidden="true" />
          {t`Add the sliced file`}
        </Button>
      </FileTrigger>
      {uploads.progress !== null && (
        <div className="self-stretch">
          <SendingProgress sending={uploads.progress} />
        </div>
      )}
      {uploads.problems.map((problem) => (
        <Alert key={problem} tone="error">
          {problem}
        </Alert>
      ))}
      {linking !== null && (
        <LinkFileDialog uploadId={linking} plateId={plate.id} onDone={() => setLinking(null)} />
      )}
      <AlreadyDialog
        already={uploads.already}
        thumbnailUrl={null}
        onClose={uploads.closeAlready}
        onOpenPlate={null}
      />
    </>
  );
}
