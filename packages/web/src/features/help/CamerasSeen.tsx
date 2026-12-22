import { Trans, useLingui } from '@lingui/react/macro';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { PictureViewer } from '../../ui/PictureViewer.tsx';
import type { QuestionAnswer } from './queries.ts';

/**
 * What the cameras of printers saw when the question was answered. The picture is in the answer
 * itself, so it stays the same however old the answer gets, and its time stands under it.
 */
export function CamerasSeen({ cameras }: { cameras: QuestionAnswer['cameras'] }) {
  const { t } = useLingui();
  const dates = useDates();
  const now = useNow(60_000);
  return cameras.map(({ printer, image, width, height, takenAt, failure }) => {
    if (image === null || takenAt === null) {
      return (
        <p key={printer} className="m-0">
          {failure === 'no_camera' ? (
            <Trans>{printer} has no camera to show.</Trans>
          ) : (
            <Trans>{printer}’s camera gave no picture.</Trans>
          )}
        </p>
      );
    }
    const at = new Date(takenAt);
    const time =
      dates.day(at) === dates.day(now)
        ? dates.time(at)
        : `${dates.format(at, { day: 'numeric', month: 'short' })}, ${dates.time(at)}`;
    const caption = t`${printer}’s camera, ${time}`;
    return (
      <figure key={printer} className="m-0 flex flex-col gap-1">
        <PictureViewer picture={{ src: image, alt: caption, width, height }} />
        <figcaption className="text-meta text-muted">{caption}</figcaption>
      </figure>
    );
  });
}
