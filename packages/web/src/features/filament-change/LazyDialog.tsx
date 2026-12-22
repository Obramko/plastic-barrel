import { lazy } from 'react';

/** The filament change dialog, loaded when it first opens. */
export const FilamentChangeDialog = lazy(() =>
  import('./FilamentChangeDialog.tsx').then((module) => ({ default: module.FilamentChangeDialog })),
);
