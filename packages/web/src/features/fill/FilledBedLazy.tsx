import { type ComponentProps, lazy, Suspense } from 'react';

// Only a plate that waits for its first file has this, and it takes the dialog that links files.
const Bed = lazy(() =>
  import('./FilledBed.tsx').then((module) => ({ default: module.FilledBedSection })),
);

/** The bed a plate without a version waits for; see `FilledBed.tsx`. */
export function FilledBedSection(props: ComponentProps<typeof Bed>) {
  return (
    <Suspense fallback={null}>
      <Bed {...props} />
    </Suspense>
  );
}
