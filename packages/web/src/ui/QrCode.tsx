import { useMemo } from 'react';
import { encode } from 'uqr';

export interface QrCodeProps {
  /** What the code holds, usually a URL. */
  value: string;
  /** Names the image for screen readers; show the value as text next to it as well. */
  label: string;
  /** Layout only, such as the size; the code scales to fit. */
  className?: string;
}

/**
 * A QR code drawn as one SVG path, dark modules on a white field in either theme so phone cameras
 * read it. Medium error correction and the four-module quiet zone the QR standard asks for; the
 * field stays square, since rounded corners would cut into that zone.
 */
export function QrCode({ value, label, className = '' }: QrCodeProps) {
  const { size, path } = useMemo(() => {
    const qr = encode(value, { ecc: 'M', border: 4 });
    let d = '';
    qr.data.forEach((row, y) => {
      row.forEach((dark, x) => {
        if (dark) d += `M${x} ${y}h1v1h-1z`;
      });
    });
    return { size: qr.size, path: d };
  }, [value]);

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className={`block ${className}`}
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
