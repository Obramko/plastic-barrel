import { Download, Upload as UploadIcon } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { DropZone, FileTrigger, isFileDropItem } from 'react-aria-components';
import { type Api, errorMessage, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Select } from '../../ui/Select.tsx';
import { type SendingFile, SendingProgress } from './UploadButton.tsx';
import { useSize, versionFilesQuery } from './VersionFiles.tsx';

/** What attaching a project would give, as the server checked it. */
export type ProjectCheck =
  paths['/api/plate-versions/{id}/project/check']['post']['responses'][200]['content']['application/json'];

/** Where a project goes: a plate version, or an upload that waits to become one. */
export type ProjectTarget = { kind: 'version'; id: string } | { kind: 'upload'; id: string };

type Sent =
  | { state: 'attached'; check: ProjectCheck }
  | { state: 'mismatch'; check: ProjectCheck }
  | { error: unknown };

/** A file larger than this goes in parts; a smaller one in one request (upload sessions design). */
const ONE_REQUEST_BYTES = 8 * 1024 * 1024;

/**
 * Sends a project to its version or upload: in one request, or in parts when it is large. A project
 * that does not fit comes back as `mismatch` with the check, and nothing is kept.
 */
export async function sendProject(
  api: Api,
  target: ProjectTarget,
  file: File,
  choice: { accept?: boolean; plate?: number },
  onProgress?: (sentBytes: number) => void,
): Promise<Sent> {
  const query = {
    ...(choice.accept === true ? { accept: 'mismatch' as const } : {}),
    ...(choice.plate === undefined ? {} : { plate: choice.plate }),
  };
  if (file.size > ONE_REQUEST_BYTES) {
    const { sendInParts } = await import('./sendInParts.ts');
    const body = { name: file.name, sizeBytes: file.size, ...query };
    const answer = await sendInParts<{ state: 'attached' | 'mismatch'; check: ProjectCheck }>(
      api,
      file,
      {
        ...(onProgress === undefined ? {} : { onProgress }),
        open: (client) =>
          target.kind === 'version'
            ? client.POST('/api/plate-versions/{id}/project/sessions', {
                params: { path: { id: target.id } },
                body,
              })
            : client.POST('/api/uploads/{id}/project/sessions', {
                params: { path: { id: target.id } },
                body,
              }),
      },
    );
    return 'error' in answer ? answer : answer.result;
  }
  const request = {
    params: { path: { id: target.id }, query },
    body: file as never,
    bodySerializer: (body: unknown) => body as BodyInit,
    headers: { 'content-type': 'application/octet-stream' },
  };
  const { data, error, response } =
    target.kind === 'version'
      ? await api.PUT('/api/plate-versions/{id}/project', request)
      : await api.PUT('/api/uploads/{id}/project', request);
  if (data !== undefined) return data;
  if (response.status === 409 && (error as { code?: string }).code === 'project_mismatch') {
    return { state: 'mismatch', check: (error as { check: ProjectCheck }).check };
  }
  return { error };
}

/**
 * Sends a project and, when it does not fit, holds the file and the check for the question. `done`
 * runs once the project is attached.
 */
export function useProjectSender(target: ProjectTarget, done: () => Promise<void> | void) {
  const { t } = useLingui();
  const api = useApi();
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState<SendingFile | null>(null);
  const [question, setQuestion] = useState<{ file: File; check: ProjectCheck } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function send(file: File, choice: { accept?: boolean; plate?: number } = {}) {
    setSending(true);
    setProblem(null);
    try {
      const sent = await sendProject(api, target, file, choice, (sentBytes) =>
        setProgress({ name: file.name, sentBytes, totalBytes: file.size }),
      );
      if ('error' in sent) {
        setProblem(errorMessage(sent.error) ?? t`The server did not take the project.`);
      } else if (sent.state === 'mismatch') {
        setQuestion({ file, check: sent.check });
      } else {
        setQuestion(null);
        await done();
      }
    } catch {
      setProblem(t`Could not reach the server.`);
    } finally {
      setProgress(null);
      setSending(false);
    }
  }

  return {
    send,
    sending,
    progress,
    problem,
    question,
    cancel: () => setQuestion(null),
  };
}

/** "Plate 1: 4 × Handle, 2 × Feather clip". */
function usePlateLabel(): (plate: ProjectCheck['plates'][number]) => string {
  const { t } = useLingui();
  return (plate) => {
    const index = plate.index;
    const objects = plate.objects
      .map((object) => (object.copies > 1 ? `${object.copies} × ${object.name}` : object.name))
      .join(', ');
    return objects === '' ? t`Plate ${index}` : t`Plate ${index}: ${objects}`;
  };
}

/**
 * Asks before a project that does not fit is attached (plate version project design, "What changes
 * for people", 3): which plate matched or none, a pick of the plate when the file names no objects,
 * and the settings that differ.
 */
export function ProjectQuestion({
  question,
  version,
  pending,
  onAttach,
  onCancel,
}: {
  question: { file: File; check: ProjectCheck } | null;
  /** The number of the version it goes to; null for an upload, which is no version yet. */
  version: number | null;
  pending: boolean;
  onAttach: (choice: { accept: true; plate?: number }) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const label = usePlateLabel();
  const check = question?.check ?? null;
  const [picked, setPicked] = useState<string>('');
  const plates = check?.plates ?? [];
  const asksPlate = check !== null && (check.state === 'pick' || check.state === 'none');
  const plate = picked === '' ? undefined : Number(picked);
  const matched = check?.plate ?? null;
  let summary = '';
  if (check !== null) {
    if (check.state === 'matched' || check.state === 'picked') {
      summary =
        version === null
          ? t`Plate ${matched} of the project matches this file.`
          : t`Plate ${matched} of the project matches version ${version}.`;
    } else if (check.state === 'pick') {
      summary = t`The file names no objects. Pick the plate of the project it was sliced from.`;
    } else {
      summary =
        version === null
          ? t`None of the project’s plates has the objects of this file.`
          : t`None of the project’s plates has the objects of version ${version}.`;
    }
  }
  const count = check?.differences.length ?? 0;
  return (
    <Modal
      title={t`Attach this project anyway?`}
      isOpen={question !== null}
      onOpenChange={(open) => !open && onCancel()}
      wide={count > 0}
    >
      <p className="m-0 mono break-all text-meta text-muted">{question?.file.name}</p>
      <p className="m-0">{summary}</p>
      {asksPlate && plates.length > 0 && (
        <Select
          label={t`Plate of the project`}
          value={picked}
          onChange={setPicked}
          options={[
            { id: '', label: t`None of them` },
            ...plates.map((each) => ({ id: String(each.index), label: label(each) })),
          ]}
        />
      )}
      {count > 0 && (
        <div className="flex flex-col gap-2">
          <p className="m-0">
            {t({
              message: plural(count, {
                one: '# setting differs from the file. The project may have been saved after a change in the slicer.',
                other:
                  '# settings differ from the file. The project may have been saved after a change in the slicer.',
              }),
            })}
          </p>
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-meta text-muted">
                <th className="py-1 pr-3 font-normal">
                  <Trans>Setting</Trans>
                </th>
                <th className="py-1 pr-3 font-normal">
                  <Trans>In the project</Trans>
                </th>
                <th className="py-1 font-normal">
                  <Trans>In the file</Trans>
                </th>
              </tr>
            </thead>
            <tbody>
              {check?.differences.map((difference) => (
                <tr key={difference.key} className="border-rule border-t align-top">
                  <td className="mono break-all py-1 pr-3">{difference.key}</td>
                  <td className="mono break-all py-1 pr-3">{difference.project}</td>
                  <td className="mono break-all py-1">{difference.file}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" onPress={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          onPress={() => onAttach({ accept: true, ...(plate === undefined ? {} : { plate }) })}
        >
          <Trans>Attach anyway</Trans>
        </Button>
      </div>
    </Modal>
  );
}

/** Picks a project 3MF, or takes one dropped on it. */
function ProjectPicker({
  label,
  onFile,
  pending,
  variant = 'plain',
}: {
  label: string;
  onFile: (file: File) => void;
  pending: boolean;
  variant?: 'plain' | 'quiet';
}) {
  const { t } = useLingui();
  return (
    <DropZone
      aria-label={t`Drop a slicer project here`}
      className="rounded-control outline-none data-[drop-target]:outline-2 data-[drop-target]:outline-brass-hi data-[drop-target]:outline-dashed"
      onDrop={async (event) => {
        const item = event.items.find(isFileDropItem);
        if (item !== undefined) onFile(await item.getFile());
      }}
    >
      <FileTrigger
        acceptedFileTypes={['.3mf', 'model/3mf']}
        onSelect={(list) => {
          const file = list?.[0];
          if (file !== undefined) onFile(file);
        }}
      >
        <Button variant={variant} isPending={pending}>
          <UploadIcon size={16} aria-hidden="true" />
          {label}
        </Button>
      </FileTrigger>
    </DropZone>
  );
}

/**
 * The slicer project of a version in its row (plate version project design, 1, 2 and 7): its
 * download, "Add project" for one without, and replace and remove for people who confirm files.
 */
export function VersionProjectCell({ versionId, number }: { versionId: string; number: number }) {
  const { t } = useLingui();
  const api = useApi();
  const client = useQueryClient();
  const me = useMe().data;
  const size = useSize();
  const files = useQuery(versionFilesQuery(api, versionId)).data;
  const [removing, setRemoving] = useState(false);
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ['plate-version-files', versionId] });
    await client.invalidateQueries({ queryKey: ['plate-version-settings', versionId] });
  };
  const sender = useProjectSender({ kind: 'version', id: versionId }, refresh);
  if (files === undefined || me == null) return null;
  // A server before projects answers without the field.
  const project = files.project ?? null;
  const confirmer = can(me, 'files.confirm');
  const uploader = can(me, 'files.upload');
  if (project === null && !uploader) return null;

  async function remove(): Promise<string | null> {
    const { response, error } = await api.DELETE('/api/plate-versions/{id}/project', {
      params: { path: { id: versionId } },
    });
    if (!response.ok) return errorMessage(error) ?? t`The project was not removed.`;
    await refresh();
    return null;
  }

  return (
    <span className="flex flex-col gap-2">
      <span className="flex flex-wrap items-center gap-2">
        {project === null ? (
          <ProjectPicker
            label={t`Add project`}
            pending={sender.sending}
            onFile={(file) => void sender.send(file)}
          />
        ) : (
          <>
            <a
              href={project.url}
              download
              className={`${buttonClass('plain')} min-h-9 px-3`}
              title={
                project.plate === null
                  ? t`The slicer project of version ${number}`
                  : t`The slicer project of version ${number}, plate ${project.plate}`
              }
            >
              <Download size={16} aria-hidden="true" />
              <span className="font-medium">
                <Trans>Project</Trans>
              </span>{' '}
              <span className="text-muted">{size(project.sizeBytes)}</span>
            </a>
            {confirmer && (
              <>
                <ProjectPicker
                  label={t`Replace`}
                  variant="quiet"
                  pending={sender.sending}
                  onFile={(file) => void sender.send(file)}
                />
                <Button
                  variant="quietDanger"
                  aria-label={t`Remove the project of version ${number}`}
                  onPress={() => setRemoving(true)}
                >
                  <Trans>Remove project</Trans>
                </Button>
              </>
            )}
          </>
        )}
      </span>
      {project !== null && !project.checked && (
        <span className="text-meta text-muted">
          <Trans>Not checked: this slicer’s project layout is not read yet.</Trans>
        </span>
      )}
      {sender.progress !== null && <SendingProgress sending={sender.progress} />}
      {sender.problem !== null && <Alert tone="error">{sender.problem}</Alert>}
      <ProjectQuestion
        question={sender.question}
        version={number}
        pending={sender.sending}
        onCancel={sender.cancel}
        onAttach={(choice) => {
          if (sender.question !== null) void sender.send(sender.question.file, choice);
        }}
      />
      <ConfirmDialog
        title={t`Remove the project of version ${number}?`}
        isOpen={removing}
        onClose={() => setRemoving(false)}
        confirmLabel={t`Remove project`}
        onConfirm={remove}
      >
        <Trans>
          The version and its gcode stay. The project file goes once no other version uses it. This
          cannot be undone.
        </Trans>
      </ConfirmDialog>
    </span>
  );
}

/**
 * The optional project of an upload in "Link the file" (plate version project design, 4): it moves
 * to the version when the upload is confirmed.
 */
export function UploadProjectField({
  uploadId,
  attached,
  onChange,
}: {
  uploadId: string;
  /** Whether the upload has a project already. */
  attached: boolean;
  onChange: () => Promise<void> | void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const sender = useProjectSender({ kind: 'upload', id: uploadId }, onChange);
  const [name, setName] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const confirmer = me != null && can(me, 'files.confirm');

  async function remove() {
    const { response, error } = await api.DELETE('/api/uploads/{id}/project', {
      params: { path: { id: uploadId } },
    });
    if (!response.ok) setProblem(errorMessage(error) ?? t`The project was not removed.`);
    else {
      setName(null);
      await onChange();
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="font-medium">
        <Trans>Slicer project</Trans>
      </span>
      <p className="m-0 text-meta text-muted">
        <Trans>
          Optional. The project 3MF keeps the models and the settings changed on single objects; it
          goes with the version.
        </Trans>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {attached ? (
          <>
            <span className="min-w-0 break-all">{name ?? t`Project added`}</span>
            {confirmer && (
              <Button variant="quietDanger" onPress={() => void remove()}>
                <Trans>Remove project</Trans>
              </Button>
            )}
          </>
        ) : (
          <ProjectPicker
            label={t`Add project`}
            pending={sender.sending}
            onFile={(file) => {
              setName(file.name);
              void sender.send(file);
            }}
          />
        )}
      </div>
      {sender.progress !== null && <SendingProgress sending={sender.progress} />}
      {(sender.problem ?? problem) !== null && (
        <Alert tone="error">{sender.problem ?? problem}</Alert>
      )}
      <ProjectQuestion
        question={sender.question}
        version={null}
        pending={sender.sending}
        onCancel={sender.cancel}
        onAttach={(choice) => {
          if (sender.question !== null) void sender.send(sender.question.file, choice);
        }}
      />
    </div>
  );
}
