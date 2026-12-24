import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Statistics } from "@wickwatch/core";
import Type from "typebox";
import { ErrorBody } from "../plugins/errors";
import { loadStatistics, type StatisticsDeps } from "../services/statistics";

export const statisticsRoutes: FastifyPluginAsyncTypebox<StatisticsDeps> = async (app, deps) => {
  app.get(
    "/statistics",
    {
      schema: {
        tags: ["overview"],
        summary: "Key figures of the closed trades per bot, instance, symbol and account",
        description:
          "From the stored trades, without asking the broker. Without `days`, all trades. Money figures are per " +
          "currency (`money`) and never added up across currencies; win rate and R span the " +
          "currencies of a group, R only its trades with a known initial stop loss (`rTrades`). " +
          "`incomplete` names accounts that miss trades of the range: `older` ones not loaded yet, or all since `until`.",
        querystring: Type.Object({
          days: Type.Optional(Type.Integer({ minimum: 1, maximum: 3650 })),
          account: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
        }),
        response: { 200: Statistics, 404: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) =>
      (await loadStatistics(deps, request.query)) ?? reply.code(404).send({ error: "not_found" }),
  );
};
