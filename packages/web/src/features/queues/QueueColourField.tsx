import { useLingui } from '@lingui/react/macro';
import { useId } from 'react';
import {
  Button as AriaButton,
  Dialog,
  DialogTrigger,
  I18nProvider,
  LabelContext,
  ListBox,
  ListBoxItem,
  Popover,
} from 'react-aria-components';
import { AnyColour, normalHex } from '../../ui/ColourChooser.tsx';
import { FieldLabel } from '../../ui/FieldLabel.tsx';
import { queueColourCss, useQueueSwatches } from './queueColour.ts';

const RING = 'shadow-[inset_0_0_0_2px_var(--color-brass-hi)]';
const DOT = 'size-8 shrink-0 rounded-full border border-control-edge';
/** The "Other colour" mark until a colour of its own is chosen: the palette around a circle. */
const ALL_COLOURS =
  'conic-gradient(var(--color-series-1), var(--color-series-7), var(--color-series-3), var(--color-series-5), var(--color-series-2), var(--color-series-4), var(--color-series-6), var(--color-series-1))';

/**
 * A queue's colour (time bars, owner 24 November): the palette as swatches in the form, one tap
 * each, and "Other colour" last, which opens a shade area, a hue slider and the colour code.
 */
export function QueueColourField({
  value,
  onChange,
}: {
  /** A palette name such as `series-2`, or `#rrggbb`. */
  value: string;
  onChange: (colour: string) => void;
}) {
  const { t, i18n } = useLingui();
  const swatches = useQueueSwatches();
  const labelId = useId();
  const hintId = useId();
  const own = normalHex(value);
  return (
    <div className="flex flex-col gap-1.5">
      <LabelContext.Provider value={{ id: labelId, elementType: 'span' }}>
        <FieldLabel labelSize="small">{t`Colour`}</FieldLabel>
      </LabelContext.Provider>
      <div className="flex flex-wrap items-center gap-1">
        <ListBox
          aria-labelledby={labelId}
          aria-describedby={hintId}
          layout="grid"
          orientation="horizontal"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={own === null ? [value] : []}
          onSelectionChange={(keys) => {
            const [picked] = keys === 'all' ? [] : [...keys];
            if (typeof picked === 'string') onChange(picked);
          }}
          className="flex flex-wrap gap-1 outline-none"
        >
          {swatches.map((swatch) => (
            <ListBoxItem
              key={swatch.id}
              id={swatch.id}
              textValue={swatch.name}
              aria-label={swatch.name}
              className={`flex size-11 cursor-pointer items-center justify-center rounded-full outline-brass-hi data-[selected]:shadow-[inset_0_0_0_2px_var(--color-brass-hi)] data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-1`}
            >
              <span
                aria-hidden="true"
                className={DOT}
                style={{ background: queueColourCss(swatch.id) }}
              />
            </ListBoxItem>
          ))}
        </ListBox>
        <DialogTrigger>
          <AriaButton
            aria-describedby={hintId}
            className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-full pr-3 pl-1.5 text-text outline-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-1 ${own === null ? '' : RING}`}
          >
            <span aria-hidden="true" className={DOT} style={{ background: own ?? ALL_COLOURS }} />
            {t`Other colour`}
          </AriaButton>
          <Popover
            placement="bottom start"
            className="surface max-h-[min(36rem,80dvh)] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto p-3 shadow-surface"
          >
            <Dialog aria-label={t`Other colour`} className="flex flex-col gap-4 outline-none">
              <I18nProvider locale={i18n.locale}>
                <AnyColour
                  value={own}
                  onChange={(hex) => {
                    if (hex !== null) onChange(hex);
                  }}
                />
              </I18nProvider>
            </Dialog>
          </Popover>
        </DialogTrigger>
      </div>
      <p id={hintId} className="m-0 text-meta text-muted">
        {t`The stripe of this queue’s plates on the time bars.`}
      </p>
    </div>
  );
}
