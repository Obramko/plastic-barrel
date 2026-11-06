import { Modal } from '../../ui/Modal.tsx';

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
