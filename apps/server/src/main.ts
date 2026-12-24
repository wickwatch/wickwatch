import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dbAccountDirectory } from "./accounts";
import { createAdapters } from "./adapters";
import { buildApp } from "./app";
import { deleteExpiredSessions } from "./auth/sessions";
import { needsSetup, SetupState } from "./auth/setup";
import { loadConfig } from "./config";
import { ConfigError } from "./config-error";
import { createDatabase, migrateToLatest } from "./db";
import { seedDemoAccounts, seedDemoChallenges } from "./demo-seed";
import { createCipher } from "./security/cipher";
import { refreshAlgoMetadata } from "./services/algo-metadata";
import { encryptStoredParameters } from "./services/instance-configs";
import { InstanceKeeper } from "./services/instance-keeper";
import { Scheduler } from "./services/scheduler";
import { LogRules } from "./services/log-rules";
import { LossGuardService } from "./services/loss-guard";
import { Maintenance } from "./services/maintenance";
import { AlertNotifier } from "./services/notifier";
import { ClockCheck } from "./services/clock-check";
import { DailySummary } from "./services/daily-summary";
import { AccountPoller } from "./services/poller";
import { VERSION } from "./version";

try {
  const config = loadConfig(process.env);
  // Docker image: /app/web next to the bundle. Repo checkout (`pnpm start`): apps/web/dist.
  const webDistDir =
    config.webDistDir ??
    [new URL("../web", import.meta.url), new URL("../../web/dist", import.meta.url)]
      .map((url) => fileURLToPath(url))
      .find((dir) => existsSync(dir));
  if (webDistDir) config.webDistDir = webDistDir;

  const db = createDatabase(config.database);
  const adapters = createAdapters(config);
  const setup = new SetupState();
  const cipher = config.masterKey ? createCipher(config.masterKey) : undefined;
  const accounts = dbAccountDirectory(db, cipher, adapters.broker.id);
  // The poller is created below (it needs the app's logger); a profile saved before that is marked by its first run.
  const tradingDays: { sync?: (accountId: number) => Promise<void> } = {};
  const app = await buildApp({
    config,
    db,
    adapters,
    version: VERSION,
    setup,
    onChallengeSaved: (accountId) => void tradingDays.sync?.(accountId),
  });

  // Sessions started and ended and timeouts at info/warn; with LOG_LEVEL=debug also each command and login.
  adapters.broker.useLog?.((details, message, level = "debug") => {
    app.log[level]({ adapter: adapters.broker.id, ...details }, message);
  });

  adapters.runtime.useLog?.((details, message, level = "warn") => {
    app.log[level]({ adapter: adapters.runtime.id, ...details }, message);
  });

  for (const result of await migrateToLatest(db)) {
    app.log.info({ migration: result.migrationName, status: result.status }, "Database migration");
  }
  await deleteExpiredSessions(db);
  // After the migrations: the platform version chosen in the dashboard, for the broker's tools and new instances.
  await app.images.load();
  // Before anything asks the broker: a pause stored before a restart still holds.
  await app.pause.load();
  // The app's loader, so loads of the notifier, the daily summary and the routes at the same time query the broker once.
  const { overview } = app;

  if (!cipher) {
    app.log.warn(
      "MASTER_KEY is not set: setup, login and stored credentials are unavailable (openssl rand -base64 32)",
    );
  } else if (adapters.broker.id === "demo") {
    if (await seedDemoAccounts(db, cipher)) app.log.info("Demo accounts added");
    if (await seedDemoChallenges(db)) app.log.info("Demo challenge profiles added");
  }
  // Parameter sets saved before they were encrypted at rest; changes nothing once done.
  if (cipher) await encryptStoredParameters(db, cipher, app.log);

  const poller = new AccountPoller({
    db,
    // The app's adapters: they reuse the answers for idle accounts (IDLE_ACCOUNT_POLL_SECONDS).
    adapters: app.adapters,
    accounts,
    log: app.log,
    statsIntervalMs: config.accountPollSeconds * 1000,
  });
  tradingDays.sync = (accountId) => poller.syncTradingDays(accountId);
  const notifier = new AlertNotifier({
    db,
    load: () => overview.overview(),
    ...(config.alertWebhookUrl ? { webhookUrl: config.alertWebhookUrl } : {}),
    ...(config.heartbeatUrl ? { heartbeatUrl: config.heartbeatUrl } : {}),
    locale: config.defaultLocale,
    log: app.log,
    intervalMs: config.alertCheckSeconds * 1000,
    disconnectGraceMs: config.alertDisconnectGraceSeconds * 1000,
    disconnectGraceClosedMs: config.alertDisconnectGraceClosedSeconds * 1000,
    resolveDelayMs: config.alertResolveDelaySeconds * 1000,
  });
  const lossGuard = new LossGuardService({
    db,
    adapters: app.adapters,
    accounts,
    labelPrefix: config.labelPrefix,
    log: app.log,
    pause: app.pause,
    intervalMs: config.accountPollSeconds * 1000,
  });
  const maintenance = new Maintenance({
    db,
    log: app.log,
    auditRetentionDays: config.auditRetentionDays,
    ...(config.backup.intervalHours > 0 ? { backup: config.backup } : {}),
    logArchive: app.logArchive,
  });
  // The demo runtime reports its own time sync; a real host's clock is measured against CLOCK_CHECK_URL.
  const clock =
    config.clockCheckUrl && adapters.runtime.id !== "demo"
      ? new ClockCheck({ url: config.clockCheckUrl, log: app.log })
      : undefined;
  const summary =
    config.dailySummary && config.alertWebhookUrl
      ? new DailySummary({
          db,
          load: () => overview.overview(),
          webhookUrl: config.alertWebhookUrl,
          ...config.dailySummary,
          locale: config.defaultLocale,
          log: app.log,
        })
      : undefined;
  const logRules = new LogRules({
    db,
    runtime: app.adapters.runtime,
    // Unknown while the account's broker cannot be asked: its instances then show none.
    openPositions: async (name) => {
      const { instances, accounts } = await overview.overview();
      const instance = instances.find((i) => i.name === name);
      const account = accounts.find((a) => a.number === instance?.account);
      return instance && account && !account.error ? instance.openPositions : undefined;
    },
    silent: async () => {
      const { instances } = await overview.overview();
      return new Set(instances.filter((i) => i.silentSince).map((i) => i.ref));
    },
    log: app.log,
  });
  // Starts managed instances again that a host or Docker restart ended (see the class for the rules).
  const paused = () => app.pause.active();
  const keeper = new InstanceKeeper({ db, runtime: app.adapters.runtime, log: app.log, paused });
  const scheduler = new Scheduler({
    db,
    runtime: app.adapters.runtime,
    news: app.newsCalendar,
    log: app.log,
    paused,
    // The quiet accounts follow the schedules' pauses right away, not only at the pause service's own check.
    checked: () =>
      app.pause.refresh().catch((error: unknown) => {
        app.log.warn({ err: error }, "Global pause check failed");
      }),
  });
  // Resuming hands the held instances to the scheduler, which starts them unless their schedule pauses them now.
  app.pause.onResume = () => scheduler.check();
  app.addHook("onClose", () => {
    app.pause.stop();
    keeper.stop();
    scheduler.stop();
    clock?.stop();
    app.images.stop();
    summary?.stop();
    poller.stop();
    notifier.stop();
    maintenance.stop();
    lossGuard.stop();
    logRules.stop();
  });

  if (await needsSetup(db)) {
    // One-time bootstrap secret for the first admin; not a broker credential. Invalid after setup.
    app.log.warn(`No admin yet. Open ${config.basePath}/setup and enter the setup token: ${setup.ensureToken()}`);
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      app.log.info({ signal }, "Shutting down");
      app.close().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
  }

  // Before the first overview, so a restart during the broker's maintenance still knows when markets are closed.
  await app.marketHours.load();
  await app.listen({ host: config.host, port: config.port });
  poller.start();
  notifier.start();
  maintenance.start();
  lossGuard.start();
  logRules.start();
  keeper.start();
  scheduler.start();
  app.pause.start();
  clock?.start();
  app.images.start();
  summary?.start();
  // In the background: reading an algo can take a few seconds (the cTrader CLI may run in a helper container).
  refreshAlgoMetadata({ db, broker: adapters.broker, algosDir: config.algosDir, log: app.log }).catch(
    (error: unknown) => {
      app.log.warn({ err: error }, "Algo metadata refresh failed");
    },
  );
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
}
