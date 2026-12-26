import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { canonicalTimeZone, HiddenDimension, JournalCalendar, Statistics, Trades } from "@wickwatch/core";
import { DAY_KEY, JOURNAL, MONTH_KEY } from "@wickwatch/core/rules";
import Type from "typebox";
import { actor, requireAdmin } from "../plugins/auth";
import { ErrorBody } from "../plugins/errors";
import { audit } from "../services/audit";
import { showTrades } from "../services/hidden-trades";
import { loadCalendar, loadTrades, TRADE_CURSOR } from "../services/trades";
import {
  exportDeals,
  hideGroup,
  loadStatistics,
  type StatisticsDeps,
  type StatisticsQuery,
} from "../services/statistics";

/** A filter: one key, or several (in the query by repeating the parameter). */
const keys = (item: Type.TString, description: string) =>
  Type.Optional(Type.Array(item, { maxItems: 100, description: `${description}; any of several` }));

export const StatisticsQueryParams = Type.Object({
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 3650 })),
  account: keys(Type.String({ minLength: 1, maxLength: 64 }), "Only these accounts, by number"),
  bot: keys(Type.String({ minLength: 1, maxLength: 500 }), "Only these bots: a `key` of `bots`"),
  instance: keys(Type.String({ minLength: 1, maxLength: 500 }), "Only these instances: a `key` of `instances`"),
  symbol: keys(Type.String({ minLength: 1, maxLength: 100 }), "Only these symbols"),
  side: keys(Type.String({ pattern: "^(buy|sell)$" }), "Only this direction: `buy` or `sell`"),
  month: keys(Type.String({ pattern: MONTH_KEY.source }), "Only trades closed in these months, e.g. `2026-12`"),
  weekday: keys(
    Type.String({ pattern: "^([0-6]|unknown)$" }),
    "Only trades opened on these weekdays: `0` for Sunday to `6`, or `unknown`",
  ),
  hour: keys(
    Type.String({ pattern: "^(1?[0-9]|2[0-3]|unknown)$" }),
    "Only trades opened in these hours: `0` to `23`, or `unknown`",
  ),
  tag: keys(
    Type.String({ minLength: 1, maxLength: JOURNAL.tag }),
    "Only trades with these tags, upper and lower case ignored; `,` for those without a tag",
  ),
  timeZone: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: "IANA time zone; UTC without it" })),
});

export const TRADES_MAX_LIMIT = 200;
/** What `/trades` takes besides the filters of the statistics. */
export const TradesQueryParams = Type.Object({
  day: Type.Optional(
    Type.String({
      pattern: DAY_KEY.source,
      format: "date",
      description: "Only trades closed on this day, e.g. `2026-12-03`",
    }),
  ),
  withNote: Type.Optional(Type.Boolean({ description: "Only trades with a note (`true`) or without (`false`)" })),
  before: Type.Optional(
    Type.String({ pattern: TRADE_CURSOR.source, maxLength: 300, description: "`next` of the page before" }),
  ),
  limit: Type.Optional(
    Type.Integer({ minimum: 1, maximum: TRADES_MAX_LIMIT, description: "Trades per page; default 50" }),
  ),
});
export const TRADES_LIMIT = 50;

/** With one spelling per time zone, as formatters are kept for each; undefined for an unknown one. */
export function readStatisticsQuery({
  days,
  timeZone: zone,
  ...filters
}: Type.Static<typeof StatisticsQueryParams>): StatisticsQuery | undefined {
  if (zone === undefined) return { days, filters };
  const timeZone = canonicalTimeZone(zone);
  return timeZone === undefined ? undefined : { days, filters, timeZone };
}

export const statisticsRoutes: FastifyPluginAsyncTypebox<StatisticsDeps> = async (app, deps) => {
  app.get(
    "/statistics",
    {
      schema: {
        tags: ["overview"],
        summary:
          "Key figures of the closed trades per bot, instance, symbol, account, side, month, weekday, hour and tag",
        description:
          "From the stored trades, without asking the broker. Without `days`, all trades. Money figures are per " +
          "currency (`money`) and never added up across currencies; win rate and R span the " +
          "currencies of a group, R only its trades with a known initial stop loss (`rTrades`). " +
          "`month` is that of the closing, `weekday` and `hour` those of the opening, in `timeZone`. Filters of different kinds all apply; of several " +
          "values of one kind, any. A trade with several tags counts in each group of `tag`, so these do not add up to the total. " +
          "`incomplete` names accounts that miss trades of the range: `older` ones not loaded yet, or all since `until`. Deleted instances and bots in `hidden` are left out.",
        querystring: StatisticsQueryParams,
        response: { 200: Statistics, 400: ErrorBody, 404: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const query = readStatisticsQuery(request.query);
      if (!query) return reply.code(400).send({ error: "invalid_timezone" });
      return (await loadStatistics(deps, query)) ?? reply.code(404).send({ error: "not_found" });
    },
  );

  app.post(
    "/statistics/hidden",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["overview"],
        summary: "Leave a deleted instance or bot out of the statistics",
        description:
          "By its `key` in `groups.instance` or `groups.bot`; 409 `bot_in_use` while it exists or an instance runs it. Only trades " +
          "opened until now, so a new instance of that name counts. The trades stay stored: accounts, challenges and the " +
          "journal do not change.",
        body: Type.Object({ dimension: HiddenDimension, key: Type.String({ minLength: 1, maxLength: 500 }) }),
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody, 409: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const result = await hideGroup(deps, request.body);
      if ("error" in result) return reply.code(result.error === "not_found" ? 404 : 409).send(result);
      await audit(deps.db, {
        action: "statistics.hide",
        target: result.name,
        details: { dimension: request.body.dimension },
        ...actor(request),
      });
      return reply.code(204).send(null);
    },
  );

  app.delete(
    "/statistics/hidden/:id",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["overview"],
        summary: "Show a hidden instance or bot in the statistics again",
        params: Type.Object({ id: Type.Integer() }),
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const name = await showTrades(deps.db, request.params.id);
      if (name === undefined) return reply.code(404).send({ error: "not_found" });
      await audit(deps.db, { action: "statistics.show", target: name, ...actor(request) });
      return reply.code(204).send(null);
    },
  );

  app.get(
    "/trades",
    {
      schema: {
        tags: ["journal"],
        summary: "Closed trades of all accounts with their notes and tags, newest first",
        description:
          "The trades `/statistics` counts and those hidden there, one entry per closed deal, with the same filters and also by tag and note, in pages: " +
          "`next` of one page is `before` of the next. `total` is over all matching trades, not only the page; `bots`, " +
          "`instances`, `symbols`, `months` and `tags` are what can be filtered by.",
        querystring: Type.Object({ ...StatisticsQueryParams.properties, ...TradesQueryParams.properties }),
        response: { 200: Trades, 400: ErrorBody, 404: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { day, withNote, before, limit = TRADES_LIMIT, ...rest } = request.query;
      const query = readStatisticsQuery(rest);
      if (!query) return reply.code(400).send({ error: "invalid_timezone" });
      const found = await loadTrades(deps, { ...query, day, withNote, before, limit });
      return found ?? reply.code(404).send({ error: "not_found" });
    },
  );

  app.get(
    "/journal/calendar",
    {
      schema: {
        tags: ["journal"],
        summary: "Net result, trades and notes per day of a month",
        description:
          "By the day the trades closed on, in `timeZone`; with the filters of `/trades`. A day with only costs, e.g. " +
          "the commission of an opening, has 0 `trades`; days with neither are left out. `incomplete` names accounts that miss trades.",
        querystring: Type.Object({
          ...Type.Omit(StatisticsQueryParams, ["days", "month"]).properties,
          withNote: TradesQueryParams.properties.withNote,
          month: Type.String({ pattern: MONTH_KEY.source, description: "E.g. `2026-12`" }),
        }),
        response: { 200: JournalCalendar, 400: ErrorBody, 404: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { month, withNote, ...rest } = request.query;
      const query = readStatisticsQuery(rest);
      if (!query) return reply.code(400).send({ error: "invalid_timezone" });
      return (await loadCalendar(deps, { ...query, month, withNote })) ?? reply.code(404).send({ error: "not_found" });
    },
  );

  app.get(
    "/statistics/trades.csv",
    {
      schema: {
        tags: ["overview"],
        summary: "The trades of the statistics as a CSV file",
        description:
          "One line per closed deal that changed the balance, times in `timeZone`. `decimal=comma` writes a decimal comma and puts semicolons " +
          "between the fields. The file name ends in `-incomplete` when trades of the range are missing (see `incomplete` " +
          "of `/statistics`).",
        querystring: Type.Object({
          ...StatisticsQueryParams.properties,
          decimal: Type.Optional(Type.Union([Type.Literal("point"), Type.Literal("comma")])),
        }),
        // No schema for 200 on purpose, as for the log file: the text goes out as it is.
        response: { 400: ErrorBody, 404: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { decimal, ...rest } = request.query;
      const query = readStatisticsQuery(rest);
      if (!query) return reply.code(400).send({ error: "invalid_timezone" });
      const file = await exportDeals(deps, { ...query, decimalComma: decimal === "comma" });
      if (!file) return reply.code(404).send({ error: "not_found" });
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
      return reply
        .type("text/csv; charset=utf-8")
        .header(
          "content-disposition",
          `attachment; filename="wickwatch-trades-${stamp}${file.incomplete ? "-incomplete" : ""}.csv"`,
        )
        .send(file.csv as never);
    },
  );
};
