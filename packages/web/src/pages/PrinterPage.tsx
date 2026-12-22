import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { PrinterDetail } from '../features/printer/PrinterDetail.tsx';

export function PrinterPage() {
  const { printerId } = useParams({ from: '/printers/$printerId' });
  const { tab, run, ...search } = useSearch({ from: '/printers/$printerId' });
  const navigate = useNavigate({ from: '/printers/$printerId' });
  // A new key per printer, so moving between printers starts each page fresh.
  return (
    <PrinterDetail
      key={printerId}
      printerId={printerId}
      tab={tab ?? 'overview'}
      search={search}
      {...(run === undefined ? {} : { run })}
      // Switching tabs replaces the address, so Back leaves the printer instead of the tab.
      onTabChange={(next) =>
        void navigate({
          search: next === 'overview' ? search : { ...search, tab: next },
          replace: true,
        })
      }
    />
  );
}
