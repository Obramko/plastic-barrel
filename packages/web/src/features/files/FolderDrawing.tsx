import { Folder } from '@carbon/icons-react';

/**
 * A folder's card picture: up to four pictures of what is inside, in a drawn folder; the plain
 * folder icon without pictures.
 */
export function FolderDrawing({ urls }: { urls: readonly string[] }) {
  if (urls.length === 0) return <Folder size={32} aria-hidden="true" />;
  return (
    <span className="relative block h-full w-full max-w-40">
      <svg
        viewBox="0 0 156 112"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="absolute inset-0 size-full fill-none stroke-current"
      >
        <path
          vectorEffect="non-scaling-stroke"
          strokeWidth="1.5"
          d="M6 2h40c2 0 3 1 4 2l10 10h90c2 0 4 2 4 4v88c0 2-2 4-4 4H6c-2 0-4-2-4-4V6c0-2 2-4 4-4z"
        />
      </svg>
      <span className="absolute inset-x-3 top-5 bottom-2 grid grid-cols-2 grid-rows-2 gap-1">
        {urls.map((url) => (
          <img
            key={url}
            src={url}
            alt=""
            loading="lazy"
            className="size-full min-h-0 rounded-sm object-contain"
          />
        ))}
      </span>
    </span>
  );
}
