import { Printer } from '@carbon/icons-react';

export interface ModelPictureProps {
  /** Where the picture is, or null for none. */
  src: string | null;
  /** Empty when the name next to it already says what it shows. */
  alt?: string;
  /** A size class pair, such as `size-16`. */
  className?: string;
}

/** A square picture of a printer, or a quiet printer mark when there is none. */
export function ModelPicture({ src, alt = '', className = 'size-16' }: ModelPictureProps) {
  return src === null ? (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-control border border-rule text-faint ${className}`}
    >
      <Printer size={20} />
    </span>
  ) : (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      className={`shrink-0 rounded-control border border-rule bg-surface object-contain ${className}`}
    />
  );
}
