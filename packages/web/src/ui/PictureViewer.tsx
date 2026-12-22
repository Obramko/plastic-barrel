import { Close, Maximize } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { Button as AriaButton, Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { Button } from './Button.tsx';

export interface Picture {
  src: string;
  /** What it shows. */
  alt: string;
  /** Its size, or null when it is known only once the picture is here. */
  width: number | null;
  height: number | null;
}

/** How far a small picture may grow over its own size before it looks blurred. */
const GROWTH_MAX = 2;
/** Until a picture of unknown size is here. */
const UNKNOWN = { width: 512, height: 512 };

/**
 * A small picture that opens over the whole screen on a press. Escape, the cross and a press beside
 * the picture close it. One that does not load leaves nothing behind.
 */
export function PictureViewer({ picture }: { picture: Picture }) {
  const { t } = useLingui();
  const [isOpen, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const { src, alt } = picture;
  const known =
    picture.width === null || picture.height === null
      ? null
      : { width: picture.width, height: picture.height };
  const { width, height } = known ?? loaded ?? UNKNOWN;
  const ratio = width / height;
  if (failed) return null;
  return (
    <>
      <AriaButton
        aria-label={t`Open on the full screen: ${alt}`}
        onPress={() => setOpen(true)}
        className="relative flex max-w-full cursor-zoom-in self-start rounded-control border border-rule bg-transparent p-0"
      >
        <img
          src={src}
          alt=""
          {...known}
          loading="lazy"
          onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
            if (naturalWidth > 0 && naturalHeight > 0)
              setLoaded({ width: naturalWidth, height: naturalHeight });
          }}
          onError={() => setFailed(true)}
          className={`rounded-control ${known === null ? 'size-40 bg-field object-contain' : 'h-auto max-h-56 w-auto max-w-full'}`}
        />
        <span className="absolute right-1 bottom-1 flex rounded-control bg-chrome/80 p-1 text-text">
          <Maximize size={16} aria-hidden="true" />
        </span>
      </AriaButton>
      <ModalOverlay
        isOpen={isOpen}
        onOpenChange={setOpen}
        isDismissable
        className="fixed inset-0 z-30 flex items-center justify-center bg-chrome"
      >
        {/*
         * As large as the picture, so that a press beside it is a press outside. The space above holds
         * the cross, and the same below leaves somewhere to press.
         */}
        <Modal
          style={{
            aspectRatio: ratio,
            width: `min(100%, calc((100dvh - 7rem) * ${ratio}), ${width * GROWTH_MAX}px)`,
          }}
        >
          <Dialog aria-label={alt} className="size-full outline-none">
            <img
              src={src}
              alt={alt}
              width={width}
              height={height}
              className={`size-full ${known === null ? 'rounded-control bg-field' : ''}`}
            />
            <Button
              size="icon"
              onPress={() => setOpen(false)}
              aria-label={t`Close`}
              className="fixed top-[calc(0.5rem+env(safe-area-inset-top))] right-2"
            >
              <Close size={20} aria-hidden="true" />
            </Button>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </>
  );
}
