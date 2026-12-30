import cookie from '@fastify/cookie';
import swagger from '@fastify/swagger';
import { checkConnection } from '@plastic-barrel/adapter-ai';
import { assertAllowedAddress } from '@plastic-barrel/adapter-wled';
import {
  AI_LIMIT_MS,
  BED_SETTING_KEYS,
  bedLevelSettingsOf,
  type CatalogSource,
  CLOSING_KINDS,
  type Clock,
  ConfigBackups,
  callSafely,
  DEFAULT_FARM_CONFIG_SETTINGS,
  type DocSection,
  effectiveSettings,
  FarmConfigSync,
  type FarmHooks,
  type FarmRuntime,
  type LightDriver,
  type LightService,
  localDate,
  localToInstant,
  nozzleHeat,
  PRINTER_SETTING_KEYS,
  readyEntriesOf,
  type Scheduler,
  type ShiftResolver,
  player as simplePlayer,
  timerScheduler,
  visitReadyOf,
  zoneOf,
} from '@plastic-barrel/core';
import {
  type AccountRepository,
  type AiClientRepository,
  type AiConnectionRepository,
  type BedMeasurementRepository,
  type CameraFeedRepository,
  type CatalogInputRepository,
  type ChannelMessageRepository,
  type ChannelRepository,
  type ColourRepository,
  type ConfigBackupRepository,
  type CustomerRepository,
  type DistributionRepository,
  type EffectRepository,
  type ExternalServiceRepository,
  type FarmSecretRepository,
  type FilamentChangeRepository,
  type FilamentCurveRepository,
  type FileStore,
  type FillBedRepository,
  type FillJobRepository,
  type HeaterActionRepository,
  type IdentityRepository,
  IMAGE_MEDIA_TYPES,
  type KioskRepository,
  type LightRepository,
  type LocationRepository,
  type NotificationRepository,
  type OrderRepository,
  type OutsideSchedulerRepository,
  type PartMergeRepository,
  type PartRepository,
  type PasskeyRepository,
  type PasswordResetRepository,
  type PauseRepository,
  type PlaceRepository,
  type PlateFileRepository,
  type PlateRepository,
  type PlateUploadRepository,
  type PlateVersionProjectRepository,
  type PlateVersionSettingsRepository,
  type PlayerDecisionRepository,
  type PowerSourceRepository,
  type PrintBlockRepository,
  type PrinterDowntimeRepository,
  type PrinterFileRepository,
  type PrinterHistoryRepository,
  type PrinterLogRepository,
  type PrinterModelRepository,
  type PrinterRepository,
  type PrinterStatsRepository,
  type PrintRunRepository,
  type ProductRepository,
  type ProposalRepository,
  type PushDeviceRepository,
  type QueueRepository,
  type QuietHoursRepository,
  type RejectReasonRepository,
  type ScheduleRepository,
  type SchedulerModeChangeRepository,
  type SearchRepository,
  type SettingsRepository,
  type ShiftEndQuestionRepository,
  type SlicerEndpointRepository,
  type SlicerPlateLinkRepository,
  type SystemStateRepository,
  type TeamRepository,
} from '@plastic-barrel/db';
import Fastify, { type FastifyInstance } from 'fastify';
import Type from 'typebox';
import { AccountChanges } from './account-changes.ts';
import { AiClientAccess } from './ai-clients/access.ts';
import { ClientDocuments, type FetchDocument } from './ai-clients/client-document.ts';
import { ClientSignIn } from './ai-clients/sign-in.ts';
import { FarmTools } from './ai-clients/tools.ts';
import { AiKeyWatch } from './ai-key-watch.ts';
import { GOOGLE_ISSUER, GoogleSignIn, type OidcIssuer } from './auth/google.ts';
import { Passkeys } from './auth/passkeys.ts';
import { registerAuth } from './auth/plugin.ts';
import { SignInThrottle } from './auth/sign-in-throttle.ts';
import type { FarmBackups } from './backup/farm-backups.ts';
import { BedMeasureRuns } from './bed-measure.ts';
import { feedLight, startCameraFeeds } from './camera-feeds.ts';
import { CameraProxy } from './camera-proxy.ts';
import { CatalogService } from './catalog.ts';
import { CatalogInputSource } from './catalog-input.ts';
import {
  type AccessTokenMinter,
  GoogleChatCredentials,
  googleTokenMinter,
} from './channel-credentials.ts';
import { PlateClearing } from './clearing.ts';
import { CommandDesk } from './commands/desk.ts';
import { CommandReader } from './commands/reader.ts';
import { tapDebugLog } from './debug-taps.ts';
import { DeliveryLog } from './delivery-log.ts';
import { MoonrakerDispatcher } from './dispatcher.ts';
import { docsInlineScriptHashes, registerDocsSite } from './docs-site.ts';
import { DowntimeRecorder } from './downtime-recorder.ts';
import { fail, registerErrorHandler } from './errors.ts';
import { type EventsPace, registerEvents } from './events.ts';
import { FilamentChanges } from './filament-change.ts';
import { filePolicy } from './file-policy.ts';
import { RepackService, repackTarget } from './file-repack.ts';
import { registerUploadParsers } from './files.ts';
import { startFillChild } from './fill/child-process.ts';
import { FillJobs } from './fill/fill-jobs.ts';
import { ForecastRunner } from './forecast-runner.ts';
import { readHealth, watchLoopDelay } from './health.ts';
import { HeatWatch } from './heat-watch.ts';
import { HistoryImport } from './history-import.ts';
import { Imagined } from './imagined.ts';
import { shownBy, showsPrinter } from './kiosk-shows.ts';
import { startLights } from './lights.ts';
import { filamentNames } from './link-suggestions.ts';
import { type LocationHistoryDeps, locationHistory } from './location-history.ts';
import { isDebugCategory, LogBook } from './log-book.ts';
import { LoopEnds } from './loop-ends.ts';
import { NotificationChanges } from './notification-changes.ts';
import { NowRepeats } from './now-repeats.ts';
import { OneOffStarts } from './one-off-start.ts';
import { withConditionSchemas } from './openapi-conditions.ts';
import { OutsideRequests } from './outside-requests.ts';
import type { PermissionRegistry } from './permissions.ts';
import { confirmDetails, playerCheck, readOnce } from './player-check.ts';
import type { ImagineDeps } from './player-forecast.ts';
import { PlayerInputs, rowsRefusingSpool } from './player-input.ts';
import { followPlayerTriggers, PlayerRuntime } from './player-runtime.ts';
import { createFarmPower } from './power.ts';
import { heatToTakeOver } from './preparation-heat.ts';
import { announcePresence, presenceStretches } from './presence.ts';
import type { PresenceInputs } from './presence-inputs.ts';
import { PrintBlocks } from './print-blocks.ts';
import { PrinterStarts } from './print-start.ts';
import { PrintTimeBackfill } from './print-time-backfill.ts';
import { PrinterControl } from './printer-control.ts';
import { PrinterDensities } from './printer-densities.ts';
import { PrinterDistributions } from './printer-distributions.ts';
import { PrinterEventStats } from './printer-events.ts';
import { PrinterFileService } from './printer-files.ts';
import { PrinterStorage, sweepPrinterStorage } from './printer-storage.ts';
import { ProjectService } from './projects.ts';
import { PushKeys } from './push/keys.ts';
import { PushNotifier } from './push/push-notifier.ts';
import { type PushSend, sendPush } from './push/send.ts';
import { answerLight, cameraShots } from './questions/cameras.ts';
import { QuestionDesk, type QuestionDeskDeps } from './questions/desk.ts';
import { type FactsDeps, type SubjectFacts, subjectFacts } from './questions/facts.ts';
import { detailedSubject } from './questions/subject.ts';
import { QueueOutlook } from './queue-outlook.ts';
import { QuietHoursService } from './quiet-hours.ts';
import { Readers } from './read-as.ts';
import {
  holdAudience,
  notificationAudiences,
  settingsManagers,
  shiftResolver,
} from './recipients.ts';
import { Reconciler } from './reconciler.ts';
import { nameOfUser } from './redact.ts';
import { type RepeatOutlook, Repeats, type RepeatsDeps } from './repeat.ts';
import { RestartAfterPrint } from './restart-after-print.ts';
import { aiClientRoutes } from './routes/ai-clients.ts';
import { aiConnectionRoutes, colourAi, partAi, servingAi } from './routes/ai-connections.ts';
import { archiveRoutes } from './routes/archive.ts';
import { authRoutes } from './routes/auth.ts';
import { googleAuthRoutes } from './routes/auth-google.ts';
import { backupRoutes } from './routes/backup.ts';
import { bedMeasurementRoutes } from './routes/bed-measurements.ts';
import { cameraFeedRoutes } from './routes/camera-feeds.ts';
import { cameraLeaseRoutes } from './routes/camera-leases.ts';
import { cameraRoutes } from './routes/cameras.ts';
import { catalogRoutes } from './routes/catalog.ts';
import { channelClearRoutes } from './routes/channel-clear.ts';
import { channelControlRoutes } from './routes/channel-control.ts';
import { channelCredentialRoutes } from './routes/channel-credentials.ts';
import { channelRecordRoutes } from './routes/channel-record.ts';
import { channelRoutes } from './routes/channels.ts';
import { chatReportRoutes } from './routes/chat-reports.ts';
import { colourSuggestionRoutes } from './routes/colour-suggestions.ts';
import { colourRoutes } from './routes/colours.ts';
import { configBackupRoutes } from './routes/config-backups.ts';
import { customerRoutes } from './routes/customers.ts';
import { dispatcherMessageRoutes } from './routes/dispatcher-messages.ts';
import { distributionRoutes } from './routes/distributions.ts';
import { externalServiceRoutes } from './routes/external-services.ts';
import { farewellRoutes } from './routes/farewells.ts';
import { filamentChangeRoutes } from './routes/filament-change.ts';
import { type DensityCorrectionLog, filamentDensityRoutes } from './routes/filament-density.ts';
import { filamentEffectRoutes } from './routes/filament-effects.ts';
import { fileRepackRoutes } from './routes/file-repack.ts';
import { fillRoutes } from './routes/fills.ts';
import { githubTokenRoutes } from './routes/github-token.ts';
import { googleSettingsRoutes } from './routes/google-settings.ts';
import { holdRoutes } from './routes/hold.ts';
import { imageRoutes } from './routes/images.ts';
import { kioskPairingRoutes } from './routes/kiosk-pairing.ts';
import { kioskRoutes } from './routes/kiosks.ts';
import { lightRoutes } from './routes/lights.ts';
import { locationHistoryRoutes } from './routes/location-history.ts';
import { locationRoutes } from './routes/locations.ts';
import { mcpRoutes } from './routes/mcp.ts';
import { notificationRoutes } from './routes/notifications.ts';
import { oauthRoutes } from './routes/oauth.ts';
import { orderRoutes } from './routes/orders.ts';
import { partSuggestionRoutes } from './routes/part-suggestions.ts';
import { partRoutes } from './routes/parts.ts';
import { passkeyRoutes } from './routes/passkeys.ts';
import { passwordResetRoutes } from './routes/password-reset.ts';
import { pauseRoutes } from './routes/pauses.ts';
import { permissionRoutes } from './routes/permissions.ts';
import { placeRoutes } from './routes/places.ts';
import { plateFileRoutes } from './routes/plate-files.ts';
import { plateFillRoutes } from './routes/plate-fill.ts';
import { PROJECT_MEDIA_TYPES, plateProjectRoutes } from './routes/plate-projects.ts';
import { plateVersionSettingsRoutes } from './routes/plate-version-settings.ts';
import { plateVersionRoutes } from './routes/plate-versions.ts';
import { plateRoutes } from './routes/plates.ts';
import { powerSourceRoutes } from './routes/power-sources.ts';
import { presenceRoutes } from './routes/presence.ts';
import { presenceCalendarRoutes } from './routes/presence-calendar.ts';
import { printBlockRoutes } from './routes/print-blocks.ts';
import { printRunRoutes } from './routes/print-runs.ts';
import { printStartRoutes } from './routes/print-start.ts';
import { printerControlRoutes } from './routes/printer-control.ts';
import { printerGcodeFileRoutes } from './routes/printer-gcode-files.ts';
import { printerModelRoutes } from './routes/printer-models.ts';
import { printerPathRoutes } from './routes/printer-path.ts';
import { printerStatsRoutes } from './routes/printer-stats.ts';
import { printerRoutes } from './routes/printers.ts';
import { productRoutes } from './routes/products.ts';
import { proposalRoutes } from './routes/proposals.ts';
import { pushRoutes } from './routes/push.ts';
import { questionRoutes } from './routes/questions.ts';
import { queueForecastRoutes } from './routes/queue-forecast.ts';
import { queueRoutes } from './routes/queues.ts';
import { quietHoursRoutes } from './routes/quiet-hours.ts';
import { readRoutes, refuseReadsWithoutJson } from './routes/reads.ts';
import { rejectRoutes } from './routes/rejects.ts';
import { roleRoutes } from './routes/roles.ts';
import { runOutcomeRoutes } from './routes/runs-outcome.ts';
import { scheduleWeekRoutes } from './routes/schedule-week.ts';
import { schedulerRoutes } from './routes/scheduler.ts';
import { schedulerImagineRoutes } from './routes/scheduler-imagine.ts';
import { schedulerModeRoutes } from './routes/scheduler-mode.ts';
import { schedulerRequestRoutes } from './routes/scheduler-requests.ts';
import { outsideSchedulerRoutes } from './routes/schedulers.ts';
import { scheduleRoutes } from './routes/schedules.ts';
import { searchRoutes } from './routes/search.ts';
import { serviceFileRoutes } from './routes/service-files.ts';
import { settingOverrideRoutes } from './routes/setting-overrides.ts';
import { settingsRoutes } from './routes/settings.ts';
import { shiftEndQuestionRoutes } from './routes/shift-end-questions.ts';
import { slicerRoutes } from './routes/slicer.ts';
import { slicerEndpointRoutes } from './routes/slicer-endpoints.ts';
import { slicerFarmRoutes } from './routes/slicer-farm.ts';
import { slicerPlateLinkRoutes } from './routes/slicer-plate-links.ts';
import { type SpoolHistoryLog, spoolHistoryRoutes } from './routes/spool-history.ts';
import { spoolListRoutes } from './routes/spool-list.ts';
import { spoolRoutes } from './routes/spools.ts';
import { stopExplanationRoutes } from './routes/stop-explanations.ts';
import { systemRoutes } from './routes/system.ts';
import { teamRoutes } from './routes/teams.ts';
import { tokenRoutes } from './routes/tokens.ts';
import { uploadSessionRoutes } from './routes/upload-sessions.ts';
import { GCODE_MEDIA_TYPES, uploadRoutes } from './routes/uploads.ts';
import { userRoutes } from './routes/users.ts';
import { versionFileCleanupRoutes } from './routes/version-file-cleanup.ts';
import { visitRoutes } from './routes/visit.ts';
import { planInForce, visitMessageRoutes } from './routes/visit-messages.ts';
import { currentForecast, visitForecastRoutes } from './routes/visits-forecast.ts';
import { RunOutcomes } from './run-outcomes.ts';
import { followRunProgress } from './run-progress.ts';
import { RunTracker } from './run-tracker.ts';
import { type RunoutReplacementDeps, RunoutReplacements } from './runout-replacement.ts';
import { heldByHeat, SchedulerInputs } from './scheduler-input.ts';
import { SchedulerModeSwitch } from './scheduler-mode.ts';
import { schedulerNext, visitWaits } from './scheduler-next.ts';
import { compileOnFirstUse } from './schema-compilers.ts';
import { registerSecurityHeaders } from './security-headers.ts';
import { ServiceActions, ServiceFiles } from './service-files.ts';
import { SettingsService } from './settings.ts';
import { ShiftEndFeed } from './shift-end-feed.ts';
import { ShiftEndQuestions } from './shift-end-questions.ts';
import { loadSlicerPlugin, type SlicerPlugin } from './slicer-plugin.ts';
import { SpoolChangeWatch } from './spool-change-watch.ts';
import { SpoolHistoryFill } from './spool-history-fill.ts';
import { SpoolRunouts, startRunouts } from './spool-runout.ts';
import { SpoolSettling } from './spool-settling.ts';
import { type SpoolWeightStore, SpoolWeights } from './spool-weights.ts';
import { createSpoolmanClient, parseSpoolmanUrl } from './spoolman-client.ts';
import { createSpoolmanDirectory, type SpoolmanTarget } from './spoolman-directory.ts';
import { oneOffReading, startChecks } from './start-checks.ts';
import { registerWebApp } from './static.ts';
import { closeAnsweredConnections } from './stop.ts';
import { StopExplanations } from './stop-explanations.ts';
import { farmNotificationOf } from './store.ts';
import { locationForecast, timeBars } from './time-bars.ts';
import type { TrustedProxies } from './trusted-proxies.ts';
import { UploadSessions } from './upload-sessions.ts';
import { UploadService } from './uploads.ts';
import { VERSION } from './version.ts';
import type { VersionFileCleanup } from './version-file-cleanup.ts';
import { refreshOnMyWayChanges, VisitCalls } from './visit-calls.ts';
import { type VisitStartsDeps, withPlayerStartsNow } from './visit-forecast-starts.ts';
import { VisitPreparation } from './visit-prep.ts';
import { WAIT_HEAT_LOOK_MS, WaitHeat } from './wait-heat.ts';
import { namedWaitingPlates } from './waiting-plates.ts';
import { readWebBuildId } from './web-build.ts';
import { countedArchive, weighedDirectory } from './weighed-directory.ts';

export interface AppDeps {
  /** Every permission the farm knows; the same registry gives the admin role its permissions. */
  permissions: PermissionRegistry;
  farm: FarmRuntime;
  hooks: FarmHooks;
  accounts: AccountRepository;
  channels: ChannelRepository;
  /** People's quiet hours for chat notifications (spec 4.8.3a). */
  quietHours: QuietHoursRepository;
  printers: PrinterRepository;
  places: PlaceRepository;
  locations: LocationRepository;
  powerSources: PowerSourceRepository;
  /** The catalog of M2a: customers, parts with their colours, products with their BOM lines. */
  customers: CustomerRepository;
  /** Finds orders and the catalog by name for the quick search. */
  search: SearchRepository;
  parts: PartRepository;
  partMerges: PartMergeRepository;
  products: ProductRepository;
  /** Orders (M2a spec 2.6, scheduler rethink spec 9). */
  orders: OrderRepository;
  /** What the scheduler's catalog input is read from (M2a spec section 7). */
  catalogInputs: CatalogInputRepository;
  /** Queues and the printers that serve them (M2c spec 3.4). */
  queues: QueueRepository;
  /** Plates and their versions (M2a spec 2.5). */
  plates: PlateRepository;
  /** Files that came in and wait to become plate versions (M2b spec 2.1). */
  uploads: PlateUploadRepository;
  /** The files and objects of plate versions (M2b spec 2.5). */
  plateFiles: PlateFileRepository;
  versionCleanup: VersionFileCleanup;
  /** The slicer settings of plate versions (plate version slicer settings design). */
  versionSettings: PlateVersionSettingsRepository;
  versionProjects: PlateVersionProjectRepository;
  /** Slicer plates linked to farm plates (OrcaSlicer plugin design, release 2). */
  slicerLinks: SlicerPlateLinkRepository;
  fillBeds: FillBedRepository;
  /** The searches for filled beds that the server runs. */
  fillJobs: FillJobRepository;
  /** Where those searches read and write projects: a folder in the disk backend's `tmp/`. */
  fillDir: string;
  printerFiles: PrinterFileRepository;
  distributions: DistributionRepository;
  /** Print runs with their allocations and filaments (M2b spec 4). */
  runs: PrintRunRepository;
  /** Whether the farm keeps `plastic-barrel.cfg` on its printers (F213); true when left out. */
  farmConfig?: boolean;
  /** The slicer endpoints of printer profiles (M2b spec 2.6). */
  slicerEndpoints: SlicerEndpointRepository;
  /** Named colours and filament profiles with their Spoolman filaments (M2a spec 2.4). */
  colours: ColourRepository;
  /** The effects of filaments, such as matte (filament effects spec). */
  effects: EffectRepository;
  /** The filament densities the farm wrote to Spoolman (spec 12.3). */
  densityCorrections: DensityCorrectionLog;
  /** Which spool sat on which printer and tool, from when to when (spec 4.5.13). */
  spoolHistory: SpoolHistoryLog;
  /** What the farm knows of the weight of each Spoolman spool. */
  spoolWeights: SpoolWeightStore;
  /** The actions recorded at the farm (notifications plan R2), read back by location and time. */
  farmActions: RunoutReplacementDeps['farmActions'] & LocationHistoryDeps['farmActions'];
  /** Each run's filament use over its print and the runout it predicted (spec 4.5.14). */
  filamentCurves: FilamentCurveRepository;
  /** The farm's external services: its one Spoolman (M2a plan R2). */
  externalServices: ExternalServiceRepository;
  printBlocks: PrintBlockRepository;
  /** Every change of the scheduler's mode (scheduler switch spec 7.1). */
  schedulerModeChanges: SchedulerModeChangeRepository;
  /** The scheduler's decision log (scheduler rethink spec 12.2). */
  playerDecisions: PlayerDecisionRepository;
  /** The registrations of outside schedulers (scheduler rethink spec 11.6h). */
  outsideSchedulers: OutsideSchedulerRepository;
  /** Pauses of queues, rows, parts and products (scheduler rethink spec 11.7). */
  pauses: PauseRepository;
  /** Teams of people that queue conditions name (teams spec). */
  teams: TeamRepository;
  /** The guided filament changes under way. */
  filamentChanges: FilamentChangeRepository;
  schedules: ScheduleRepository;
  /** The questions until when a person on site stays (shift-end spec 11.2). */
  shiftEndQuestions: ShiftEndQuestionRepository;
  models: PrinterModelRepository;
  /** Stored files (file storage design); routes that take or send files use it. */
  files: FileStore;
  /** Where uploads in parts keep their bytes: a folder in the disk backend's `tmp/`. */
  uploadSessionsDir: string;
  /** Downloading the farm and restoring an archive into an empty one (backup and restore design, 6). */
  backups: FarmBackups;
  secrets: FarmSecretRepository;
  /** AI connections and the uses that pick them (colour suggestions spec, "AI connections"). */
  aiConnections: AiConnectionRepository;
  /** The AI clients people let read the farm, and their tokens. */
  aiClients: AiClientRepository;
  /** How the server reads what an AI client says about itself; the internet unless a test fakes it. */
  fetchClientDocument?: FetchDocument;
  /** How the server reaches AI providers; the real network unless a test fakes it. */
  aiFetch?: typeof fetch;
  /** How long the farm waits for an AI; `AI_LIMIT_MS` unless a test shortens it. */
  aiLimitMs?: number;
  /** Outside accounts, such as Google accounts, linked to users (Google spec 5). */
  identities: IdentityRepository;
  /** One-time links that set a new password (accounts spec 4). */
  passwordResets: PasswordResetRepository;
  /** Passkeys people sign in with (accounts spec 5). */
  passkeys: PasskeyRepository;
  /** The OpenID Connect issuer of sign-in with Google; Google itself unless a test fakes it. */
  googleIssuer?: OidcIssuer;
  /** Exchanges the Chat app's service account key for a token; Google itself unless a test fakes it. */
  googleTokenMinter?: AccessTokenMinter;
  /** Printer databases models can be imported from (ADR 0012); none by default. */
  catalogs?: CatalogSource[];
  notifications: NotificationRepository;
  /** What channels sent and what people pressed in them (notifications plan R2). */
  channelRecord: ChannelMessageRepository;
  /** What people asked the farm for in plain words (bot commands spec). */
  proposals: ProposalRepository;
  /** The browsers people turned push notifications on in (Web Push spec). */
  pushDevices: PushDeviceRepository;
  /** Sends a push message; calls the browser's push service by default, a fake one in tests. */
  pushSend?: PushSend;
  printerLog: PrinterLogRepository;
  /** Every command to a heater (notifications plan R24). */
  heaterActions: HeaterActionRepository;
  bedMeasurements: BedMeasurementRepository;
  printerStats: PrinterStatsRepository;
  /** Why parts are rejected: the farm's list (reject reasons spec 2). */
  rejectReasons: RejectReasonRepository;
  /** Each printer's own job history, read once into the farm. */
  printerHistory: PrinterHistoryRepository;
  printerDowntime: PrinterDowntimeRepository;
  configBackups: ConfigBackupRepository;
  settings: SettingsRepository;
  /** Facts about the manager itself, such as which printers' print times were read back. */
  system: SystemStateRepository;
  clock: Clock;
  /** Set the Secure flag on the session cookie (behind HTTPS). */
  cookieSecure: boolean;
  logger?: boolean;
  /**
   * Where the server's log lines go with `logger` on, such as `LogBook.stream(process.stdout)`;
   * standard output by default.
   */
  logStream?: { write(line: string): void };
  /** The recent log and the debug categories (F74); a fresh one by default. */
  logBook?: LogBook;
  /** The commit the image was built from (`PB_COMMIT`), for the health view and the log export. */
  commit?: string | null;
  /**
   * The farm's public address from the server's environment (`PB_WEB_URL`); null or left out when
   * the "Public address" farm setting holds it.
   */
  publicUrl?: string | null;
  /**
   * When the routes' schemas compile: all of them while the server starts (the default), so a
   * schema that does not compile stops the start, or each on its route's first use, which starts
   * a server that answers only a few routes much faster.
   */
  schemaCompilation?: 'at-start' | 'on-first-use';
  /**
   * The proxies whose `X-Forwarded-For` names the client (`PB_TRUSTED_PROXIES`); none by default,
   * so the client is the peer of the connection.
   */
  trustedProxies?: TrustedProxies;
  /** How often open event streams re-check their credentials; 30 s by default. */
  eventsRecheckMs?: number;
  /** How often event streams send printer readings and the visit forecast; see `EventsPace`. */
  eventsPace?: EventsPace;
  /** A built web app to serve at `/`, or null to serve only the API. */
  webDist?: string | null;
  /** The built docs site to serve at `/docs/`, or null to serve none. */
  docsDist?: string | null;
  /** The sections of the user documentation that questions search (`loadPages`). */
  docsPages?: readonly DocSection[];
  /** Where the docs site serves its screenshots, for answers that show one; none unless given. */
  docsScreenshots?: QuestionDeskDeps['screenshots'];
  /** The facts of the printer or print a question is about; the farm's own by default. */
  subjectFacts?: SubjectFacts;
  /** How long the facts of a question may take to collect; 10 seconds. */
  collectMs?: number;
  /**
   * The OrcaSlicer plugin the farm serves; read from `packages/orca-plugin` by default, null to serve
   * none.
   */
  slicerPlugin?: SlicerPlugin | null;
  /** How many holders of each role are kiosk accounts; counted from `kiosks` by default. */
  kioskCounts?: () => Promise<ReadonlyMap<string, number>>;
  /** Kiosks and their screens (kiosk design). */
  kiosks: KioskRepository;
  /** How often the configuration backup schedule is checked; once a minute by default. */
  configBackupCheckMs?: number;
  /** Lights on models, profiles and printers, shared lights and manual modes (camera light spec). */
  lights: LightRepository;
  /** The cameras other apps watch through the farm (cameras in other apps spec). */
  cameraFeeds: CameraFeedRepository;
  /** The timers lights and print starts run on; the real ones by default, a fake one in tests. */
  /** Hands a test the app's own keeper of spool weights and what settles them in Spoolman. */
  onSpoolSettling?: (settling: SpoolSettling, weights: SpoolWeights) => void;
  /** Told the running services, for tests that reach them. */
  onDistributions?: (service: PrinterDistributions, files: PrinterFileService) => void;
  lightSchedule?: Scheduler;
  /** Hears the scheduler at work once it is built; tests wait for its runs. */
  onPlayer?: (player: PlayerRuntime) => void;
  /** Called with the print starts once they run, for tests that start prints directly. */
  onPrintStarts?: (starts: PrinterStarts) => void;
  /** Called with the starts of one-off files with nobody at the dialog, for tests that start one. */
  onOneOffStarts?: (starts: OneOffStarts) => void;
  /**
   * Called with the service that takes uploads in once it exists, so the server's hourly file
   * cleanup can remove the one-off files the farm no longer keeps first.
   */
  onUploadService?: (uploads: UploadService) => void;
  /** Hears the service of printer control once it exists, for tests and extensions. */
  onPrinterControl?: (control: PrinterControl) => void;
  /** Hears the service of guided filament changes once it exists, for tests. */
  onFilamentChange?: (changes: FilamentChanges) => void;
  /** Called with the plate clearing once it runs, for tests that clear as a printer or a bot does. */
  onClearing?: (clearing: PlateClearing) => void;
  /** Called with the repeats once they exist, for tests that ask what a repeat would meet. */
  onRepeats?: (repeats: Repeats) => void;
  /** Called with the service files once they run, for tests that bring a printer up to date directly. */
  onServiceFiles?: (serviceFiles: ServiceFiles) => void;
  /** Hands out the reconciler, for tests that reconcile a printer at a chosen moment. */
  onReconciler?: (reconciler: Reconciler) => void;
  /** Hands out the run tracker, for tests that decide about the passes of a print themselves. */
  onTracker?: (tracker: RunTracker) => void;
  /**
   * Lifts the private-network limit of WLED over HTTP (`PB_ALLOW_PUBLIC_LIGHT_ADDRESSES`); off by
   * default, and the web interface cannot change it.
   */
  allowPublicLightAddresses?: boolean;
  /** Called with the questions until when once they run, for tests that feed them directly. */
  onShiftEnds?: (questions: ShiftEndQuestions) => void;
  /** Called with the light service once it runs, for tests that drive it directly. */
  onLights?: (lights: LightService) => void;
  /** A driver for WLED over HTTP; the real one, with the network limits, by default. */
  wledDriver?: (address: string) => LightDriver;
}

/**
 * Keeps the farm values of the settings a model and a printer may override equal to the farm
 * settings, now and after every change.
 */
async function followFarmSettings(
  app: FastifyInstance,
  farm: FarmRuntime,
  settings: SettingsService,
): Promise<void> {
  const apply = async () => {
    const effective = effectiveSettings(await settings.farm(), {});
    await farm.setFarmSettings(
      Object.fromEntries(PRINTER_SETTING_KEYS.map((key) => [key, effective[key]])),
    );
  };
  await apply();
  const stop = settings.onChange((change) => {
    if (change.userId !== null) return;
    apply().catch((error: unknown) =>
      app.log.warn({ error }, 'Could not apply the new farm settings'),
    );
  });
  app.addHook('onClose', async () => stop());
}

/**
 * Backs up every printer's configuration files (spec 4.15) on the farm's schedule, now and after every
 * change of the farm settings, until the app closes.
 */
async function startConfigBackups(
  app: FastifyInstance,
  deps: AppDeps,
  settings: SettingsService,
): Promise<ConfigBackups> {
  const backups = new ConfigBackups({
    files: deps.farm,
    store: {
      latest: (printerId) => deps.configBackups.latest(printerId),
      save: (printerId, takenAt, versions, keep) =>
        deps.configBackups.save(printerId, takenAt, versions, keep),
      logChange: async (printerId, paths, at) => {
        await deps.printerLog.addEvent(
          printerId,
          { condition: 'config_changed', subject: paths.join(', ') },
          at,
        );
      },
      logUnread: async (printerId, paths, at) => {
        await deps.printerLog.addEvent(
          printerId,
          { condition: 'config_unread', subject: paths.join(', ') },
          at,
        );
      },
    },
    hooks: deps.hooks,
    clock: deps.clock,
    onError: (error, printerId) =>
      app.log.warn({ err: error, printerId }, 'Could not back up the configuration files'),
    ...(deps.configBackupCheckMs === undefined ? {} : { checkMs: deps.configBackupCheckMs }),
  });
  const apply = async () => {
    const effective = effectiveSettings(await settings.farm(), {});
    backups.setSchedule({
      intervalH: effective.configBackupIntervalH,
      keepVersions: effective.configBackupKeepVersions,
    });
  };
  await apply();
  const stop = settings.onChange((change) => {
    if (change.userId !== null) return;
    apply().catch((error: unknown) =>
      app.log.warn({ error }, 'Could not apply the new backup schedule'),
    );
  });
  backups.start();
  app.addHook('onClose', async () => {
    stop();
    await backups.stop();
  });
  return backups;
}

/** Prunes the record of sent messages and presses to the farm's `deliveryLogDays`, daily. */
async function startDeliveryLog(
  app: FastifyInstance,
  deps: AppDeps,
  settings: SettingsService,
): Promise<void> {
  const log = new DeliveryLog({
    clock: deps.clock,
    days: async () => effectiveSettings(await settings.farm(), {}).deliveryLogDays,
    prune: (before) => deps.channelRecord.pruneBefore(before),
    onError: (error) => app.log.warn({ error }, 'Could not prune the record of sent messages'),
  });
  await log.start();
  app.addHook('onClose', () => log.stop());
}

/** What an AI may read of the farm, one that people connect or the bot's own. */
function farmTools(
  app: FastifyInstance,
  deps: AppDeps,
  settings: SettingsService,
  facts: FactsDeps,
): FarmTools {
  return new FarmTools({
    facts,
    farm: deps.farm,
    printers: deps.printers,
    runs: deps.runs,
    pages: deps.docsPages ?? [],
    siteUrl: async () => effectiveSettings(await settings.farm(), {}).publicUrl.replace(/\/+$/, ''),
    clock: deps.clock,
    onError: (error, what) => app.log.warn({ error }, `Could not read ${what} for an AI`),
  });
}

/** The farm for the AI clients people connect: `/mcp`, their connections, and a daily clean-up. */
async function startAiClients(
  app: FastifyInstance,
  deps: AppDeps,
  settings: SettingsService,
  tools: FarmTools,
): Promise<void> {
  const { aiClients: clients, accounts, clock } = deps;
  const access = new AiClientAccess({ clients, accounts, settings, routes: app.routeTable, clock });
  mcpRoutes(app, { access, tools, clock });
  const documents = new ClientDocuments({
    clock,
    ...(deps.fetchClientDocument && { fetchDocument: deps.fetchClientDocument }),
  });
  const signIn = new ClientSignIn({
    access,
    clients,
    documents,
    clock,
    record: (what, whose) => app.log.info(whose, what),
  });
  await oauthRoutes(app, { access, signIn });
  aiClientRoutes(app, { access, clients, signIn, clock });
  const prune = () =>
    clients
      .prune(clock.now())
      .catch((error: unknown) => app.log.warn({ error }, 'Could not prune the AI client tokens'));
  await prune();
  const daily = setInterval(prune, 24 * 3600_000);
  daily.unref();
  app.addHook('onClose', async () => clearInterval(daily));
}

/**
 * The call of each location's next visit (notifications design 5), rebuilt from the record after
 * a restart, its feed for channels and the answers to it.
 */
async function startVisitCalls(
  app: FastifyInstance,
  deps: Omit<AppDeps, 'settings'> & {
    settings: SettingsService;
    blocks: PrintBlocks;
    presenceInputs: PresenceInputs;
    quiet: QuietHoursService;
    /** The nozzle temperature a visit's preparation heats a printer to, once it runs. */
    heating: (printerId: string) => number | null;
    /** What a repeat of a printer's last print would meet, once the repeats exist. */
    repeatOutlook: (printerId: string) => Promise<RepeatOutlook | null>;
    push: PushNotifier;
  },
): Promise<VisitCalls> {
  const onSite = shiftResolver({ presenceInputs: deps.presenceInputs, settings: deps.settings });
  const calls = new VisitCalls({
    clock: deps.clock,
    locations: () => deps.farm.locations().map((location) => location.id),
    plan: async (locationId, now) => {
      const { plan, settings } = await planInForce(deps, locationId, now);
      return {
        plan,
        values: {
          gatherS: settings.visitCallGatherMin * 60,
          intervalS: settings.visitIntervalMin * 60,
          idleAllowance: settings.visitIdleAllowance,
          turnS: settings.visitCallTurnMin * 60,
          nearS: settings.visitNextNearMin * 60,
        },
      };
    },
    waiting: async (locationId, now) => {
      const views = deps.farm.views().filter((view) => view.location.id === locationId);
      return readyEntriesOf(views, now, { blocks: deps.blocks.inForce() })
        .ready.filter((entry) => entry.readyAt <= now)
        .map((entry) => entry.id);
    },
    lastVisitAt: (locationId) => deps.farm.lastVisitAt(locationId),
    onMyWay: (locationId) => deps.farm.onMyWay(locationId),
    onSite,
    actionsToday: async (locationId, now) => {
      const farmZone = effectiveSettings(await deps.settings.farm(), {}).timeZone;
      const location = deps.farm.locations().find((candidate) => candidate.id === locationId);
      const zone = location === undefined ? farmZone : zoneOf(location, farmZone);
      return deps.farmActions.since(
        locationId,
        localToInstant(localDate(now, zone), '00:00', zone),
      );
    },
    actionsSince: (locationId, from) => deps.farmActions.since(locationId, from),
    printing: (printerId) => {
      const state = deps.farm.view(printerId)?.state;
      return state === 'heating' || state === 'printing';
    },
    quiet: async (userId, at) => (await deps.quiet.quietAt(userId, at)) !== null,
    history: (from) => deps.channelRecord.between(from, null),
    openPauses: () => deps.notifications.open(['print_paused', 'filament_change_needed']),
    visitDone: (locationId) => deps.farm.visitDone(locationId),
    cancelPostponed: async (way) => {
      if (way.userId !== null) await deps.farm.cancelOnMyWay(way.userId, way.locationId);
    },
    declinedByAll: async (call) => {
      const names = call.printerIds.map((id) => deps.farm.view(id)?.name ?? '').filter(Boolean);
      await deps.farm.announce(
        'visit_declined',
        names.join(', '),
        { recipientIds: null, toGroupChats: false },
        { locationIds: [call.locationId] },
      );
    },
    onError: (error) => app.log.warn({ error }, 'Could not follow the call of a visit'),
    afterPass: () => void deps.push.followCalls(calls),
  });
  await calls
    .restore()
    .catch((error: unknown) =>
      app.log.warn({ error }, 'Could not rebuild the calls of the visits'),
    );
  calls.start();
  app.addHook('onClose', () => calls.stop());
  refreshOnMyWayChanges(deps.hooks, calls, (error) =>
    app.log.warn({ error }, 'Could not follow the call of a visit'),
  );
  visitMessageRoutes(app, {
    ...deps,
    onSite,
    visitCalls: calls,
  });
  farewellRoutes(app, { ...deps, onSite, visitCalls: calls });
  return calls;
}

/**
 * Gets the farm ready for the person on the way (preparation spec): lights and paused nozzles,
 * taken back when nobody comes. It goes on after a restart from the open answer, the last action
 * and the heats recorded in `heater_actions`.
 */
async function startVisitPreparation(
  app: FastifyInstance,
  deps: Omit<AppDeps, 'settings'> & {
    settings: SettingsService;
    blocks: PrintBlocks;
    lightService: LightService;
    dispatcher: MoonrakerDispatcher;
    printSchedule: Scheduler;
  },
): Promise<VisitPreparation> {
  const { farm, dispatcher, settings } = deps;
  const preparation = new VisitPreparation({
    clock: deps.clock,
    hooks: deps.hooks,
    schedule: deps.printSchedule,
    locations: () => farm.locations().map((location) => location.id),
    views: (locationId) => farm.views().filter((view) => view.location.id === locationId),
    view: (printerId) => farm.view(printerId),
    onMyWay: (locationId) => farm.onMyWay(locationId),
    blocks: () => deps.blocks.inForce(),
    lights: deps.lightService,
    heat: {
      setNozzle: async (printerId, heater, targetC) => {
        const heat = await dispatcher.setNozzle(printerId, heater, targetC);
        app.log.info(
          { printerId, heater, targetC, foundC: heat.foundC },
          'Heating a paused nozzle for a visit',
        );
        return heat;
      },
      takeNozzleBack: async (heat, spoolReplaced) => {
        const result = await dispatcher.takeNozzleBack(heat, spoolReplaced);
        app.log.info({ ...heat, spoolReplaced, result }, 'Took the heat of a visit back');
        return result;
      },
    },
    heatOf: async (view) => {
      const run = await deps.runs.open(view.id);
      const version =
        run?.versionId === null || run === null ? null : await deps.plates.version(run.versionId);
      return nozzleHeat(view, run, version);
    },
    nozzleHeatOn: (printerId) => farm.printerSettings(printerId)?.visitNozzleHeat.value === 'on',
    lightsOn: async (userId) => {
      const mine = userId === null ? {} : await settings.mine(userId);
      return effectiveSettings(await settings.farm(), mine).visitLights === 'on';
    },
    prepHeats: (since) => deps.heaterActions.prepHeats(since),
    actionsSince: (locationId, from) => deps.farmActions.since(locationId, from),
    onError: (error) => app.log.warn({ err: error }, 'Could not get the farm ready for a visit'),
  });
  await preparation
    .restore()
    .catch((error: unknown) =>
      app.log.warn({ err: error }, 'Could not pick up the preparation of a visit'),
    );
  app.addHook('onClose', () => preparation.stop());
  return preparation;
}

/**
 * Push on people's own devices (Web Push spec): hears the notifications the event stream hears. A
 * send is started and left to itself, so a slow push service never holds the farm up.
 */
async function startPush(
  app: FastifyInstance,
  deps: Omit<AppDeps, 'settings'> & { settings: SettingsService; quiet: QuietHoursService },
  pushKeys: PushKeys,
): Promise<PushNotifier> {
  const { hooks } = deps;
  const push = new PushNotifier({
    ...deps,
    schedule: deps.lightSchedule ?? timerScheduler,
    devices: deps.pushDevices,
    record: deps.channelRecord,
    keys: pushKeys,
    send: deps.pushSend ?? sendPush,
    onError: (error) => app.log.warn({ err: error }, 'Could not send a push notification'),
  });
  hooks.notification.tapPromise('push', async (notification) => {
    void push.tell(notification);
  });
  hooks.notificationClosed.tapPromise('push', async (notification) => {
    void push.close(notification);
  });
  hooks.notificationRepeat.tapPromise('push', async (repeat) => {
    void push.repeat(repeat);
  });
  app.addHook('onClose', () => push.stop());
  await deps.notifications
    .open(CLOSING_KINDS)
    .then((open) => push.start(open.map(farmNotificationOf)))
    .catch((error: unknown) =>
      app.log.warn({ err: error }, 'Could not pick up the push notifications that waited'),
    );
  return push;
}

/** Sends a Now notification once more when it is still open after 15 minutes (plan R17). */
function startNowRepeats(
  app: FastifyInstance,
  deps: AppDeps,
  onSite: ShiftResolver,
  calls: VisitCalls,
): void {
  const repeats = new NowRepeats({
    clock: deps.clock,
    open: async () => (await deps.notifications.open(CLOSING_KINDS)).map(farmNotificationOf),
    locationOf: (printerId) => deps.farm.view(printerId)?.location.id ?? null,
    onSite,
    answered: (locationId, printerId) => calls.answered(locationId, printerId),
    repeat: (repeat) => deps.hooks.notificationRepeat.promise(repeat),
    onError: (error) => app.log.warn({ error }, 'Could not repeat a notification'),
  });
  repeats.start();
  app.addHook('onClose', () => repeats.stop());
}

/** Says "Change the spool now" before the last person leaves (spool runout warning design). */
function startSpoolChangeWatch(
  app: FastifyInstance,
  deps: AppDeps,
  settings: SettingsService,
  presenceInputs: PresenceInputs,
): void {
  const watch = new SpoolChangeWatch({
    ...deps,
    settings,
    presence: () => presenceInputs.recentPresence(),
    onSite: shiftResolver({ presenceInputs, settings }),
    onError: (error) => app.log.warn({ error }, 'Could not look for spools to change'),
  });
  watch.start();
  app.addHook('onClose', () => watch.stop());
}

/**
 * Keeps the open print blocks and the farm settings they depend on in memory (scheduler spec 5):
 * read now and again after every change of the farm settings.
 */
async function followPrintBlocks(
  app: FastifyInstance,
  blocks: PrintBlocks,
  settings: SettingsService,
): Promise<void> {
  await blocks.load();
  const stop = settings.onChange((change) => {
    if (change.userId !== null) return;
    blocks.load().then(
      () => blocks.schedule.refresh(),
      (error: unknown) =>
        app.log.warn({ error }, 'Could not apply the new farm settings to blocks'),
    );
  });
  app.addHook('onClose', async () => stop());
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const proxies = deps.trustedProxies;
  const startedAt = deps.clock.now();
  const logBook = deps.logBook ?? new LogBook({ clock: deps.clock });
  logBook.setCategories((await deps.system.debugCategories()).filter(isDebugCategory));
  const app = Fastify({
    logger:
      deps.logger === true && deps.logStream !== undefined
        ? { level: 'info', stream: deps.logStream }
        : (deps.logger ?? false),
    // A function, so a proxy named by host name is trusted at the address it has now.
    trustProxy: proxies?.any ? (address: string) => proxies.trusts(address) : false,
    ...(deps.schemaCompilation === 'on-first-use'
      ? { schemaController: { compilersFactory: compileOnFirstUse() } }
      : {}),
  });
  closeAnsweredConnections(app);
  const signInThrottle = new SignInThrottle({
    clock: deps.clock,
    onLock: ({ account, address, until }) =>
      app.log.warn(
        { account, address, until: until.toISOString() },
        account === null
          ? 'Locked password checks from an address after too many failures across accounts'
          : 'Locked password checks for an account from an address after too many failures',
      ),
  });
  const settings = new SettingsService(
    deps.settings,
    deps.clock,
    deps.publicUrl == null ? {} : { publicUrl: deps.publicUrl },
  );
  const notificationChanges = new NotificationChanges();
  const accountChanges = new AccountChanges();
  // An import or a first file fills in the profile's thumbnail sizes, which the service files follow.
  const profileValuesFilled = () => settings.overridesChanged();
  const catalog = new CatalogService({
    ...deps,
    sources: deps.catalogs ?? [],
    log: app.log,
    profileValuesFilled,
  });
  const connectSpoolman = (target: SpoolmanTarget) => createSpoolmanClient(target);
  // Spoolman as it is: only what works out and writes the corrections reads it.
  const rawSpoolman = createSpoolmanDirectory({
    spoolman: async () => {
      const service = await deps.externalServices.spoolman();
      if (service === null) return null;
      const password =
        service.username === null ? null : await deps.secrets.get('spoolman_password');
      return { url: service.url, username: service.username, password };
    },
    connect: connectSpoolman,
    clock: deps.clock,
  });
  const printerDensities = new PrinterDensities({
    spoolman: {
      filaments: () => rawSpoolman.filaments(),
      archivedSpools: countedArchive(rawSpoolman, deps.spoolWeights),
    },
    corrections: deps.densityCorrections,
    history: deps.spoolHistory,
  });
  const spoolWeights = new SpoolWeights({
    ...deps,
    store: deps.spoolWeights,
    history: deps.spoolHistory,
    corrections: deps.densityCorrections,
    densities: printerDensities,
    spoolman: rawSpoolman,
    onError: (err, tap) => app.log.warn({ err, tap }, 'Could not follow the weight of a spool'),
  });
  spoolWeights.start();
  // Everything else reads the grams that are really left (corrected grams design).
  const spoolman = weighedDirectory(rawSpoolman, spoolWeights, deps.spoolWeights);
  deps.farm.setSpoolman(spoolman);
  const spoolSettling = new SpoolSettling({
    weights: spoolWeights,
    history: deps.spoolHistory,
    spoolman: rawSpoolman,
    densities: printerDensities,
    runoutChecks: () => deps.filamentCurves.runoutChecks(),
    settings: async () => {
      const { spoolAutoArchive, spoolWeightWrite } = effectiveSettings(await settings.farm(), {});
      return { archive: spoolAutoArchive === 'on', write: spoolWeightWrite === 'on' };
    },
    record: async (printerId, event, at) => {
      await deps.printerLog.addEvent(printerId, event, at);
    },
    clock: deps.clock,
    warn: (message, err) => app.log.warn({ err }, message),
  });
  spoolSettling.start();
  deps.onSpoolSettling?.(spoolSettling, spoolWeights);
  app.addHook('onClose', async () => {
    await spoolSettling.stop();
    await spoolWeights.whenIdle();
  });
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Plastic Barrel', version: '0.0.0' },
      components: {
        securitySchemes: {
          session: { type: 'apiKey', in: 'cookie', name: 'pb_session' },
          token: { type: 'http', scheme: 'bearer' },
        },
      },
      security: [{ session: [] }, { token: [] }],
    },
    transformObject: (document) =>
      'openapiObject' in document
        ? withConditionSchemas(document.openapiObject)
        : document.swaggerObject,
  });
  await app.register(cookie);
  registerErrorHandler(app);
  registerSecurityHeaders(app, {
    docsScripts: deps.docsDist == null ? [] : docsInlineScriptHashes(deps.docsDist),
  });
  refuseReadsWithoutJson(app);
  const readers = new Readers();
  registerAuth(app, deps.accounts, deps.clock, {
    readerOf: (request) => readers.of(request),
    cookieSecure: deps.cookieSecure,
    kiosks: {
      findScreen: (hash) => deps.kiosks.findScreen(hash),
      isKiosk: async (userId) => (await deps.kiosks.findByUser(userId)) !== null,
      sessionDays: async (kioskId) => (await settings.effective(kioskId)).kioskSessionDays,
      touchScreen: (hash, now, expiresAt) => deps.kiosks.touchScreen(hash, now, expiresAt),
    },
  });
  readRoutes(app);
  app.decorate('readAs', readers.through(app));
  app.decorate('actAs', readers.acting(app));
  // A kiosk that shows only part of the farm gets 404 for a printer outside it, at every route that
  // names one (kiosk design, section 13a). The lists narrow themselves in their routes.
  app.addHook('preHandler', async (request, reply) => {
    const shows = shownBy(request.principal);
    if (shows === null) return;
    const named: string[] = [];
    const url = request.routeOptions.url ?? '';
    const params = request.params as { id?: unknown } | undefined;
    if (url.startsWith('/api/printers/:id') && typeof params?.id === 'string')
      named.push(params.id);
    const query = request.query as { printerId?: unknown } | undefined;
    if (typeof query?.printerId === 'string') named.push(query.printerId);
    const body = request.body as
      | { ids?: unknown; printers?: unknown; printerId?: unknown; takeFromPrinterId?: unknown }
      | undefined;
    if (typeof body?.printerId === 'string') named.push(body.printerId);
    if (Array.isArray(body?.ids)) named.push(...body.ids.filter((id) => typeof id === 'string'));
    if (typeof body?.takeFromPrinterId === 'string') named.push(body.takeFromPrinterId);
    if (Array.isArray(body?.printers)) {
      for (const printer of body.printers as Array<{ id?: unknown }>) {
        if (typeof printer?.id === 'string') named.push(printer.id);
      }
    }
    const hidden = named.filter((id) => {
      const view = deps.farm.view(id);
      return view === null || !showsPrinter(shows, view);
    });
    if (hidden.length > 0) {
      return reply.code(404).send(fail('printer_not_found', 'No such printer'));
    }
  });
  const onHookError = (error: unknown, tap: string) =>
    app.log.error({ err: error, tap }, 'hook failed');
  tapDebugLog({ hooks: deps.hooks, debug: logBook });
  const printerEvents = new PrinterEventStats({ clock: deps.clock });
  deps.farm.setEventObserver((timing) => printerEvents.record(timing));
  deps.hooks.printerRemoved.tapPromise('printer-events', async ({ id }) =>
    printerEvents.forget(id),
  );
  const loopDelay = watchLoopDelay();
  app.addHook('onClose', async () => loopDelay.stop());
  const blocks = new PrintBlocks({
    repository: deps.printBlocks,
    farm: deps.farm,
    settings,
    clock: deps.clock,
    hooks: deps.hooks,
    onError: (error, tap) => app.log.warn({ err: error, tap }, 'blockChanged listener failed'),
  });
  const power = await createFarmPower({ ...deps, sources: deps.powerSources, onHookError });
  const catalogInput = new CatalogInputSource({ repository: deps.catalogInputs, spoolman });
  // The dispatcher comes after the scheduler's inputs; they ask it for the farm's bed targets late,
  // for the heat of a printer that waits for its visit (spec 7.3a).
  let dispatcherRef: MoonrakerDispatcher | null = null;
  // So is the tracker.
  let trackerRef: RunTracker | null = null;
  const bedTargets = (printerId: string) => dispatcherRef?.ourBedTargets(printerId) ?? null;
  const schedulerInputs = new SchedulerInputs({
    ...deps,
    settings,
    catalog: catalogInput,
    bedTargets,
  });
  const presenceInputs = schedulerInputs.presence;
  // Built after the print starts, which it needs; the player input asks for it late.
  let bedMeasureRef: BedMeasureRuns | null = null;
  const playerInputs = new PlayerInputs({
    ...deps,
    schedulerInputs,
    settings,
    spoolman,
    densities: printerDensities,
    blocks,
    pauses: deps.pauses,
    bedSchedule: (printer) => bedMeasureRef?.schedule(printer) ?? Promise.resolve(null),
    loops: {
      ending: (printerId) => trackerRef?.ending(printerId) ?? null,
      loopUnderWay: (printerId) => trackerRef?.loopUnderWay(printerId) ?? null,
    },
  });
  // The scheduler at work comes after the start sequence; routes registered before ask for it late.
  let playerRuntime: PlayerRuntime | null = null;
  const outsideRequests = new OutsideRequests((error) =>
    app.log.error({ err: error }, 'A decision request failed to tell'),
  );
  const player = (): PlayerRuntime => {
    if (playerRuntime === null) throw new Error('The scheduler is not built yet');
    return playerRuntime;
  };
  const presenceAt = async (locationId: string, from: Date, until: Date) => {
    const location = deps.farm.locations().find((one) => one.id === locationId);
    return location === undefined
      ? []
      : presenceStretches({ ...deps, settings }, location, from, until);
  };
  // One runner for every forecast on a request path, so they share its kept results (rethink 11.2).
  const forecasts = new ForecastRunner();
  /** The queue player's starts in the visit forecast, from the snapshot of its last run. */
  const visitStarts: VisitStartsDeps = {
    snapshot: () => playerRuntime?.last()?.snapshot ?? null,
    forecasts,
    mode: (printerId) => deps.farm.view(printerId)?.mode ?? null,
  };
  /** Whether auto starts are on; while off no scheduler runs and none suggests (spec 11.6c). */
  const autoStarts = async () =>
    effectiveSettings(await settings.farm(), {}).schedulerMode === 'on';
  const imagined = new Imagined({
    timers: deps.lightSchedule ?? timerScheduler,
    onError: (error) => app.log.error({ err: error }, 'An imagined situation failed to tell'),
  });
  const imagine: ImagineDeps = {
    ask: (schedulerId, situations, snapshot, timeoutMs) =>
      imagined.ask(schedulerId, situations, snapshot, timeoutMs),
    imagining: async () =>
      new Set(
        (await deps.outsideSchedulers.list())
          .filter((one) => one.imagines && one.tokenId !== null)
          .map((one) => one.id),
      ),
    clock: deps.clock,
  };
  const queueOutlook = new QueueOutlook({
    ...deps,
    forecasts,
    presenceAt,
    imagine,
    autoStarts,
    snapshot: () => playerInputs.snapshot(),
    suggest: (printerId) => player().suggest(printerId),
  });
  app.addHook('onClose', async () => schedulerInputs.close());
  await followFarmSettings(app, deps.farm, settings);
  const backups = await startConfigBackups(app, deps, settings);
  registerUploadParsers(app, IMAGE_MEDIA_TYPES);
  registerUploadParsers(app, GCODE_MEDIA_TYPES, { multipart: false });
  registerUploadParsers(app, PROJECT_MEDIA_TYPES, { multipart: false });
  const farmConfig = new FarmConfigSync({
    hooks: deps.hooks,
    printer: (id) => {
      const adapter = deps.farm.adapter(id);
      const { farmConfigFacts, writeFarmConfig, setFarmVariable } = adapter ?? {};
      if (farmConfigFacts === undefined || writeFarmConfig === undefined) return null;
      if (setFarmVariable === undefined || adapter == null) return null;
      return {
        farmConfigFacts: () => farmConfigFacts.call(adapter),
        writeFarmConfig: (text) => writeFarmConfig.call(adapter, text),
        setFarmVariable: (variable) => setFarmVariable.call(adapter, variable),
      };
    },
    settings: (id) => deps.farm.printerSettings(id) ?? DEFAULT_FARM_CONFIG_SETTINGS,
    note: (id, view) => deps.farm.noteFarmConfig(id, view),
    onError: (error, printerId) =>
      app.log.warn({ err: error, printerId }, 'Could not keep plastic-barrel.cfg on the printer'),
  });
  if (deps.farmConfig !== false) farmConfig.start();
  // A spool change says the printer has filament again (F213 design 4.5).
  deps.hooks.spoolReplaced.tapPromise('filament-out', ({ printerId, tool }) =>
    deps.farm.filamentLoaded(printerId, tool),
  );
  app.addHook('onClose', async () => farmConfig.whenIdle());
  const printerStorage = new PrinterStorage({
    ...deps,
    queuedVersions: (printerIds) => queueOutlook.protectedVersions(printerIds),
    onError: (error, printerId) =>
      app.log.warn({ err: error, printerId }, 'Keeping space free on a printer failed'),
  });
  const printerFileService = new PrinterFileService({
    ...deps,
    adapters: (id) => deps.farm.adapter(id),
    storage: printerStorage,
  });
  // Space a person or a timelapse took meanwhile (M2b spec 3.4).
  let sweepingStorage = false;
  const sweepStorage = setInterval(() => {
    if (sweepingStorage) return;
    sweepingStorage = true;
    sweepPrinterStorage({
      printers: deps.printers,
      farm: deps.farm,
      files: printerFileService,
      onError: (error, printerId) =>
        app.log.warn({ err: error, printerId }, 'Keeping space free on a printer failed'),
    })
      .catch((error: unknown) => app.log.warn({ err: error }, 'Printer storage sweep failed'))
      .finally(() => {
        sweepingStorage = false;
      });
  }, 10 * 60_000);
  sweepStorage.unref();
  app.addHook('onClose', async () => clearInterval(sweepStorage));
  const printSchedule = deps.lightSchedule ?? timerScheduler;
  const distributions = new PrinterDistributions({
    ...deps,
    printerFiles: printerFileService,
    schedule: printSchedule,
    onHookError: (error, tap) => app.log.warn({ err: error, tap }, 'distribution step failed'),
  });
  const projects = new ProjectService(deps);
  const uploadService = new UploadService({
    ...deps,
    projects,
    adoptFile: (input) => printerFileService.adopt(input),
    versionAdded: (versionId) => distributions.versionAdded(versionId),
    profileValuesFilled,
    onHookError: (error, tap) => app.log.warn({ err: error, tap }, 'uploadChanged listener failed'),
  });
  deps.onUploadService?.(uploadService);
  await followPrintBlocks(app, blocks, settings);
  const lights = await startLights(
    app,
    {
      ...deps,
      schedule: deps.lightSchedule ?? timerScheduler,
      allowPublicLightAddresses: deps.allowPublicLightAddresses ?? false,
      debug: logBook,
    },
    settings,
  );
  deps.farm.setAudienceResolver(holdAudience({ ...deps, settings }));
  deps.farm.setShiftResolver(shiftResolver({ presenceInputs, settings }));
  deps.farm.setAudiences(notificationAudiences({ accounts: deps.accounts, settings }));

  app.get(
    '/api/health',
    {
      config: { permission: null },
      schema: { tags: ['system'], response: { 200: Type.Object({ ok: Type.Boolean() }) } },
    },
    async () => ({ ok: true }),
  );
  app.get('/api/openapi.json', { config: { permission: null }, schema: { hide: true } }, async () =>
    app.swagger(),
  );

  authRoutes(app, {
    ...deps,
    accountChanges,
    signInThrottle,
    clientAddress: (request) => proxies?.clientAddress(request) ?? request.ip,
  });
  googleAuthRoutes(app, {
    ...deps,
    settings,
    accountChanges,
    signInThrottle,
    google: new GoogleSignIn({
      issuer: deps.googleIssuer ?? { url: GOOGLE_ISSUER },
      clock: deps.clock,
    }),
    clientAddress: (request) => proxies?.clientAddress(request) ?? request.ip,
    log: app.log,
  });
  passkeyRoutes(app, {
    ...deps,
    settings,
    signInThrottle,
    ceremonies: new Passkeys({ clock: deps.clock }),
    clientAddress: (request) => proxies?.clientAddress(request) ?? request.ip,
    log: app.log,
  });
  passwordResetRoutes(app, {
    ...deps,
    settings,
    accountChanges,
    signInThrottle,
    clientAddress: (request) => proxies?.clientAddress(request) ?? request.ip,
    log: app.log,
  });
  /** Presence is kept in memory with names, and only of people who may operate printers. */
  const presenceOfAccountsChanged = async () => {
    for (const location of deps.farm.locations()) {
      await announcePresence({ hooks: deps.hooks, log: app.log }, location.id, null);
    }
  };
  userRoutes(app, {
    ...deps,
    accountChanges,
    renamed: async ({ id, username }) => {
      logBook.rememberName(nameOfUser({ id, username }));
      await presenceOfAccountsChanged();
    },
    blockChanged: async ({ id, blocked }) => {
      // Whoever is blocked on their way to a visit no longer comes, so others are called again.
      if (blocked) await deps.farm.cancelOnMyWay(id);
      await presenceOfAccountsChanged();
    },
  });
  kioskRoutes(app, {
    kiosks: deps.kiosks,
    accounts: deps.accounts,
    settings,
    accountChanges,
    now: () => deps.clock.now(),
  });
  kioskPairingRoutes(app, {
    kiosks: deps.kiosks,
    accounts: deps.accounts,
    settings,
    clock: deps.clock,
    cookieSecure: deps.cookieSecure,
    clientAddress: (request) => proxies?.clientAddress(request) ?? request.ip,
  });
  roleRoutes(app, {
    ...deps,
    accountChanges,
    kioskCounts: deps.kioskCounts ?? (() => deps.kiosks.countByRole()),
  });
  tokenRoutes(app, { ...deps, accountChanges });
  permissionRoutes(app, { permissions: deps.permissions });
  printerPathRoutes(app, { ...deps, printerFileService });
  printerGcodeFileRoutes(app, { ...deps, printerFileService, uploadService });
  archiveRoutes(app, { ...deps, blocks });
  printerStatsRoutes(app, deps);
  rejectRoutes(app, deps);
  configBackupRoutes(app, { ...deps, backups });
  holdRoutes(app, deps);
  serviceFileRoutes(app);
  printBlockRoutes(app, { ...deps, settings, blocks });
  placeRoutes(app, { ...deps, blocks });
  locationRoutes(app, { ...deps, blocks });
  powerSourceRoutes(app, { ...deps, power });
  customerRoutes(app, deps);
  searchRoutes(app, deps);
  partRoutes(app, { ...deps, onHookError });
  productRoutes(app, deps);
  plateRoutes(app, {
    ...deps,
    onHookError,
    plateChanged: async (id) => trackerRef?.plateChanged(id),
  });
  const uploadSessions = new UploadSessions({
    dir: deps.uploadSessionsDir,
    clock: deps.clock,
    room: (bytes) => deps.files.ensureRoom(bytes),
    onError: (error) => app.log.error({ err: error }, 'An upload in parts failed'),
    debug: logBook,
  });
  const sweepSessions = setInterval(() => {
    uploadSessions
      .sweep()
      .catch((error: unknown) => app.log.warn({ err: error }, 'Upload session cleanup failed'));
  }, 10 * 60_000);
  sweepSessions.unref();
  app.addHook('onClose', async () => {
    clearInterval(sweepSessions);
    await uploadSessions.stop();
  });
  uploadSessionRoutes(app, { uploadSessions });
  backupRoutes(app, { backups: deps.backups, uploadSessions, farm: deps.farm });
  uploadRoutes(app, {
    ...deps,
    uploadService,
    uploadSessions,
    servingPartAi: servingAi(deps.aiConnections, 'part_suggestions'),
  });
  plateFileRoutes(app, deps);
  plateVersionSettingsRoutes(app, deps);
  plateFillRoutes(app, { ...deps, projects });
  const fillJobs = new FillJobs({
    jobs: deps.fillJobs,
    projects,
    files: deps.files,
    clock: deps.clock,
    dir: deps.fillDir,
    startChild: startFillChild,
    onError: (error, what) => app.log.warn({ err: error }, what),
  });
  app.addHook('onListen', () => fillJobs.start());
  app.addHook('onClose', () => fillJobs.stop());
  fillRoutes(app, { ...deps, projects, fillJobs });
  plateProjectRoutes(app, { ...deps, projects, uploadSessions });
  slicerEndpointRoutes(app, deps);
  slicerRoutes(app, { ...deps, uploadService });
  // The starts of one-off files are made with the print starts, further down.
  let lateOneOffStarts: OneOffStarts | null = null;
  const oneOffStartsNow = () => {
    if (lateOneOffStarts === null) throw new Error('The one-off starts have not started');
    return lateOneOffStarts;
  };
  slicerFarmRoutes(app, {
    ...deps,
    uploadService,
    uploadSessions,
    projects,
    spoolman,
    blocks,
    power,
    oneOffStarts: {
      start: (request) => oneOffStartsNow().start(request),
      printerRefusals: (printerId) => oneOffStartsNow().printerRefusals(printerId),
    },
    slicerPlugin: deps.slicerPlugin === undefined ? loadSlicerPlugin() : deps.slicerPlugin,
  });
  slicerPlateLinkRoutes(app, deps);
  externalServiceRoutes(app, {
    externalServices: deps.externalServices,
    spoolman,
    connectSpoolman,
    checkSpoolmanAddress: async (url) => {
      parseSpoolmanUrl(url);
    },
    onSpoolmanChanged: () => deps.farm.announceSpoolmanChanged(),
    farm: deps.farm,
    secrets: deps.secrets,
    clock: deps.clock,
  });
  filamentEffectRoutes(app, { effects: deps.effects, spoolman });
  colourRoutes(app, {
    colours: deps.colours,
    plates: deps.plates,
    effects: deps.effects,
    spoolman,
    settings,
    settingsRepository: deps.settings,
  });
  const aiFetch = deps.aiFetch ?? fetch;
  const aiLimitMs = deps.aiLimitMs ?? AI_LIMIT_MS;
  const aiKeys = new AiKeyWatch({
    connections: deps.aiConnections,
    farm: deps.farm,
    people: () => settingsManagers(deps),
    probe: async (config) => {
      await checkConnection(config, AbortSignal.timeout(aiLimitMs), aiFetch);
    },
    clock: deps.clock,
    zone: async () => effectiveSettings(await settings.farm(), {}).timeZone,
    onError: (error, tap) => app.log.warn({ error, tap }, 'Could not look at the AI keys'),
  });
  aiKeys.start();
  app.addHook('onClose', () => aiKeys.stop());
  const ai = {
    connections: deps.aiConnections,
    settings,
    fetchFn: aiFetch,
    limitMs: aiLimitMs,
    clock: deps.clock,
    keys: aiKeys,
    onError: (error: unknown, tap: string) =>
      app.log.warn({ error, tap }, 'Could not look at the AI keys'),
  };
  aiConnectionRoutes(app, ai);
  colourSuggestionRoutes(app, {
    colours: deps.colours,
    effects: deps.effects,
    settings,
    spoolman,
    askAi: colourAi(ai),
    servingAi: servingAi(deps.aiConnections, 'colour_suggestions'),
  });
  partSuggestionRoutes(app, { ...deps, askAi: partAi(ai) });
  queueRoutes(app, {
    queues: deps.queues,
    outlook: queueOutlook,
    rowsRefusingSpool: (printerId) => rowsRefusingSpool(playerInputs, printerId),
    timeBars: async (locationId, options) =>
      timeBars(
        {
          ...deps,
          blocks,
          forecasts,
          imagine,
          snapshot: () => playerInputs.snapshot(),
          farmZone: async () => effectiveSettings(await settings.farm(), {}).timeZone,
          presenceAt,
        },
        locationId,
        { ...options, off: !(await autoStarts()) },
      ),
    hooks: deps.hooks,
    onHookError,
    autoStarts,
    schedulerKnown: async (id) => (await deps.outsideSchedulers.get(id)) !== null,
  });
  locationHistoryRoutes(app, {
    history: async (locationId, from, to) =>
      locationHistory({ ...deps, presenceAt }, locationId, from, to),
  });
  pauseRoutes(app, { ...deps, onHookError });
  teamRoutes(app, { ...deps, onHookError });
  outsideSchedulerRoutes(app, {
    outsideSchedulers: deps.outsideSchedulers,
    queues: deps.queues,
    hooks: deps.hooks,
    clock: deps.clock,
    waiting: (schedulerId) => outsideRequests.waiting(schedulerId),
    onError: onHookError,
  });
  queueForecastRoutes(app, { queues: deps.queues, outlook: queueOutlook });
  orderRoutes(app, {
    orders: deps.orders,
    queues: deps.queues,
    outlook: queueOutlook,
    settingsRepository: deps.settings,
    hooks: deps.hooks,
    onHookError,
  });
  spoolListRoutes(app, {
    farm: deps.farm,
    colours: deps.colours,
    effects: deps.effects,
    spoolman,
    runs: deps.runs,
    plates: deps.plates,
    orders: deps.orders,
  });
  filamentDensityRoutes(app, {
    spoolman,
    corrections: deps.densityCorrections,
    printerDensities,
    clock: deps.clock,
  });
  spoolHistoryRoutes(app, { history: deps.spoolHistory });
  cameraLeaseRoutes(app, { lights });
  const cameraProxy = new CameraProxy({ clock: deps.clock });
  app.addHook('onClose', async () => cameraProxy.close());
  cameraRoutes(app, { farm: deps.farm, proxy: cameraProxy, accountChanges });
  const cameraFeeds = startCameraFeeds({
    store: deps.cameraFeeds,
    farm: deps.farm,
    hooks: deps.hooks,
    clock: deps.clock,
    settings,
    onError: (error) => app.log.warn({ err: error }, 'Could not keep a camera feed on its printer'),
  });
  cameraFeedRoutes(app, {
    feeds: cameraFeeds,
    farm: deps.farm,
    proxy: cameraProxy,
    light: feedLight(lights),
  });
  deps.onLights?.(lights);
  lightRoutes(app, {
    lights,
    store: deps.lights,
    farm: deps.farm,
    models: deps.models,
    checkLightAddress: (address) =>
      assertAllowedAddress(address, {
        allowPublicAddresses: deps.allowPublicLightAddresses ?? false,
      }),
  });
  spoolRoutes(app, { ...deps, settings });
  scheduleRoutes(app, deps);
  scheduleWeekRoutes(app, { ...deps, settings });
  presenceCalendarRoutes(app, { ...deps, settings });
  presenceRoutes(app, { ...deps, settings });
  printerModelRoutes(app, deps);
  imageRoutes(app, deps);
  catalogRoutes(app, { catalog, clock: deps.clock });
  githubTokenRoutes(app, deps);
  googleSettingsRoutes(app, { ...deps, settings });
  const quiet = new QuietHoursService({ repository: deps.quietHours, settings, clock: deps.clock });
  const pushKeys = new PushKeys(deps);
  const push = await startPush(app, { ...deps, settings, quiet }, pushKeys);
  pushRoutes(app, { ...deps, settings, push, pushKeys });
  notificationRoutes(app, {
    ...deps,
    notificationChanges,
    onRead: (userId, ids, sessionId) => void push.read(userId, ids, sessionId),
  });
  channelRoutes(app, { ...deps, settings, quiet });
  channelCredentialRoutes(app, {
    googleChat: new GoogleChatCredentials({
      secrets: deps.secrets,
      mint: deps.googleTokenMinter ?? googleTokenMinter(),
      clock: deps.clock,
    }),
    log: app.log,
  });
  quietHoursRoutes(app, { ...deps, quiet });
  const schedulerMode = new SchedulerModeSwitch({
    settings,
    changes: deps.schedulerModeChanges,
    farm: deps.farm,
    accounts: deps.accounts,
    clock: deps.clock,
    onError: (error) => app.log.error({ err: error }, 'A scheduler mode change failed to tell'),
  });
  settingsRoutes(app, { settings, schedulerMode });
  schedulerModeRoutes(app, { schedulerMode });
  const repack = new RepackService({
    files: deps.files,
    target: () => repackTarget(filePolicy(deps.settings)),
    clock: deps.clock,
    changed: (status) =>
      void callSafely(deps.hooks.fileRepackChanged, { status }, (error, tap) =>
        app.log.warn({ err: error, tap }, 'fileRepackChanged listener failed'),
      ),
    onError: (error, sha256) => app.log.warn({ err: error, sha256 }, 'A file was not repacked'),
  });
  app.addHook('onClose', () => repack.stop());
  fileRepackRoutes(app, { service: repack });
  versionFileCleanupRoutes(app, { service: deps.versionCleanup });
  settingOverrideRoutes(app, { ...deps, settings, onHookError });
  visitRoutes(app, { ...deps, settings, blocks, presenceInputs });
  // The preparation starts further down, with the dispatcher; the visit message asks it then.
  let preparation: VisitPreparation | null = null;
  // The repeats come further down too, with the starts; until then a visit says nothing of them.
  let lateRepeats: Repeats | null = null;
  const visitCalls = await startVisitCalls(app, {
    ...deps,
    settings,
    blocks,
    presenceInputs,
    quiet,
    heating: (printerId) => preparation?.heating(printerId) ?? null,
    repeatOutlook: async (printerId) => (await lateRepeats?.outlook(printerId)) ?? null,
    push,
  });
  visitForecastRoutes(app, {
    schedulerInputs,
    farm: deps.farm,
    blocks,
    settings,
    starts: visitStarts,
  });
  chatReportRoutes(app, {
    ...deps,
    settings,
    quiet,
    forecast: () =>
      currentForecast({ schedulerInputs, farm: deps.farm, blocks, settings, starts: visitStarts }),
  });
  const tracker = new RunTracker({ ...deps, onHookError, log: app.log });
  trackerRef = tracker;
  deps.onTracker?.(tracker);
  // The service files are made further down; until then their names alone tell a job of one.
  let servicePaths: (printerId: string) => ReadonlyMap<string, unknown> = () => new Map();
  let ownFile: (printerId: string, path: string) => boolean = () => false;
  // The dispatcher is made further down too.
  let heatersOff: (printerId: string) => Promise<void> = async () => {};
  const reconciler = new Reconciler({
    ...deps,
    tracker,
    servicePaths: (id) => servicePaths(id),
    ownFile: (id, path) => ownFile(id, path),
    heatersOff: (id) => heatersOff(id),
    onHookError,
  });
  reconciler.start();
  deps.onReconciler?.(reconciler);
  new PrintTimeBackfill({ ...deps, onHookError }).start(tracker);
  const spoolHistoryFill = new SpoolHistoryFill({ ...deps, spoolman, onHookError });
  const historyImport = new HistoryImport({
    ...deps,
    onHookError,
    read: (printerId) => spoolHistoryFill.fill(printerId),
  });
  historyImport.start();
  const downtimeRecorder = new DowntimeRecorder({ ...deps, onHookError });
  await downtimeRecorder.start();
  // Printers whose history was read before the farm built the past from it.
  const filling = spoolHistoryFill.fillAll();
  app.addHook('onClose', async () => {
    await historyImport.stop();
    await filling;
    await downtimeRecorder.whenIdle();
  });
  await tracker.start();
  const spoolRunouts = new SpoolRunouts({
    ...deps,
    curves: deps.filamentCurves,
    oneOffVersion: async (uploadId) => {
      const upload = await deps.uploads.get(uploadId);
      return upload === null ? null : oneOffReading(deps, upload);
    },
    spoolman,
    densities: printerDensities,
    onHookError,
  });
  spoolRunouts.start();
  const runoutReplacements = new RunoutReplacements({
    ...deps,
    curves: deps.filamentCurves,
    spoolman,
    fullSpoolG: async () => effectiveSettings(await settings.farm(), {}).fullSpoolG,
    onHookError,
  });
  runoutReplacements.start();
  const heat = new HeatWatch({ ...deps, onHookError });
  await heat.start();
  const dispatcher = new MoonrakerDispatcher({
    ...deps,
    files: printerFileService,
    schedule: printSchedule,
    heat,
    onHookError,
  });
  dispatcherRef = dispatcher;
  // The heat of a wait that the restart cut off is no one's any more; the wait heats again.
  const waitHeats = await deps.heaterActions.waitHeats(
    new Date(deps.clock.now().getTime() - WAIT_HEAT_LOOK_MS),
  );
  for (const { printerId, bedTempC } of waitHeats) {
    await dispatcher.offAfterRestart(printerId, bedTempC);
  }
  heatersOff = (printerId) => dispatcher.heatersOff(printerId);
  preparation = await startVisitPreparation(app, {
    ...deps,
    settings,
    blocks,
    lightService: lights,
    dispatcher,
    printSchedule,
  });
  const printStarts = new PrinterStarts({
    ...deps,
    dispatcher,
    power,
    blocks,
    schedule: printSchedule,
    onHookError,
  });
  deps.onPrintStarts?.(printStarts);
  const restartAfterPrint = new RestartAfterPrint({
    ...deps,
    printStarts,
    onHookError,
  });
  restartAfterPrint.start();
  app.addHook('onClose', async () => {
    await restartAfterPrint.stop();
  });
  const seen = (schedulerId: string) => {
    deps.outsideSchedulers
      .seen(schedulerId, deps.clock.now())
      .catch((error: unknown) => app.log.warn({ err: error }, 'Could not note a scheduler seen'));
  };
  const bedMeasure = new BedMeasureRuns({
    ...deps,
    printStarts,
    power,
    heatHeldUntil: (printerId) => dispatcher.heatHeldUntil(printerId),
    klipperRestarts: (printerId) => dispatcher.klipperRestarts(printerId),
    settings: (printerId) => {
      const resolved = deps.farm.printerSettings(printerId);
      if (resolved === null) return null;
      return bedLevelSettingsOf(
        Object.fromEntries(BED_SETTING_KEYS.map((key) => [key, resolved[key].value])) as Parameters<
          typeof bedLevelSettingsOf
        >[0],
      );
    },
    blocks,
    bedMeasurements: deps.bedMeasurements,
    heat,
    onHookError,
  });
  bedMeasureRef = bedMeasure;
  app.addHook('onClose', () => bedMeasure.stop());
  playerRuntime = new PlayerRuntime({
    mode: () => schedulerMode.mode(),
    scheduler: simplePlayer,
    outside: outsideRequests,
    seen,
    imagine,
    inputs: playerInputs,
    measure: bedMeasure,
    check: playerCheck({
      ...deps,
      spoolman,
      densities: printerDensities,
      blocks,
      bedTargets,
      holds: (printerId) => printStarts.holds(printerId),
    }),
    starts: printStarts,
    loops: tracker,
    heldByHeat: () => heldByHeat({ ...deps, bedTargets }),
    waitHeat: new WaitHeat({
      dispatcher,
      power,
      farm: deps.farm,
      prepared: (printerId) => {
        const view = deps.farm.view(printerId);
        return view !== null && heatToTakeOver({ ...deps, bedTargets }, view);
      },
      clock: deps.clock,
      onError: (error) => app.log.error({ err: error }, 'A printer could not heat while it waits'),
    }),
    details: confirmDetails({ ...deps, spoolman }),
    log: deps.playerDecisions,
    clock: deps.clock,
    timers: deps.lightSchedule ?? timerScheduler,
    onError: (error) => app.log.error({ err: error }, 'The scheduler failed'),
  });
  followPlayerTriggers(playerRuntime, {
    ...deps,
    schedulerInputs,
    blocks,
    schedulerMode,
    bedTargets,
    loops: tracker,
  });
  schedulerImagineRoutes(app, { outsideSchedulers: deps.outsideSchedulers, imagined, seen });
  const versionChecks = startChecks({ ...deps, spoolman, densities: printerDensities });
  schedulerRequestRoutes(app, {
    outsideSchedulers: deps.outsideSchedulers,
    outside: outsideRequests,
    player,
    seen,
    checks: {
      startRefusal: async (printerId, versionId) => {
        const view = deps.farm.view(printerId);
        if (view === null) return 'printer_gone';
        return (await versionChecks.versionRefusals(view, versionId)).refusals[0] ?? null;
      },
    },
  });
  deps.onPlayer?.(playerRuntime);
  app.addHook('onReady', async () => player().start());
  app.addHook('onClose', async () => {
    player().stop();
    await player().idle();
  });
  const oneOffStarts = new OneOffStarts({
    ...deps,
    printStarts,
    blocks,
    spoolman,
    densities: printerDensities,
  });
  deps.onOneOffStarts?.(oneOffStarts);
  lateOneOffStarts = oneOffStarts;
  const runoutsOfStart: RepeatsDeps['startRunouts'] = (start) =>
    startRunouts(
      {
        runouts: spoolRunouts,
        input: async () => (await schedulerInputs.snapshot()).input,
        visitOptions: async () => ({
          blocks: blocks.inForce(),
          blockedPrintsCall:
            effectiveSettings(await settings.farm(), {}).blockedPrintsCall === 'on',
        }),
        clock: deps.clock,
      },
      start,
    );
  const repeats = new Repeats({
    ...deps,
    printStarts,
    oneOffStarts,
    blocks,
    spoolman,
    densities: printerDensities,
    startRunouts: runoutsOfStart,
    bedTargets,
  });
  lateRepeats = repeats;
  deps.onRepeats?.(repeats);
  const clearing = new PlateClearing({ ...deps, repeats, onHookError });
  deps.onClearing?.(clearing);
  const serviceActions = new ServiceActions({
    ...deps,
    clearing,
    settings,
    onHookError,
    onRefused: (printerId, reason) =>
      app.log.warn({ printerId, reason }, 'A service file said the spool was replaced; refused'),
  });
  serviceActions.start();
  const serviceFiles = new ServiceFiles({
    ...deps,
    settings,
    files: printerFileService,
    schedule: printSchedule,
    onError: (error, printerId) =>
      app.log.warn({ err: error, printerId }, 'Could not bring the service files up to date'),
  });
  await serviceFiles.start();
  servicePaths = (printerId) => serviceFiles.paths(printerId);
  ownFile = (printerId, path) => serviceFiles.ownFile(printerId, path);
  deps.onServiceFiles?.(serviceFiles);
  printerRoutes(app, { ...deps, blocks, clearing, player });
  channelClearRoutes(app, { ...deps, clearing, settings });
  const factsDeps = {
    readAs: app.readAs,
    farmActions: deps.farmActions,
    accounts: deps.accounts,
  };
  const notRead = (error: unknown, what: string) =>
    app.log.warn({ error }, `Could not read ${what} for a question`);
  const tools = farmTools(app, deps, settings, factsDeps);
  const commandReader = new CommandReader({
    connections: deps.aiConnections,
    keys: aiKeys,
    fetchFn: aiFetch,
    accounts: deps.accounts,
    settings,
    readAs: app.readAs,
    propose: (...asked) => commandDesk.propose(...asked),
    tools,
    routes: app.routeTable,
    limitMs: aiLimitMs,
    clock: deps.clock,
    log: (entry) => app.log.info(entry, 'Read a command'),
    onError: notRead,
  });
  const commandDesk = new CommandDesk({
    proposals: deps.proposals,
    accounts: deps.accounts,
    settings,
    readAs: app.readAs,
    actAs: app.actAs,
    clock: deps.clock,
    onError: (error) => app.log.warn({ error }, 'Could not finish what a person asked for'),
    readAnswer: (text, question, ctx) => commandReader.readAnswer(text, question, ctx),
  });
  proposalRoutes(app, { ...deps, desk: commandDesk });
  await commandDesk.start();
  app.addHook('onClose', () => commandDesk.stop());
  questionRoutes(app, {
    channels: deps.channels,
    accounts: deps.accounts,
    settings,
    desk: new QuestionDesk({
      connections: deps.aiConnections,
      keys: aiKeys,
      fetchFn: aiFetch,
      limitMs: aiLimitMs,
      clock: deps.clock,
      pages: deps.docsPages ?? [],
      screenshots: deps.docsScreenshots ?? new Map(),
      routes: app.routeTable,
      facts: factsDeps,
      subjectFacts:
        deps.subjectFacts ??
        detailedSubject(subjectFacts(factsDeps), {
          ...factsDeps,
          farm: deps.farm,
          printers: deps.printers,
          runs: deps.runs,
          sendsLog: async () =>
            effectiveSettings(await settings.farm(), {}).questionsSendLog === 'on',
          onError: notRead,
        }),
      takeShot: cameraShots({ proxy: cameraProxy, light: answerLight(lights) }),
      commands: commandReader,
      limits: async () => {
        const farm = effectiveSettings(await settings.farm(), {});
        return { perPersonHour: farm.questionsPerPersonHour, perFarmDay: farm.questionsPerFarmDay };
      },
      allowsPhotos: async () =>
        effectiveSettings(await settings.farm(), {}).questionsAllowPhotos === 'on',
      log: (entry) => app.log.info(entry, 'Answered a question'),
      onError: notRead,
      ...(deps.collectMs === undefined ? {} : { collectMs: deps.collectMs }),
    }),
  });
  await startAiClients(app, deps, settings, tools);
  channelRecordRoutes(app, deps);
  dispatcherMessageRoutes(app, {
    ...deps,
    actions: (locationId, since) => deps.farmActions.since(locationId, since),
    farmSettings: async () => effectiveSettings(await settings.farm(), {}),
    userSettings: (userId) => settings.effective(userId),
    blocked: (printerId, now) => blocks.schedule.at(printerId, now).blocking.length > 0,
    player: () => playerRuntime?.last() ?? null,
  });
  await startDeliveryLog(app, deps, settings);
  startNowRepeats(app, deps, shiftResolver({ presenceInputs, settings }), visitCalls);
  startSpoolChangeWatch(app, deps, settings, presenceInputs);
  printStartRoutes(app, {
    ...deps,
    densities: printerDensities,
    printerFileService,
    printStarts,
    restartAfterPrint,
    repeats,
    power,
    blocks,
    spoolman,
    forecast: () =>
      currentForecast({ schedulerInputs, farm: deps.farm, blocks, settings, starts: visitStarts }),
    startRunouts: runoutsOfStart,
  });
  const printerControl = new PrinterControl({
    ...deps,
    printStarts,
    heat,
    schedule: printSchedule,
    nozzlesSwitchedOff: (printerId, since) =>
      deps.heaterActions.nozzlesSwitchedOff(printerId, since),
    spoolTemps: (printerId) => deps.runs.lastNozzleTemps(printerId),
    spoolBedTemp: (printerId) => deps.runs.lastBedTemp(printerId),
    settings: (printerId) => {
      const resolved = deps.farm.printerSettings(printerId);
      if (resolved === null) return null;
      return {
        bindings: {
          load_filament: resolved.loadFilamentMacro.value,
          unload_filament: resolved.unloadFilamentMacro.value,
          level: resolved.levelMacro.value,
          bed_mesh: resolved.bedMeshMacro.value,
          screws_tilt: resolved.screwsTiltMacro.value,
          cold_pull: resolved.coldPullMacro.value,
        },
        allowedMacros: resolved.allowedMacros.value,
        coldPullHotC: resolved.coldPullHotC.value,
        coldPullColdC: resolved.coldPullColdC.value,
        screwsToleranceMm: resolved.screwsToleranceMm.value,
      };
    },
    onHookError,
  });
  deps.hooks.printerProbed.tapPromise('printer-control', async ({ printerId, x, y }) => {
    printerControl.probed(printerId, x, y);
  });
  deps.onPrinterControl?.(printerControl);
  bedMeasurementRoutes(app, { ...deps, bedMeasure });
  printerControlRoutes(app, { ...deps, printerControl });
  const filamentChange = new FilamentChanges({
    ...deps,
    control: printerControl,
    printStarts,
    spoolman,
    onHookError,
  });
  await filamentChange.start();
  app.addHook('onClose', () => filamentChange.stop());
  deps.onFilamentChange?.(filamentChange);
  filamentChangeRoutes(app, {
    filamentChange,
    suggestion: {
      ...deps,
      control: printerControl,
      spoolman,
      players: playerInputs,
      densities: printerDensities,
    },
  });
  channelControlRoutes(app, { ...deps, printStarts, printerControl });
  const stopExplanations = new StopExplanations(deps);
  stopExplanationRoutes(app, { ...deps, settings, stopExplanations });
  const printRunDeps = { ...deps, dispatcher, printStarts, stopExplanations, onHookError };
  printRunRoutes(app, printRunDeps);
  runOutcomeRoutes(app, { ...printRunDeps, outcomes: new RunOutcomes({ ...deps, onHookError }) });
  followRunProgress({ ...deps, onHookError });
  await distributions.start();
  distributionRoutes(app, { service: distributions, farm: deps.farm });
  plateVersionRoutes(app, {
    ...deps,
    versionDropped: (versionId) => distributions.versionDropped(versionId),
  });
  deps.onDistributions?.(distributions, printerFileService);
  app.addHook('onClose', async () => {
    await serviceFiles.stop();
    await serviceActions.stop();
    await distributions.stop();
    await printStarts.stop();
    await tracker.stop();
    await spoolRunouts.stop();
    await runoutReplacements.whenIdle();
    heat.stop();
  });
  const shiftEnds = new ShiftEndQuestions({
    questions: deps.shiftEndQuestions,
    clock: deps.clock,
    settings,
    stayUntil: async (userId, locationId, until, via) => {
      const user = await deps.accounts.getUser(userId);
      const change = { kind: 'stay_until' as const, userId, locationId, until };
      await deps.schedules.addChange(
        change,
        { id: userId, name: user?.username ?? '' },
        deps.clock.now(),
        via,
      );
      await announcePresence({ hooks: deps.hooks, log: app.log }, locationId, change);
    },
    leaveNow: async (userId, locationId, via) => {
      const user = await deps.accounts.getUser(userId);
      const now = deps.clock.now();
      const change = { kind: 'leave_at' as const, userId, locationId, at: now };
      await deps.schedules.addChange(change, { id: userId, name: user?.username ?? '' }, now, via);
      await announcePresence({ hooks: deps.hooks, log: app.log }, locationId, change);
    },
    timers: deps.lightSchedule ?? timerScheduler,
    onError: (error) => app.log.error({ err: error }, 'A question about the end of a shift failed'),
  });
  // The open ends come from presence and the visit forecast; no scheduler decides on them.
  const shiftEndFeed = new ShiftEndFeed({
    hooks: deps.hooks,
    input: () => schedulerInputs.visitInput(),
    visitOptions: async () => {
      const options = {
        blocks: blocks.inForce(),
        blockedPrintsCall: effectiveSettings(await settings.farm(), {}).blockedPrintsCall === 'on',
      };
      return {
        ...options,
        withStarts: (input, locations) =>
          withPlayerStartsNow(visitStarts, input, visitReadyOf(input, options), locations),
      };
    },
    questions: shiftEnds,
    timers: deps.lightSchedule ?? timerScheduler,
    onError: (error) => app.log.error({ err: error }, 'Finding the open ends of shifts failed'),
  });
  app.addHook('onClose', async () => {
    await shiftEndFeed.stop();
    shiftEnds.close();
  });
  await shiftEnds.start();
  shiftEndFeed.start();
  deps.onShiftEnds?.(shiftEnds);
  shiftEndQuestionRoutes(app, { ...deps, settings, shiftEnds });
  const farmZone = async () => effectiveSettings(await settings.farm(), {}).timeZone;
  schedulerRoutes(app, {
    ...deps,
    filamentNames: async () =>
      filamentNames(
        { ...deps, spoolman },
        effectiveSettings(await deps.settings.farm(), {}).language,
      ),
    mode: () => schedulerMode.mode(),
    decisionLog: deps.playerDecisions,
    player,
    next: (printerIds) =>
      schedulerNext(
        {
          snapshot: () => playerInputs.snapshot(),
          suggestEach: (ids) => player().suggestEach(ids),
          held: async () => [
            ...visitWaits(player().last()?.decisions ?? []),
            ...(await heldByHeat({ ...deps, bedTargets })),
          ],
          // The time bars' own forecast, so one the bars just played is reused.
          forecast: (snapshot, locationId) =>
            locationForecast(
              { ...deps, forecasts, presenceAt, farmZone, imagine },
              snapshot,
              locationId,
            ),
          details: confirmDetails(readOnce({ ...deps, spoolman })),
        },
        printerIds,
      ),
    waitingPlates: () =>
      namedWaitingPlates({
        snapshot: () => playerInputs.snapshot(),
        orders: () => deps.orders.list({ state: 'active' }),
        inAuto: (id) => deps.farm.view(id)?.mode === 'auto',
        details: confirmDetails(readOnce({ ...deps, spoolman })),
      }),
  });
  const loopEnds = new LoopEnds({
    farm: deps.farm,
    loops: tracker,
    forecast: (snapshot, locationId) =>
      locationForecast({ ...deps, forecasts, presenceAt, farmZone, imagine }, snapshot, locationId),
    onError: (error) => app.log.error({ err: error }, 'The ends of repeated plates failed'),
  });
  const stopLoopEnds = player().onRun((run) => loopEnds.after(run));
  app.addHook('onClose', async () => {
    stopLoopEnds();
    await loopEnds.idle();
  });
  const events = await registerEvents(app, {
    ...deps,
    buildId: deps.webDist == null ? null : readWebBuildId(deps.webDist),
    starts: visitStarts,
    settings,
    presenceInputs,
    schedulerInputs,
    notificationChanges,
    accountChanges,
    blocks,
    schedulerMode,
    player: player(),
    outside: outsideRequests,
    imagined,
    debug: logBook,
    ...(deps.eventsPace === undefined ? {} : { pace: deps.eventsPace }),
  });
  systemRoutes(app, {
    ...deps,
    logBook,
    settings,
    version: VERSION,
    commit: deps.commit ?? null,
    readHealth: () =>
      readHealth({
        clock: deps.clock,
        version: VERSION,
        commit: deps.commit ?? null,
        startedAt,
        memory: () => process.memoryUsage(),
        loopDelay: loopDelay.read,
        database: () => deps.system.databaseSize(5),
        files: () => deps.files.stats(),
        printers: () => deps.farm.views(),
        queuedEvents: (id) => deps.farm.queuedEvents(id),
        events: printerEvents,
        notifications: async () => {
          const counts = await deps.notifications.counts(
            new Date(deps.clock.now().getTime() - 3_600_000),
          );
          return { open: counts.open, raisedLastHour: counts.raisedSince };
        },
        streams: events.streams,
        uploads: () => uploadSessions.stats(),
      }),
  });
  if (deps.webDist != null) await registerWebApp(app, deps.webDist);
  if (deps.docsDist != null) await registerDocsSite(app, deps.docsDist);
  return app;
}
