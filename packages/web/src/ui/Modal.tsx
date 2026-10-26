import { Close } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { Modal as AriaModal, Dialog, Heading, ModalOverlay } from 'react-aria-components';
import { Button } from './Button.tsx';

export interface ModalProps {
  title: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}

/** A dialog over the page. Escape and a click outside close it; focus stays inside while it is open. */
export function Modal({ title, isOpen, onOpenChange, children }: ModalProps) {
  const { t } = useLingui();
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable
      className="fixed inset-0 z-20 flex items-end justify-center bg-[rgb(0_0_0/0.6)] p-0 desk:items-center desk:p-6"
    >
      <AriaModal className="panel max-h-[92dvh] w-full max-w-[480px] overflow-y-auto rounded-b-none desk:rounded-b-panel">
        <Dialog className="flex flex-col gap-5 p-5 outline-none desk:p-6">
          {({ close }) => (
            <>
              <div className="flex items-start justify-between gap-4">
                <Heading slot="title" className="m-0 font-semibold text-[18px]">
                  {title}
                </Heading>
                <Button
                  variant="quiet"
                  onPress={close}
                  aria-label={t`Close`}
                  className="-mt-2 -mr-2 px-2"
                >
                  <Close size={20} aria-hidden="true" />
                </Button>
              </div>
              {children}
            </>
          )}
        </Dialog>
      </AriaModal>
    </ModalOverlay>
  );
}
