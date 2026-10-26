import type { FarmNotification, FarmStore, NotificationKind } from '@plastic-barrel/core';
import type {
  HoldRepository,
  NotificationRepository,
  OnMyWayRepository,
  PrinterLogRepository,
  PrinterRepository,
  SystemStateRepository,
} from '@plastic-barrel/db';

/** The core's storage interface, backed by the PostgreSQL repositories. */
export function createFarmStore(deps: {
  printers: PrinterRepository;
  notifications: NotificationRepository;
  system: SystemStateRepository;
  printerLog: PrinterLogRepository;
  holds: HoldRepository;
  ways: OnMyWayRepository;
}): FarmStore {
  return {
    listPrinters: () => deps.printers.list(),
    getSecret: (id) => deps.printers.getSecret(id),
    saveRuntime: (id, runtime) => deps.printers.updateRuntime(id, runtime),
    markRunning: () => deps.system.markRunning(),
    markStopped: () => deps.system.markStopped(),
    lastVisitAt: () => deps.system.lastVisitAt(),
    saveLastVisitAt: (at) => deps.system.saveLastVisitAt(at),
    openWarnings: () => deps.printerLog.open(),
    addWarning: (printerId, warning, raisedAt) => deps.printerLog.add(printerId, warning, raisedAt),
    clearWarning: (id, clearedAt) => deps.printerLog.clear(id, clearedAt),
    openHold: () => deps.holds.open(),
    startHold: (hold) => deps.holds.start(hold),
    changeHold: (id, changes) => deps.holds.change(id, changes),
    endHold: (id, ended) => deps.holds.end(id, ended),
    openOnMyWay: () => deps.ways.open(),
    lastMissedOnMyWayAt: () => deps.ways.lastMissedAt(),
    startOnMyWay: (way) => deps.ways.start(way),
    endOnMyWay: (id, ended) => deps.ways.end(id, ended),
    async addNotification(notification): Promise<FarmNotification> {
      const stored = await deps.notifications.add({
        kind: notification.kind,
        printerId: notification.printerId,
        printerName: notification.printerName,
        reason: notification.reason,
        hold: notification.hold,
        createdAt: notification.createdAt,
      });
      return {
        id: stored.id,
        kind: stored.kind as NotificationKind,
        printerId: notification.printerId,
        printerName: stored.printerName,
        reason: notification.reason,
        hold: stored.hold,
        createdAt: stored.createdAt,
      };
    },
  };
}
