import { ZoomIn } from '@carbon/icons-react';
import { Button as AriaButton } from 'react-aria-components';
import { Modal } from '../../ui/Modal.tsx';

/**
 * The button on a picture that opens it large. Its target is 44 px for a finger, but only a small
 * round mark shows, without a border, so it does not cover the picture (owner, 2026-11-10). Place it
 * with `className`; it is absolute.
 */
export function ZoomButton({
  label,
  onPress,
  className = '',
}: {
  label: string;
  onPress: () => void;
  className?: string;
}) {
  return (
    <AriaButton
      aria-label={label}
      onPress={onPress}
      className={`absolute z-1 flex size-11 cursor-pointer items-center justify-center rounded-full outline-brass-hi data-[focus-visible]:outline-2 ${className}`}
    >
      <span className="flex size-6 items-center justify-center rounded-full bg-surface/85 text-text">
        <ZoomIn size={16} aria-hidden="true" />
      </span>
    </AriaButton>
  );
}

/** A file's picture, large, over the page (screens README 5b). Escape closes it. */
export function ThumbnailZoom({
  name,
  url,
  onClose,
}: {
  name: string;
  url: string;
  onClose: () => void;
}) {
  return (
    <Modal
      title={name}
      wide
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <img
        src={url}
        alt={name}
        className="max-h-[70dvh] w-full rounded-control bg-field object-contain"
      />
    </Modal>
  );
}
