import { Upload as UploadIcon } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { DropZone, FileTrigger, isFileDropItem } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { FileThumb } from './FilesNeedingAttention.tsx';
import { sendFile, UPLOADS_KEY } from './queries.ts';

/** A file that is byte for byte a version's file already (frame `link-already`). */
export interface AlreadyThere {
  plateName: string;
  versionNumber: number;
  fileName: string;
}

/** A large file on its way to the server, part by part. */
export interface SendingFile {
  name: string;
  sentBytes: number;
  totalBytes: number;
}

/**
 * Sends files dropped or chosen in the browser, one after another (M2b spec 2.1): the first that
 * waits opens "Link the file" through `onWaiting`, one that is a version already is said, and a
 * refused file gives its reason. A file sent in parts reports its progress in `progress`.
 */
export function useFileUploads(onWaiting: (uploadId: string) => void) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [sending, setSending] = useState(false);
  const [already, setAlready] = useState<AlreadyThere | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [progress, setProgress] = useState<SendingFile | null>(null);

  async function send(files: File[]) {
    setSending(true);
    setProblems([]);
    let opened = false;
    const refused: string[] = [];
    for (const file of files) {
      try {
        const answer = await sendFile(api, file, (sentBytes) =>
          setProgress({ name: file.name, sentBytes, totalBytes: file.size }),
        );
        setProgress(null);
        if ('error' in answer) {
          const why = errorMessage(answer.error) ?? t`The server did not take it.`;
          const name = file.name;
          refused.push(t`${name}: ${why}`);
          continue;
        }
        const { result } = answer;
        if (result.kind === 'waiting' && !opened) {
          opened = true;
          onWaiting(result.upload.id);
        } else if (result.kind === 'already') {
          setAlready({
            plateName: result.plateName,
            versionNumber: result.versionNumber,
            fileName: file.name,
          });
        }
      } catch {
        setProgress(null);
        const name = file.name;
        refused.push(t`${name}: could not reach the server.`);
      }
    }
    setProblems(refused);
    setSending(false);
    await queryClient.invalidateQueries({ queryKey: UPLOADS_KEY });
  }

  return { send, sending, progress, already, closeAlready: () => setAlready(null), problems };
}

/**
 * How far a large file has come: a bar with the megabytes sent, then, with every byte in, that the
 * server is reading it.
 */
export function SendingProgress({ sending }: { sending: SendingFile }) {
  const { t, i18n } = useLingui();
  const megabytes = (bytes: number) =>
    i18n.number(bytes / 1_000_000, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const { name, sentBytes, totalBytes } = sending;
  const sent = megabytes(sentBytes);
  const total = megabytes(totalBytes);
  const reading = sentBytes >= totalBytes;
  return (
    <div className="flex flex-col gap-2 rounded-surface border border-control-edge px-4 py-3">
      <p className="m-0 flex flex-wrap justify-between gap-x-4">
        <span className="mono min-w-0 break-all">{name}</span>
        <span className="text-muted text-sm">
          {reading ? t`The server is reading the file` : t`${sent} / ${total} MB`}
        </span>
      </p>
      <ProgressBar label={t`File sent`} value={sentBytes / totalBytes} size="medium" />
    </div>
  );
}

/** "Upload a file": picks gcode files and hands them on. */
export function UploadButton({
  onFiles,
  isPending,
}: {
  onFiles: (files: File[]) => void;
  isPending: boolean;
}) {
  return (
    <FileTrigger
      acceptedFileTypes={['.gcode', 'text/x-gcode']}
      allowsMultiple
      onSelect={(list) => {
        if (list !== null && list.length > 0) onFiles([...list]);
      }}
    >
      <Button variant="brass" isPending={isPending}>
        <UploadIcon size={16} aria-hidden="true" />
        <Trans>Upload a file</Trans>
      </Button>
    </FileTrigger>
  );
}

/** Takes gcode files dropped anywhere on the page it wraps (screens README 1). */
export function FileDropZone({
  onFiles,
  enabled,
  children,
}: {
  onFiles: (files: File[]) => void;
  enabled: boolean;
  children: ReactNode;
}) {
  const { t } = useLingui();
  if (!enabled) return <>{children}</>;
  return (
    <DropZone
      aria-label={t`Drop gcode files here`}
      className="flex flex-col gap-6 rounded-surface outline-none data-[drop-target]:outline-2 data-[drop-target]:outline-brass-hi data-[drop-target]:outline-dashed"
      onDrop={async (event) => {
        const files = await Promise.all(
          event.items.filter(isFileDropItem).map((item) => item.getFile()),
        );
        if (files.length > 0) onFiles(files);
      }}
    >
      {children}
    </DropZone>
  );
}

/** Says that a file is a version's file already, so nothing was made (frame `link-already`). */
export function AlreadyDialog({
  already,
  thumbnailUrl,
  onClose,
  onOpenPlate,
}: {
  already: AlreadyThere | null;
  thumbnailUrl: string | null;
  onClose: () => void;
  onOpenPlate: (() => void) | null;
}) {
  const { t } = useLingui();
  const number = already?.versionNumber ?? 0;
  const plate = already?.plateName ?? '';
  return (
    <Modal
      title={t`This is version ${number} already`}
      isOpen={already !== null}
      onOpenChange={(open) => !open && onClose()}
    >
      <div className="flex items-center gap-3">
        <FileThumb url={thumbnailUrl} />
        <div className="flex min-w-0 flex-col">
          <span className="font-medium">{t`${plate}, version ${number}`}</span>
          <span className="mono break-all text-meta text-muted">{already?.fileName}</span>
        </div>
      </div>
      <p className="m-0">
        {t`The file is exactly the one version ${number} was made from, so nothing new was made and nothing waits.`}
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="quiet" onPress={onClose}>
          <Trans>Close</Trans>
        </Button>
        {onOpenPlate !== null && (
          <Button variant="plain" onPress={onOpenPlate}>
            <Trans>Open the plate</Trans>
          </Button>
        )}
      </div>
    </Modal>
  );
}
