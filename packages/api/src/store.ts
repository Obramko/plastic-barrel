import {
  type FarmNotification,
  type FarmStore,
  NO_OVERRIDES,
  type NotificationKind,
} from '@plastic-barrel/core';
import type {
  BedMeasurementRepository,
  HoldRepository,
  NotificationRepository,
  OnMyWayRepository,
  PrinterLogRepository,
  PrinterRepository,
  SettingsRepository,
  SystemStateRepository,
} from '@plastic-barrel/db';

/** The core's storage interface, backed by the PostgreSQL repositories. */
export function createFarmStore(deps: {
  bedMeasurements: BedMeasurementRepository;
  printers: PrinterRepository;
  notifications: NotificationRepository;
  system: SystemStateRepository;
  printerLog: PrinterLogRepository;
  holds: HoldRepository;
  ways: OnMyWayRepository;
  settings: SettingsRepository;
}): FarmStore {
  return {
    async listPrinters() {
      const printers = await deps.printers.list();
      const overrides = await deps.settings.printerOverrides(printers);
      return printers.map((printer) => ({
        ...printer,
        overrides: overrides.get(printer.id) ?? NO_OVERRIDES,
      }));
    },
    getSecret: (id) => deps.printers.getSecret(id),
    saveRuntime: (id, runtime) => deps.printers.updateRuntime(id, runtime),
    markRunning: () => deps.system.markRunning(),
    markStopped: () => deps.system.markStopped(),
    lastVisitAt: () => deps.system.lastVisitAt(),
    saveLastVisitAt: (at) => deps.system.saveLastVisitAt(at),
    openWarnings: () => deps.printerLog.open(),
    addWarning: (printerId, warning, raisedAt) => deps.printerLog.add(printerId, warning, raisedAt),
    clearWarning: (id, clearedAt) => deps.printerLog.clear(id, clearedAt),
    retitleWarning: (id, subject) => deps.printerLog.retitle(id, subject),
    addBedMeasurement: (measurement) => deps.bedMeasurements.add(measurement),
    latestBedMeasurements: (printerId) => deps.bedMeasurements.latest(printerId),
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
        bed: notification.bed,
        createdAt: notification.createdAt,
      });
      return {
        id: stored.id,
        kind: stored.kind as NotificationKind,
        printerId: notification.printerId,
        printerName: stored.printerName,
        reason: notification.reason,
        hold: stored.hold,
        bed: stored.bed,
        createdAt: stored.createdAt,
      };
    },
  };
}
