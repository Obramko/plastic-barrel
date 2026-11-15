import { type ComponentProps, lazy, Suspense } from 'react';

// Few plates have slicer links; the plate page loads the line on its own, not with the page.
const Links = lazy(() =>
  import('./SlicerLinks.tsx').then((module) => ({ default: module.SlicerLinks })),
);

/** The slicer plates linked to a plate; see `SlicerLinks.tsx`. */
export function SlicerLinks(props: ComponentProps<typeof Links>) {
  return (
    <Suspense fallback={null}>
      <Links {...props} />
    </Suspense>
  );
}
