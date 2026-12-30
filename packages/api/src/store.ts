import {
  CLOSING_KINDS,
  type CloseReason,
  type FarmNotification,
  type FarmStore,
  NO_OVERRIDES,
  type NotificationKind,
  SHELVES,
  type Shelf,
} from '@plastic-barrel/core';
import type {
  BedMeasurementRepository,
  FarmActionRepository,
  HoldRepository,
  LocationRepository,
  NotificationRecord,
  NotificationRepository,
  OnMyWayRepository,
  PrinterLogRepository,
  PrinterRepository,
  SettingsRepository,
  SpoolHistoryRepository,
  SystemStateRepository,
} from '@plastic-barrel/db';

/** The core's storage interface, backed by the PostgreSQL repositories. */
export function createFarmStore(deps: {
  bedMeasurements: BedMeasurementRepository;
  printers: PrinterRepository;
  locations: LocationRepository;
  notifications: NotificationRepository;
  system: SystemStateRepository;
  printerLog: PrinterLogRepository;
  holds: HoldRepository;
  ways: OnMyWayRepository;
  settings: SettingsRepository;
  spoolHistory: SpoolHistoryRepository;
  actions: FarmActionRepository;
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
    async saveManualFilament(printerId, filament) {
      await deps.printers.setManualFilament(printerId, filament);
    },
    async saveSpoolmanSpool(printerId, spoolId) {
      await deps.printers.setSpoolmanSpool(printerId, spoolId);
    },
    async saveUntracked(printerId, untracked) {
      await deps.printers.setUntracked(printerId, untracked);
    },
    saveTools: (printerId, tools) => deps.printers.setTools(printerId, tools),
    recordSpools: (printerId, loaded, at, cause) =>
      deps.spoolHistory.record(printerId, loaded, at, cause),
    saveRuntime: (id, runtime) => deps.printers.updateRuntime(id, runtime),
    markRunning: () => deps.system.markRunning(),
    markStopped: (stop) => deps.system.markStopped(stop),
    takeLastStop: () => deps.system.takeLastStop(),
    async lastVisits() {
      const visits = new Map<string, Date>();
      for (const location of await deps.locations.list()) {
        if (location.lastVisitAt !== null) visits.set(location.id, location.lastVisitAt);
      }
      return visits;
    },
    saveLastVisitAt: (locationId, at) => deps.locations.saveLastVisitAt(locationId, at),
    async lastPrintStarts() {
      const starts = new Map<string, Date>();
      for (const location of await deps.locations.list()) {
        if (location.lastPrintStartAt !== null) starts.set(location.id, location.lastPrintStartAt);
      }
      return starts;
    },
    saveLastPrintStartAt: (locationId, at) => deps.locations.saveLastPrintStartAt(locationId, at),
    listLocations: () => deps.locations.list(),
    openWarnings: () => deps.printerLog.open(),
    addWarning: (printerId, warning, raisedAt) => deps.printerLog.add(printerId, warning, raisedAt),
    clearWarning: (id, clearedAt) => deps.printerLog.clear(id, clearedAt),
    addLogEvent: async (printerId, event, raisedAt, clearedAt) => {
      await deps.printerLog.addEvent(printerId, event, raisedAt, clearedAt);
    },
    setLogStretch: (printerId, condition, open, at) =>
      deps.printerLog.setStretch(printerId, condition, open, at),
    reviseWarning: (id, change) => deps.printerLog.revise(id, change),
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
    recordAction: (action) => deps.actions.record(action),
    async addNotification(notification): Promise<FarmNotification> {
      const stored = await deps.notifications.add({
        kind: notification.kind,
        printerId: notification.printerId,
        printerName: notification.printerName,
        reason: notification.reason,
        hold: notification.hold,
        bed: notification.bed,
        upload: notification.upload ?? null,
        blockId: notification.blockId,
        runId: notification.runId ?? null,
        recipientIds: notification.recipientIds,
        toGroupChats: notification.toGroupChats,
        toPrivateChats: notification.toPrivateChats,
        privateChatIds: notification.privateChatIds ?? null,
        locationIds: notification.locationIds ?? null,
        shelf: notification.shelf ?? 'now',
        held: notification.held ?? false,
        deliverAt: notification.deliverAt ?? null,
        detail: notification.detail ?? null,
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
        upload: stored.upload,
        blockId: stored.blockId,
        runId: stored.runId,
        recipientIds: stored.recipientIds,
        toGroupChats: stored.toGroupChats,
        toPrivateChats: stored.toPrivateChats,
        privateChatIds: stored.privateChatIds,
        locationIds: stored.locationIds,
        ...routeFields(stored),
        createdAt: stored.createdAt,
        closedAt: null,
        closedReason: null,
      };
    },
    async openNotifications(): Promise<FarmNotification[]> {
      return (await deps.notifications.open(CLOSING_KINDS)).map(farmNotificationOf);
    },
    closeNotifications: (ids, reason, at) => deps.notifications.close(ids, reason, at),
    correctClosing: (id, reason) => deps.notifications.correctClosing(id, reason),
  };
}

/** A stored notification as the farm carries it. */
export function farmNotificationOf(stored: NotificationRecord): FarmNotification {
  return {
    id: stored.id,
    kind: stored.kind as NotificationKind,
    printerId: stored.printerId,
    printerName: stored.printerName,
    reason: stored.reason,
    hold: stored.hold,
    bed: stored.bed,
    upload: stored.upload,
    blockId: stored.blockId,
    runId: stored.runId,
    recipientIds: stored.recipientIds,
    toGroupChats: stored.toGroupChats,
    toPrivateChats: stored.toPrivateChats,
    privateChatIds: stored.privateChatIds,
    locationIds: stored.locationIds,
    ...routeFields(stored),
    createdAt: stored.createdAt,
    closedAt: stored.closedAt,
    closedReason: stored.closedReason as CloseReason | null,
  };
}

/** The route of a stored notification as the farm carries it. */
export function routeFields(stored: {
  shelf: string;
  held: boolean;
  deliverAt: Date | null;
  detail: string | null;
}): Pick<FarmNotification, 'shelf' | 'held' | 'deliverAt' | 'detail'> {
  return {
    shelf: (SHELVES as readonly string[]).includes(stored.shelf) ? (stored.shelf as Shelf) : 'now',
    held: stored.held,
    deliverAt: stored.deliverAt,
    detail: stored.detail,
  };
}
