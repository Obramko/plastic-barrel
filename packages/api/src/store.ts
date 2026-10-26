import type { FarmNotification, FarmStore, NotificationKind } from '@plastic-barrel/core';
import type {
  NotificationRepository,
  PrinterRepository,
  SystemStateRepository,
} from '@plastic-barrel/db';

/** The core's storage interface, backed by the PostgreSQL repositories. */
export function createFarmStore(deps: {
  printers: PrinterRepository;
  notifications: NotificationRepository;
  system: SystemStateRepository;
}): FarmStore {
  return {
    listPrinters: () => deps.printers.list(),
    getSecret: (id) => deps.printers.getSecret(id),
    saveRuntime: (id, runtime) => deps.printers.updateRuntime(id, runtime),
    markRunning: () => deps.system.markRunning(),
    markStopped: () => deps.system.markStopped(),
    lastVisitAt: () => deps.system.lastVisitAt(),
    saveLastVisitAt: (at) => deps.system.saveLastVisitAt(at),
    async addNotification(notification): Promise<FarmNotification> {
      const stored = await deps.notifications.add({
        kind: notification.kind,
        printerId: notification.printerId,
        printerName: notification.printerName,
        reason: notification.reason,
        createdAt: notification.createdAt,
      });
      return {
        id: stored.id,
        kind: stored.kind as NotificationKind,
        printerId: notification.printerId,
        printerName: stored.printerName,
        reason: notification.reason,
        createdAt: stored.createdAt,
      };
    },
  };
}
