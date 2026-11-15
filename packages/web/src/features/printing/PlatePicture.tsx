import { Document } from '@carbon/icons-react';
import { useState } from 'react';

/** A version's thumbnail, or an empty frame for a file without one or a picture that fails. */
export function PlatePicture({
  url,
  className = 'size-11',
  lazy = false,
}: {
  url: string | null;
  className?: string;
  /** Loads the picture only once it nears the screen, for long lists. */
  lazy?: boolean;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const frame = `${className} shrink-0 rounded-control border border-rule bg-surface`;
  return url === null || failed === url ? (
    <span aria-hidden="true" className={`${frame} flex items-center justify-center text-faint`}>
      <Document size={20} />
    </span>
  ) : (
    <img
      src={url}
      alt=""
      {...(lazy ? { loading: 'lazy' as const } : {})}
      className={`${frame} object-contain`}
      onError={() => setFailed(url)}
    />
  );
}
