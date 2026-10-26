import { Upload } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { FileTrigger } from 'react-aria-components';
import { Alert } from './Alert.tsx';
import { Button } from './Button.tsx';

export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
/** The server's limit for one picture. */
export const PICTURE_LIMIT = 5 * 1024 * 1024;

export interface PictureUploadProps {
  label: string;
  /** Uploads the file; resolves to a message when it failed, or null when it is done. */
  onFile: (file: File) => Promise<string | null>;
}

/** A button that picks a PNG, JPEG or WebP picture and uploads it, with what came of it. */
export function PictureUpload({ label, onFile }: PictureUploadProps) {
  const { t } = useLingui();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    if (!PICTURE_TYPES.includes(file.type)) {
      setError(t`Pick a PNG, JPEG or WebP picture.`);
      return;
    }
    if (file.size > PICTURE_LIMIT) {
      setError(t`The picture is larger than 5 MB. Pick a smaller one.`);
      return;
    }
    setPending(true);
    try {
      setError(await onFile(file));
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <FileTrigger
        acceptedFileTypes={PICTURE_TYPES}
        onSelect={(files) => {
          const file = files?.[0];
          if (file !== undefined) void upload(file);
        }}
      >
        <Button isPending={pending}>
          {!pending && <Upload size={16} aria-hidden="true" />}
          {label}
        </Button>
      </FileTrigger>
      {error !== null && (
        <Alert tone="error">
          <Trans>The picture was not saved.</Trans> {error}
        </Alert>
      )}
    </div>
  );
}
