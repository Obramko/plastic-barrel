import { Camera as CameraIcon, Image } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { FileTrigger } from 'react-aria-components';
import type { PrinterView } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { PICTURE_TYPES } from '../../ui/PictureUpload.tsx';
import { shownCameras } from '../printer/Cameras.tsx';
import { cameraPicture, redrawn } from './photo.ts';

type Camera = PrinterView['cameras'][number];

const PICTURE_CLASS = 'max-h-60 max-w-full self-start rounded-control border border-rule';

/**
 * A photo to send with the next question: one the person picks, or a picture of the printer's camera,
 * which they see first and agree to each time (explain spec, "Photos"). Nothing is sent from here.
 */
export function QuestionPhoto({
  photo,
  onChange,
  onComing,
  printer,
  goesTo,
}: {
  /** The attached photo as a `data:` address. */
  photo: string | null;
  onChange: (photo: string | null) => void;
  /** Whether a picked file is being made ready; a question waits for it. */
  onComing: (isComing: boolean) => void;
  /** Whose cameras may give a picture; none without it. */
  printer?: PrinterView | undefined;
  /** The name of the AI connection the photo goes to. */
  goesTo: string;
}) {
  const { t } = useLingui();
  const [working, setWorking] = useState<string | null>(null);
  const [seen, setSeen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cameras =
    printer === undefined
      ? []
      : shownCameras(printer).shown.filter(({ snapshotUrl }) => snapshotUrl !== null);

  async function make(key: string, picture: Promise<string | null>, failure: string) {
    setError(null);
    setWorking(key);
    const made = await picture;
    setWorking(null);
    if (made === null) setError(failure);
    return made;
  }

  async function look(camera: Camera) {
    if (printer === undefined) return;
    setSeen(
      await make(
        camera.name,
        cameraPicture(printer.id, camera),
        t`The camera gave no picture. Try again in a moment.`,
      ),
    );
  }

  if (photo !== null) {
    return (
      <div className="flex flex-col gap-2">
        <img src={photo} alt={t`Attached to the question`} className={PICTURE_CLASS} />
        <Button variant="quiet" className="self-start" onPress={() => onChange(null)}>
          <Trans>Remove the photo</Trans>
        </Button>
      </div>
    );
  }
  if (seen !== null) {
    return (
      <div className="flex flex-col gap-2">
        <img src={seen} alt={t`What the camera sees now`} className={PICTURE_CLASS} />
        <p className="m-0">
          <Trans>
            If you attach this picture, it goes to {goesTo} with your question. Check that nobody
            and nothing private is in it.
          </Trans>
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            onPress={() => {
              onChange(seen);
              setSeen(null);
            }}
          >
            <Trans>Attach this picture</Trans>
          </Button>
          <Button variant="quiet" onPress={() => setSeen(null)}>
            <Trans>Discard</Trans>
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <FileTrigger
          acceptedFileTypes={PICTURE_TYPES}
          onSelect={(files) => {
            const file = files?.[0];
            if (file === undefined) return;
            onComing(true);
            void make('file', redrawn(file), t`Pick a PNG, JPEG or WebP picture.`).then((made) => {
              onComing(false);
              if (made !== null) onChange(made);
            });
          }}
        >
          <Button isPending={working === 'file'} isDisabled={working !== null}>
            {working !== 'file' && <Image size={16} aria-hidden="true" />}
            <Trans>Add photo</Trans>
          </Button>
        </FileTrigger>
        {cameras.map((camera) => {
          const { name } = camera;
          return (
            <Button
              key={name}
              isPending={working === name}
              isDisabled={working !== null}
              onPress={() => void look(camera)}
            >
              {working !== name && <CameraIcon size={16} aria-hidden="true" />}
              {cameras.length === 1 ? (
                <Trans>Picture from the camera</Trans>
              ) : (
                <Trans>Picture from {name}</Trans>
              )}
            </Button>
          );
        })}
      </div>
      {error !== null && <Alert tone="error">{error}</Alert>}
    </div>
  );
}
