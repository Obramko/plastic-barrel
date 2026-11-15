import { type ComponentProps, lazy, Suspense } from 'react';

// The project controls take a drop zone, whose drag and drop code is large; pages load them when a
// row or a dialog shows them, not with the page.
const load = () => import('./VersionProject.tsx');
const Cell = lazy(() => load().then((module) => ({ default: module.VersionProjectCell })));
const Field = lazy(() => load().then((module) => ({ default: module.UploadProjectField })));

/** The slicer project of a version in its row; see `VersionProject.tsx`. */
export function VersionProjectCell(props: ComponentProps<typeof Cell>) {
  return (
    <Suspense fallback={null}>
      <Cell {...props} />
    </Suspense>
  );
}

/** The optional project of an upload in "Link the file"; see `VersionProject.tsx`. */
export function UploadProjectField(props: ComponentProps<typeof Field>) {
  return (
    <Suspense fallback={null}>
      <Field {...props} />
    </Suspense>
  );
}
