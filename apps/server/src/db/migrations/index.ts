import type { Migration } from "kysely/migration";
import { initial } from "./0001-initial";
import { sessions } from "./0002-sessions";
import { challenges } from "./0003-challenges";
import { attributionOverrides } from "./0004-attribution-overrides";
import { algos } from "./0005-algos";
import { instances } from "./0006-instances";
import { notifiedAlerts } from "./0007-notified-alerts";
import { guardTrips } from "./0008-guard-trips";
import { colorParameters } from "./0009-color-parameters";
import { algoMetadataReader } from "./0010-algo-metadata-reader";
import { instanceShouldRun } from "./0011-instance-should-run";
import { tradingDaysFrom } from "./0012-trading-days-from";
import { dailySummaries } from "./0013-daily-summaries";
import { instanceStoppedByUser } from "./0014-instance-stopped-by-user";
import { apiTokens } from "./0015-api-tokens";
import { auditApiToken } from "./0016-audit-api-token";
import { parameterTemplates } from "./0017-parameter-templates";
import { algoSettings } from "./0018-algo-settings";
import { marketHours } from "./0019-market-hours";
import { algoRiskParameter } from "./0020-algo-risk-parameter";
import { schedules } from "./0021-schedules";
import { instanceSchedules } from "./0022-instance-schedules";
import { sessionRemember } from "./0023-session-remember";
import { positionHistory } from "./0024-position-history";
import { logRules } from "./0025-log-rules";
import { attributionRemembered } from "./0026-attribution-remembered";
import { images } from "./0027-images";
import { globalPause } from "./0028-global-pause";
import { accountPause } from "./0029-account-pause";
import { instanceSilence } from "./0030-instance-silence";
import { stopPending } from "./0031-stop-pending";
import { holidayCalendars } from "./0032-holiday-calendars";
import { deals } from "./0033-deals";
import { instanceAlgos } from "./0034-instance-algos";
import { journal } from "./0035-journal";
import { markets } from "./0036-markets";
import { hiddenTrades } from "./0037-hidden-trades";

// Migrations are imported statically so they end up in the server bundle.
// Keys sort lexicographically and define the order; never rename or remove one.
export const migrations: Record<string, Migration> = {
  "0001-initial": initial,
  "0002-sessions": sessions,
  "0003-challenges": challenges,
  "0004-attribution-overrides": attributionOverrides,
  "0005-algos": algos,
  "0006-instances": instances,
  "0007-notified-alerts": notifiedAlerts,
  "0008-guard-trips": guardTrips,
  "0009-color-parameters": colorParameters,
  "0010-algo-metadata-reader": algoMetadataReader,
  "0011-instance-should-run": instanceShouldRun,
  "0012-trading-days-from": tradingDaysFrom,
  "0013-daily-summaries": dailySummaries,
  "0014-instance-stopped-by-user": instanceStoppedByUser,
  "0015-api-tokens": apiTokens,
  "0016-audit-api-token": auditApiToken,
  "0017-parameter-templates": parameterTemplates,
  "0018-algo-settings": algoSettings,
  "0019-market-hours": marketHours,
  "0020-algo-risk-parameter": algoRiskParameter,
  "0021-schedules": schedules,
  "0022-instance-schedules": instanceSchedules,
  "0023-session-remember": sessionRemember,
  "0024-position-history": positionHistory,
  "0025-log-rules": logRules,
  "0026-attribution-remembered": attributionRemembered,
  "0027-images": images,
  "0028-global-pause": globalPause,
  "0029-account-pause": accountPause,
  "0030-instance-silence": instanceSilence,
  "0031-stop-pending": stopPending,
  "0032-holiday-calendars": holidayCalendars,
  "0033-deals": deals,
  "0034-instance-algos": instanceAlgos,
  "0035-journal": journal,
  "0036-markets": markets,
  "0037-hidden-trades": hiddenTrades,
};
