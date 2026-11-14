import { Navigate } from '@tanstack/react-router';

/**
 * `/printers`, the kiosk's printers tab (kiosk design, section 5). A kiosk draws it in its own frame;
 * anyone else has the printers on the farm page and is sent there.
 */
export function PrintersPage() {
  return <Navigate to="/" replace />;
}
