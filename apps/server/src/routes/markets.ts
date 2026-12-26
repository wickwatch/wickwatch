import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Markets, MarketsInput } from "@wickwatch/core";
import type { AccountDirectory } from "../accounts";
import type { Db } from "../db";
import { actor, requireAdmin } from "../plugins/auth";
import { ErrorBody } from "../plugins/errors";
import { audit } from "../services/audit";
import { readMarkets, saveMarkets } from "../services/markets";

export const marketRoutes: FastifyPluginAsyncTypebox<{ db: Db; accounts: AccountDirectory }> = async (
  app,
  { db, accounts },
) => {
  const read = async () =>
    readMarkets(
      db,
      (await accounts.list()).map((a) => a.id),
    );

  app.get(
    "/markets",
    {
      schema: {
        tags: ["markets"],
        summary: "Which symbols are the same market, and the symbols to choose from",
        response: { 200: Markets },
      },
    },
    read,
  );

  app.put(
    "/markets",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["markets"],
        summary: "Set which symbols are the same market",
        description:
          "Replaces all of them: a symbol left out stands for itself. A symbol can be in one market only; names that " +
          "differ only in case are the same market.",
        body: MarketsInput,
        response: { 200: Markets, 400: ErrorBody, 403: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await saveMarkets(db, request.body))) return reply.code(400).send({ error: "invalid_input" });
      const markets = await read();
      await audit(db, {
        action: "market.update",
        details: { markets: new Set(markets.assigned.map((a) => a.market)).size, symbols: markets.assigned.length },
        ...actor(request),
      });
      return markets;
    },
  );
};
