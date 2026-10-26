import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { imageUrl, pictureBody } from '../../app/models.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { PictureUpload } from '../../ui/PictureUpload.tsx';
import { Section } from '../../ui/Section.tsx';
import { ModelPicture } from '../models/ModelPicture.tsx';

/**
 * What the printer looks like (spec 3.2c): its own photo, else its model's picture. A photo replaces
 * the picture on this printer only; removing it brings the model's picture back.
 */
export function PrinterPhotoSection({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { photo } = printer;
  const name = printer.name;

  function show(view: PrinterView) {
    queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, view));
  }

  async function upload(file: File): Promise<string | null> {
    const { data, error: failure } = await api.PUT('/api/printers/{id}/photo', {
      params: { path: { id: printer.id } },
      ...pictureBody(file),
    });
    if (data === undefined) return errorMessage(failure);
    show(data);
    return null;
  }

  async function removePhoto() {
    setPending(true);
    setError(null);
    try {
      const { data, error: failure } = await api.DELETE('/api/printers/{id}/photo', {
        params: { path: { id: printer.id } },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The server did not remove the photo.`);
      } else {
        show(data);
      }
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Section title={t`Photo`}>
      <div className="flex flex-wrap items-start gap-4">
        <ModelPicture
          src={photo === null ? null : imageUrl(photo.id)}
          alt={photo === null ? '' : t`Photo of ${name}`}
          className="size-40"
        />
        <div className="flex max-w-prose flex-col gap-3">
          <p className="m-0 text-muted">
            {photo === null ? (
              <Trans>
                No photo yet. Upload one, or give the printer a profile whose model has a picture.
              </Trans>
            ) : photo.inherited ? (
              <Trans>
                The picture of the printer’s model. A photo of this printer replaces it.
              </Trans>
            ) : (
              <Trans>A photo of this printer.</Trans>
            )}
          </p>
          <PictureUpload
            label={photo === null || photo.inherited ? t`Upload a photo` : t`Replace the photo`}
            onFile={upload}
          />
          {photo !== null && !photo.inherited && (
            <div>
              <Button variant="quiet" isPending={pending} onPress={() => void removePhoto()}>
                <Trans>Remove the photo</Trans>
              </Button>
            </div>
          )}
          {error !== null && <Alert tone="error">{error}</Alert>}
        </div>
      </div>
    </Section>
  );
}
