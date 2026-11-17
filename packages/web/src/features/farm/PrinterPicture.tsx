import { useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { imageUrl } from '../../app/models.ts';
import { useOpenRuns } from '../printing/useOpenRuns.ts';
import { printPictureUrl } from './jobThumbnail.ts';

/** The picture of what each printer prints or is about to print (`printPictureUrl`), by printer. */
export function usePrintPicture(): (printer: PrinterView) => string | null {
  const runs = useOpenRuns();
  return (printer) => printPictureUrl(printer, runs.get(printer.id));
}

/**
 * The picture beside a printer: `print`, the picture of what it prints, else its photo. A print
 * picture that fails to load, such as that of a plate version without a thumbnail, gives way to the
 * photo. Nothing without either.
 */
export function PrinterPicture({
  printer,
  print,
  className,
}: {
  printer: PrinterView;
  print: string | null;
  className: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const photo = printer.photo === null ? null : imageUrl(printer.photo.id);
  const shown = print !== null && print !== failed ? print : null;
  const src = shown ?? photo;
  if (src === null) return null;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      className={className}
      {...(shown === null ? {} : { onError: () => setFailed(shown) })}
    />
  );
}
