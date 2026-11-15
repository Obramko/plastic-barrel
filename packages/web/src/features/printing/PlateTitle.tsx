import { Information } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { Button } from '../../ui/Button.tsx';
import { type RunTarget, TargetLink } from './RunLink.tsx';

export interface PlateTitleProps {
  /** The plate's name, or the file's name for a print without a plate. */
  name: string;
  /** The file the printer prints, with its folders; null when it is not known. */
  file: string | null;
  /** The plate's version; null for a print without a plate. */
  version: number | null;
  /** The page the name leads to; a plain name without one. */
  target?: RunTarget | null;
  className?: string;
}

/**
 * What a printer prints, by the name a person knows it by. The file and the plate's version are
 * technical, so they wait behind a button beside the name.
 */
export function PlateTitle({
  name,
  file,
  version,
  target = null,
  className = '',
}: PlateTitleProps) {
  const { t } = useLingui();
  const technical = file !== null && (version !== null || file.split('/').at(-1) !== name);
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 ${className}`}>
      {/* The area above and below the name brings the link to 44 px without a taller line. */}
      <TargetLink
        target={target}
        className="relative min-w-0 break-words before:absolute before:-inset-y-2.5 before:inset-x-0 before:content-['']"
      >
        <span className="min-w-0 break-words">{name}</span>
      </TargetLink>
      {technical && (
        <DialogTrigger>
          <Button
            variant="quiet"
            size="icon"
            aria-label={t`File of ${name}`}
            // The button keeps its 44 px target without making the line taller.
            className="-my-3 -mr-3"
          >
            <Information size={16} aria-hidden="true" />
          </Button>
          <Popover
            placement="bottom start"
            className="surface w-72 max-w-[calc(100vw-2rem)] p-4 shadow-surface"
          >
            <Dialog aria-label={t`File of ${name}`} className="flex flex-col gap-3 outline-none">
              <span className="flex flex-col gap-0.5">
                <span className="font-medium text-meta text-muted">
                  <Trans>File</Trans>
                </span>
                <span className="mono break-all">{file}</span>
              </span>
              {version !== null && (
                <span className="flex flex-col gap-0.5">
                  <span className="font-medium text-meta text-muted">
                    <Trans>Plate version</Trans>
                  </span>
                  <span className="mono">{version}</span>
                </span>
              )}
            </Dialog>
          </Popover>
        </DialogTrigger>
      )}
    </span>
  );
}
