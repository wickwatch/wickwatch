import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { canonicalTimeZone, Statistics } from "@wickwatch/core";
import Type from "typebox";
import { ErrorBody } from "../plugins/errors";
import { exportDeals, loadStatistics, type StatisticsDeps } from "../services/statistics";

const Query = Type.Object({
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 3650 })),
  account: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  bot: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: "Only this bot: a `key` of `bots`" })),
  timeZone: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: "IANA time zone; UTC without it" })),
});

/** With one spelling per time zone, as formatters are kept for each; undefined for an unknown one. */
function withZone<T extends { timeZone?: string }>(query: T): T | undefined {
  if (query.timeZone === undefined) return query;
  const timeZone = canonicalTimeZone(query.timeZone);
  return timeZone === undefined ? undefined : { ...query, timeZone };
}

export const statisticsRoutes: FastifyPluginAsyncTypebox<StatisticsDeps> = async (app, deps) => {
  app.get(
    "/statistics",
    {
      schema: {
        tags: ["overview"],
        summary: "Key figures of the closed trades per bot, instance, symbol, account, weekday and hour",
        description:
          "From the stored trades, without asking the broker. Without `days`, all trades. Money figures are per " +
          "currency (`money`) and never added up across currencies; win rate and R span the " +
          "currencies of a group, R only its trades with a known initial stop loss (`rTrades`). " +
          "`weekday` and `hour` are those of the opening in `timeZone`. " +
          "`incomplete` names accounts that miss trades of the range: `older` ones not loaded yet, or all since `until`.",
        querystring: Query,
        response: { 200: Statistics, 400: ErrorBody, 404: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const query = withZone(request.query);
      if (!query) return reply.code(400).send({ error: "invalid_timezone" });
      return (await loadStatistics(deps, query)) ?? reply.code(404).send({ error: "not_found" });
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
          ...Query.properties,
          decimal: Type.Optional(Type.Union([Type.Literal("point"), Type.Literal("comma")])),
        }),
        // No schema for 200 on purpose, as for the log file: the text goes out as it is.
        response: { 400: ErrorBody, 404: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { decimal, ...rest } = request.query;
      const query = withZone(rest);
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
