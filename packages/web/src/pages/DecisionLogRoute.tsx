import { useSearch } from '@tanstack/react-router';
import { DecisionLogPage } from '../features/scheduler/DecisionLogPage.tsx';

/** Production > Scheduler > Decision log (rethink spec 12.2). */
export function DecisionLogRoute() {
  const search = useSearch({ from: '/decision-log' });
  return <DecisionLogPage search={search} />;
}
