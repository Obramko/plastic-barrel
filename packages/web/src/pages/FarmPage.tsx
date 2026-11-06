import { useNavigate, useSearch } from '@tanstack/react-router';
import { FarmOverview } from '../features/farm/FarmOverview.tsx';

export function FarmPage() {
  const { tag } = useSearch({ from: '/' });
  const navigate = useNavigate({ from: '/' });
  return (
    <FarmOverview
      tag={tag}
      // Choosing a tag replaces the address, so Back leaves the farm instead of the filter.
      onTagChange={(next) =>
        void navigate({ search: next === undefined ? {} : { tag: next }, replace: true })
      }
    />
  );
}
