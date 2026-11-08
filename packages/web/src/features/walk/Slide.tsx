import { VideoOff } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { WalkButtons as WalkButtonsPosition } from '@plastic-barrel/core';
import { type CSSProperties, type ReactNode, type Ref, useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import type { Device } from '../../app/device.ts';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import type { PrinterListSearch } from '../farm/farmOrder.ts';
import { CameraView, linksToStream, pictureRatio, shownCameras } from '../printer/Cameras.tsx';
import { LightNote } from '../printer/LightControl.tsx';
import type { CameraLight } from '../printer/useCameraLight.ts';
import { SlideState } from './SlideState.tsx';
import {
  BesideButton,
  ButtonRow,
  OverlayButtons,
  PhoneButtons,
  type WalkMoves,
} from './WalkButtons.tsx';

function NoCamera({ hidden }: { hidden: boolean }) {
  return (
    <p className="m-0 flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-control border border-rule border-dashed p-4 text-center text-muted">
      <VideoOff size={20} aria-hidden="true" />
      {hidden ? (
        <Trans>The cameras are hidden in the printer settings.</Trans>
      ) : (
        <Trans>This printer has no camera</Trans>
      )}
    </p>
  );
}

export interface SlideProps {
  printer: PrinterView;
  device: Device;
  /** Where the previous and next buttons sit. */
  position: WalkButtonsPosition;
  /** Null when the list holds only this printer. */
  moves: WalkMoves | null;
  search: PrinterListSearch;
  /** The part of the screen a swipe works on. */
  bodyRef: Ref<HTMLDivElement>;
  onCameraChange?: () => void;
  /** Called when a question on the slide opens and closes. */
  onAsking?: (asking: boolean) => void;
}

/**
 * One printer on the walk-through screen. The buttons are not keyed by printer, so they keep the
 * focus while the camera and the state change under them.
 */
export function Slide({
  printer,
  device,
  position,
  moves,
  search,
  bodyRef,
  onCameraChange,
  onAsking,
}: SlideProps) {
  const { t } = useLingui();
  const { listed, shown } = shownCameras(printer);
  // The choice belongs to one printer: coming back to it starts at the first camera again.
  const [chosen, setChosen] = useState<{ printerId: string; camera: string } | null>(null);
  const [light, setLight] = useState<{ key: string; light: CameraLight } | null>(null);
  if (chosen !== null && chosen.printerId !== printer.id) setChosen(null);
  const chosenName = chosen?.printerId === printer.id ? chosen.camera : undefined;
  const camera = shown.find((candidate) => candidate.name === chosenName) ?? shown[0];
  const key = camera === undefined ? null : `${printer.id}/${camera.name}`;

  const picture =
    camera === undefined || key === null ? (
      <NoCamera hidden={listed.length > 0} />
    ) : (
      <CameraView
        key={key}
        camera={camera}
        printerId={printer.id}
        access={printer.cameraAccess}
        layout="slide"
        onLight={(next) => setLight({ key, light: next })}
      />
    );

  const state: ReactNode = (
    <>
      {shown.length > 1 && camera !== undefined && (
        <InGroupContext.Provider value={true}>
          <SegmentedControl
            label={t`Camera`}
            layout="stacked"
            value={camera.name}
            onChange={(name) => {
              setChosen({ printerId: printer.id, camera: name });
              onCameraChange?.();
            }}
            options={shown.map(({ name }) => ({ id: name, label: name }))}
          />
        </InGroupContext.Provider>
      )}
      {light !== null && light.key === key && light.light.note !== null && (
        <LightNote light={light.light} />
      )}
      <SlideState printer={printer} search={search} onAsking={onAsking} />
    </>
  );

  if (device === 'phone') {
    return (
      <>
        {moves !== null && position === 'above' && <PhoneButtons {...moves} place="above" />}
        <div
          ref={bodyRef}
          className="flex min-h-0 flex-1 touch-pan-y flex-col gap-4 overflow-y-auto p-4 [touch-action:pan-y_pinch-zoom]"
        >
          <div className="relative">
            {picture}
            {moves !== null && position === 'beside' && <OverlayButtons {...moves} />}
          </div>
          {state}
        </div>
        {moves !== null && position === 'below' && <PhoneButtons {...moves} place="below" />}
      </>
    );
  }

  const strips = moves !== null && position === 'beside';
  const row = moves !== null && position !== 'beside';
  // The heights beside the picture in its cell: the button row, and the link to a stream.
  const beside =
    (row ? 3.5 : 0) +
    (camera !== undefined && linksToStream(camera, printer.cameraAccess) ? 3.25 : 0);
  // The picture keeps its shape and is as large as fits; the row of buttons is as wide as it.
  const fit =
    camera === undefined
      ? undefined
      : ({
          width: `min(100%, calc((100cqh - ${beside}rem) * ${pictureRatio(camera)}))`,
        } as CSSProperties);
  return (
    <div
      ref={bodyRef}
      className={`grid min-h-0 flex-1 items-start gap-4 overflow-y-auto p-6 [container-type:size] ${
        strips ? 'grid-cols-[5rem_minmax(0,1fr)_20rem_5rem]' : 'grid-cols-[minmax(0,1fr)_20rem]'
      }`}
    >
      {strips && (
        <BesideButton printer={moves.previous} direction="previous" onPress={moves.onPrevious} />
      )}
      <div className="flex min-w-0 flex-col gap-3" style={fit}>
        {row && position === 'above' && <ButtonRow {...moves} />}
        {picture}
        {row && position === 'below' && <ButtonRow {...moves} />}
      </div>
      <div className="flex min-w-0 flex-col gap-4">{state}</div>
      {strips && <BesideButton printer={moves.next} direction="next" onPress={moves.onNext} />}
    </div>
  );
}
