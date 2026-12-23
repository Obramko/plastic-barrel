import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { PictureViewer } from '../../ui/PictureViewer.tsx';
import { usePictureCaption } from '../help/CamerasSeen.tsx';

/**
 * The camera picture a start is held for because something is on the bed (empty bed check spec),
 * with the time it was taken. Nothing for any other check, and nothing when the server has no
 * picture any more: the reason beside it still says what to look for.
 */
export function BedPicture({ printer }: { printer: PrinterView }) {
  return printer.needsCheck?.reason === 'bed_not_empty' ? <Seen printer={printer} /> : null;
}

function Seen({ printer }: { printer: PrinterView }) {
  const api = useApi();
  const caption = usePictureCaption();
  const { data } = useQuery({
    queryKey: ['bed-picture', printer.id],
    queryFn: async () => {
      const answer = await api.GET('/api/printers/{id}/bed-check/picture', {
        params: { path: { id: printer.id } },
        parseAs: 'blob',
      });
      const takenAt = answer.response.headers.get('last-modified');
      if (answer.data === undefined || takenAt === null) return null;
      const blob = answer.data as unknown as Blob;
      // Its size first, so that it shows as large as it may and nothing jumps when it loads.
      const { width, height } = await createImageBitmap(blob);
      return { blob, width, height, takenAt: new Date(takenAt) };
    },
    // The next held start on this printer has a picture of its own.
    gcTime: 0,
  });
  const [src, setSrc] = useState<string | null>(null);
  const blob = data?.blob;
  useEffect(() => {
    if (blob === undefined) return;
    const url = URL.createObjectURL(blob);
    setSrc(url);
    return () => {
      setSrc(null);
      URL.revokeObjectURL(url);
    };
  }, [blob]);
  if (data == null || src === null) return null;
  const { width, height } = data;
  const text = caption(printer.name, data.takenAt);
  return (
    <figure className="m-0 flex flex-col gap-1">
      <PictureViewer picture={{ src, alt: text, width, height }} />
      <figcaption className="text-meta text-muted">{text}</figcaption>
    </figure>
  );
}
