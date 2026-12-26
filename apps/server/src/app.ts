import rateLimit from "@fastify/rate-limit";
import { TypeBoxValidatorCompiler, type TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Fastify from "fastify";
import { dbAccountDirectory } from "./accounts";
import type { Adapters } from "./adapters";
import { SetupState } from "./auth/setup";
import type { Config } from "./config";
import type { Db } from "./db";
import { auth } from "./plugins/auth";
import { errors } from "./plugins/errors";
import { openapi } from "./plugins/openapi";
import { web } from "./plugins/web";
import { loadChallengeTemplates } from "./challenges/templates";
import { accountRoutes } from "./routes/accounts";
import { algoRoutes } from "./routes/algos";
import { apiTokenRoutes } from "./routes/api-tokens";
import { auditRoutes } from "./routes/audit";
import { challengeRoutes } from "./routes/challenges";
import { authRoutes } from "./routes/auth";
import { credentialRoutes } from "./routes/credentials";
import { healthRoutes } from "./routes/health";
import { instanceRoutes } from "./routes/instances";
import { managedInstanceRoutes } from "./routes/managed-instances";
import { platformRoutes } from "./routes/platform";
import { pauseRoutes } from "./routes/pause";
import { journalRoutes } from "./routes/journal";
import { marketRoutes } from "./routes/markets";
import { mcpRoutes } from "./routes/mcp";
import { overviewRoutes } from "./routes/overview";
import { parameterTemplateRoutes } from "./routes/parameter-templates";
import { holidayCalendarRoutes } from "./routes/holiday-calendars";
import { scheduleRoutes } from "./routes/schedules";
import { statisticsRoutes } from "./routes/statistics";
import { systemRoutes } from "./routes/system";
import { createCipher } from "./security/cipher";
import { createDealHistory, type DealHistory } from "./services/deal-history";
import { DealStore, withDealStore } from "./services/deal-store";
import { LogArchive, logReader, withLogArchive } from "./services/log-archive";
import { LogTracker } from "./services/log-tracker";
import { MarketHoursCache } from "./services/market-hours";
import { NewsCalendar } from "./services/news-calendar";
import { GlobalPauseService, withPause } from "./services/global-pause";
import { IdleAccounts } from "./services/idle-accounts";
import { AccountPause } from "./services/account-pause";
import { OverviewLoader, withChangeNotice } from "./services/overview";
import { PositionHistory, withPositionHistory } from "./services/position-history";
import { Images } from "./services/images";
import { createSecurityNotifier } from "./services/security-notice";
import { createSymbolCache } from "./services/symbols";
import { chartBroker, createCandleCache } from "./services/trade-chart";

declare module "fastify" {
  interface FastifyInstance {
    /** Shared by the routes, the notifier and the daily summary, so concurrent loads query runtime and broker once. */
    overview: OverviewLoader;
    /** The deals older than the detail ranges, and what the stored deals miss; the poller loads both. */
    dealHistory: DealHistory;
    /** The adapters as the app uses them (archiving logs, dropping the overview's shared load); for the services. */
    adapters: Adapters;
    /** Trading hours of the instances' symbols, asked in the background. */
    marketHours: MarketHoursCache;
    /** Logs of replaced containers, for the hourly cleanup; undefined with LOG_ARCHIVE=off. */
    logArchive: LogArchive | undefined;
    /** The economic calendar for the news pauses of schedules, for the scheduler. */
    newsCalendar: NewsCalendar;
    /** The platform image new instances run on, and newer versions of it and of wickwatch. */
    images: Images;
    /** The global pause and the accounts whose bots are all paused: the broker is not asked about them. */
    pause: GlobalPauseService;
  }
}

export interface AppDeps {
  config: Config;
  db: Db;
  adapters: Adapters;
  version: string;
  /** First-run state; main.ts prints its token when no user exists yet. */
  setup?: SetupState;
  /** Overrides pino options, e.g. `false` in tests. */
  logger?: boolean;
  /** Called after a challenge profile was saved, so the poller marks its trading days right away. */
  onChallengeSaved?: (accountId: number) => void;
}

export type App = Awaited<ReturnType<typeof buildApp>>;

export async function buildApp({
  config,
  db,
  adapters: given,
  version,
  setup = new SetupState(),
  logger,
  onChallengeSaved,
}: AppDeps) {
  const { trustProxy } = config;
  const app = Fastify({
    // A hop count is supported at runtime but missing from Fastify's types.
    trustProxy: typeof trustProxy === "number" ? (_address: string, hop: number) => hop < trustProxy : trustProxy,
    logger: logger ?? {
      level: config.logLevel,
      redact: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
    },
  })
    .withTypeProvider<TypeBoxTypeProvider>()
    .setValidatorCompiler(TypeBoxValidatorCompiler);

  const { basePath, labelPrefix } = config;
  const logArchive = config.logArchive ? new LogArchive(config.logArchive) : undefined;
  // Every action that changes what the overview shows drops its shared load, whoever runs it.
  const cipher = config.masterKey ? createCipher(config.masterKey) : undefined;
  const accounts = dbAccountDirectory(db, cipher, given.broker.id);
  const positionHistory = new PositionHistory({ db, accounts, log: app.log });
  const pause = new GlobalPauseService({
    db,
    runtime: given.runtime,
    brokerId: given.broker.id,
    labelPrefix,
    log: app.log,
    onChange: () => {
      overview.invalidate("broker");
      idle?.forget();
    },
  });
  // Innermost, so every use of the broker (poller, loss guard, overview, routes) is held back alike.
  const pausedBroker = withPause(given.broker, pause);
  // Below the answers kept for idle accounts: a kept one says nothing about the time since.
  const dealStore = new DealStore({ db, accounts, log: app.log });
  const storingBroker = withDealStore(pausedBroker, dealStore);
  const idle =
    config.idleAccountPollSeconds > 0
      ? new IdleAccounts({
          broker: storingBroker,
          runtime: given.runtime,
          labelPrefix,
          refreshMs: config.idleAccountPollSeconds * 1000,
        })
      : undefined;
  const adapters = withPositionHistory(
    withChangeNotice(
      {
        ...given,
        broker: idle?.broker ?? storingBroker,
        runtime: withLogArchive(given.runtime, logArchive, app.log),
      },
      (change) => {
        overview.invalidate(change);
        idle?.forget();
        // A bot started or stopped by hand ends or begins an account's quiet time at once, not at the next check. The
        // runtime is asked again: a bot without a managed row changes no row, only what runs.
        pause.refresh({ runtime: change === "runtime" }).catch((error: unknown) => {
          app.log.warn({ err: error }, "Global pause check failed");
        });
      },
    ),
    positionHistory,
  );
  const symbols = createSymbolCache(adapters.broker);
  const chartSource = chartBroker(adapters.broker);
  const charts = chartSource && { broker: chartSource, candles: createCandleCache(chartSource) };
  const history = createDealHistory(pausedBroker, dealStore, app.log);
  const readLog = logReader(adapters.runtime, logArchive);
  const logTracker = new LogTracker(adapters.runtime, app.log);
  const marketHours = new MarketHoursCache({ adapters, log: app.log, db });
  // The demo has no registry to ask.
  const images = new Images({
    db,
    broker: adapters.broker,
    runtime: adapters.runtime,
    log: app.log,
    version,
    check: config.updateCheck && adapters.runtime.id !== "demo",
  });
  const overview = new OverviewLoader({
    updates: () => images.updates(),
    adapters,
    directory: accounts,
    db,
    labelPrefix,
    logTracker,
    log: app.log,
    marketHours,
    pause: () => pause.current(),
    stoppedByPause: () => pause.stoppedByPause(),
    holds: (account) => pause.holds(account),
  });
  const accountPause = new AccountPause({
    db,
    broker: storingBroker,
    runtime: given.runtime,
    labelPrefix,
    // Read again with the runtime: what the pause holds changes now, not at the next check.
    onChange: async () => {
      await pause.refresh();
      overview.invalidate("broker");
      idle?.forget();
    },
  });
  app.decorate("overview", overview);
  app.decorate("dealHistory", history);
  app.decorate("pause", pause);
  app.decorate("adapters", adapters);
  app.decorate("marketHours", marketHours);
  app.decorate("images", images);
  app.decorate("logArchive", logArchive);
  const newsCalendar = new NewsCalendar({ db, log: app.log, url: config.newsCalendarUrl });
  app.decorate("newsCalendar", newsCalendar);

  await app.register(errors);
  await app.register(rateLimit, { global: false });
  await app.register(auth, { db, basePath, mcp: config.mcp });
  await app.register(openapi, { basePath, version });

  // Health is also reachable at the root, for proxies that strip or ignore the base path.
  await app.register(healthRoutes, { db, version });
  if (basePath) await app.register(healthRoutes, { db, version, prefix: basePath });

  const api = `${basePath}/api/v1`;
  await app.register(authRoutes, { db, cipher, setup, basePath, prefix: `${api}/auth` });
  await app.register(systemRoutes, { config, adapters, version, prefix: api });
  await app.register(platformRoutes, { db, images, prefix: api });
  await app.register(pauseRoutes, { pause, prefix: api });
  await app.register(overviewRoutes, { adapters, overview, prefix: api });
  await app.register(instanceRoutes, {
    adapters,
    accounts,
    db,
    labelPrefix,
    logTracker,
    readLog,
    history,
    marketHours,
    prefix: api,
  });
  const statistics = {
    db,
    accounts,
    deals: dealStore,
    runtime: adapters.runtime,
    brokerId: adapters.broker.id,
    labelPrefix,
    pause,
  };
  await app.register(journalRoutes, { db, accounts, prefix: api });
  await app.register(marketRoutes, { db, accounts, prefix: api });
  await app.register(statisticsRoutes, { ...statistics, prefix: api });
  await app.register(credentialRoutes, { db, cipher, adapters, prefix: api });
  await app.register(accountRoutes, {
    adapters,
    accounts,
    db,
    cipher,
    labelPrefix,
    symbols,
    positionHistory,
    charts,
    accountPause,
    prefix: api,
  });
  const templates = await loadChallengeTemplates(config.challengeTemplatesDir, app.log);
  await app.register(challengeRoutes, {
    db,
    accounts,
    templates,
    ...(onChallengeSaved ? { onSaved: onChallengeSaved } : {}),
    prefix: api,
  });
  await app.register(algoRoutes, { db, adapters, algosDir: config.algosDir, prefix: api });
  await app.register(parameterTemplateRoutes, { db, cipher, prefix: api });
  await app.register(auditRoutes, { db, prefix: api });
  const notify = config.alertWebhookUrl
    ? createSecurityNotifier({ webhookUrl: config.alertWebhookUrl, locale: config.defaultLocale, log: app.log })
    : undefined;
  await app.register(apiTokenRoutes, {
    db,
    cipher,
    notify,
    require2fa: config.apiTokensRequire2fa,
    prefix: api,
  });
  await app.register(holidayCalendarRoutes, { db, prefix: api });
  await app.register(scheduleRoutes, { db, news: newsCalendar, brokerId: adapters.broker.id, prefix: api });
  await app.register(managedInstanceRoutes, {
    images,
    adapters,
    accounts,
    db,
    cipher,
    symbols,
    labelPrefix,
    algosDir: config.algosDir,
    prefix: api,
  });
  // Off with MCP=off: then there is no route, and <base>/mcp answers 404 like any unknown path.
  if (config.mcp) {
    await app.register(mcpRoutes, {
      path: `${basePath}/mcp`,
      version,
      adapters,
      accounts,
      db,
      overview,
      labelPrefix,
      logTracker,
      readLog,
      history,
      marketHours,
      positionHistory,
      statistics,
      cipher,
    });
  }
  await app.register(web, { basePath, distDir: config.webDistDir });

  app.addHook("onClose", async () => {
    await adapters.broker.dispose?.();
    await db.destroy();
  });

  return app;
}
