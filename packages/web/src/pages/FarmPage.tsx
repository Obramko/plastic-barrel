import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect } from 'react';
import { FarmOverview } from '../features/farm/FarmOverview.tsx';
import { activeFilters, type PrinterListSearch } from '../features/farm/farmFilters.ts';
import { storedFilters, storeFilters } from '../features/farm/filterMemory.ts';

export function FarmPage() {
  const search = useSearch({ from: '/' });
  const navigate = useNavigate({ from: '/' });
  // Opened without filters in its address, the page takes the ones this browser used last; opened
  // with some, it remembers them (farm filters spec {4.2}). Only on opening: clearing the filters later
  // must not bring them back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on opening only.
  useEffect(() => {
    if (activeFilters(search) > 0) {
      storeFilters(search);
      return;
    }
    const remembered = storedFilters();
    if (activeFilters(remembered) > 0) void navigate({ search: remembered, replace: true });
  }, []);
  return (
    <FarmOverview
      search={search}
      // A change replaces the address, so Back leaves the farm instead of the filter.
      onSearchChange={(next: PrinterListSearch) => {
        storeFilters(next);
        void navigate({ search: next, replace: true });
      }}
    />
  );
}
