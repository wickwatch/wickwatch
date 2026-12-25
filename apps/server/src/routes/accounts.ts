import {
  Account,
  AccountDeals,
  attributeDeals,
  EmergencyStopReport,
  isTimeZone,
  IsoTime,
  PositionChange,
  toIsoTime,
  TradeChart,
} from "@wickwatch/core";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";
import { decryptCredential, findAccount, findAccountById, findAccountId, type AccountDirectory } from "../accounts";
import type { Adapters } from "../adapters";
import type { Db } from "../db";
import { actor, requireAdmin, requireConfirmation } from "../plugins/auth";
import { ErrorBody } from "../plugins/errors";
import type { Cipher } from "../security/cipher";
import type { AccountPause } from "../services/account-pause";
import { accountReferences } from "../services/parameter-checks";
import { audit, auditOutcome } from "../services/audit";
import { stopAccount } from "../services/instance-keeper";
import { RECENT_DAYS } from "../services/deal-history";
import { forgetUnusedTags } from "../services/journal";
import { loadOverrides, loadRemembered } from "../services/overrides";
import { findPeriod } from "../services/periods";
import type { PositionHistory } from "../services/position-history";
import { DAY_MS } from "../services/schedules";
import type { SymbolCache } from "../services/symbols";
import { chartWindow, type CandleCache, type ChartBroker } from "../services/trade-chart";

const PositionParams = Type.Object({
  number: Type.String({ minLength: 1 }),
  positionId: Type.String({ minLength: 1 }),
});

export interface AccountRouteOptions {
  adapters: Adapters;
  accounts: AccountDirectory;
  db: Db;
  cipher: Cipher | undefined;
  labelPrefix: string;
  symbols: SymbolCache;
  positionHistory: PositionHistory;
  /** Missing when the broker adapter has no candles. */
  charts: { broker: ChartBroker; candles: CandleCache } | undefined;
  accountPause: AccountPause;
}

export const accountRoutes: FastifyPluginAsyncTypebox<AccountRouteOptions> = async (
  app,
  { adapters, accounts, db, cipher, labelPrefix, symbols, positionHistory, charts, accountPause },
) => {
  /** Accounts of the active broker adapter; rows of another adapter (e.g. demo) are not usable. */
  async function loadAccounts(id?: number): Promise<Account[]> {
    let query = db
      .selectFrom("accounts")
      .leftJoin("credentials", "credentials.id", "accounts.credential_id")
      .leftJoin("challenge_profiles", "challenge_profiles.account_id", "accounts.id")
      .select([
        "accounts.id",
        "accounts.adapter",
        "accounts.number",
        "accounts.broker",
        "accounts.currency",
        "accounts.display_name",
        "accounts.credential_id",
        "accounts.timezone",
        "credentials.label as credential_label",
        "challenge_profiles.account_id as challenge_account",
      ])
      .where("accounts.adapter", "=", adapters.broker.id)
      .orderBy("accounts.id");
    if (id !== undefined) query = query.where("accounts.id", "=", id);
    const [rows, { sizes, limits }] = await Promise.all([query.execute(), accountReferences(db)]);
    return rows.map((a) => {
      const accountSize = sizes.get(a.id);
      const lossLimits = limits.get(a.id);
      return {
        id: a.id,
        adapter: a.adapter,
        number: a.number,
        broker: a.broker,
        currency: a.currency,
        displayName: a.display_name,
        credentialId: a.credential_id,
        credentialLabel: a.credential_label,
        timezone: a.timezone,
        hasChallenge: a.challenge_account !== null,
        ...(accountSize ? { accountSize } : {}),
        ...(lossLimits ? { lossLimits } : {}),
      };
    });
  }

  /** Whether the broker shows this account for the given stored login. */
  async function brokerKnows(credentialId: number, number: string) {
    const credential = await db.selectFrom("credentials").selectAll().where("id", "=", credentialId).executeTakeFirst();
    if (!credential || !cipher) return { credential, found: undefined };
    const offered = await adapters.broker.accounts(decryptCredential(cipher, credential));
    return { credential, found: offered.find((a) => a.number === number) };
  }

  async function loadAccount(id: number): Promise<Account> {
    const [account] = await loadAccounts(id);
    if (!account) throw new Error(`Account ${String(id)} not found after write`);
    return account;
  }

  app.get(
    "/accounts",
    {
      schema: {
        tags: ["accounts"],
        summary: "Configured accounts of the active broker adapter",
        response: { 200: Type.Array(Account) },
      },
    },
    () => loadAccounts(),
  );

  app.post(
    "/accounts",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["accounts"],
        summary: "Add an account; it is looked up at the broker with the given credentials",
        body: Type.Object({
          number: Type.String({ minLength: 1, maxLength: 64 }),
          displayName: Type.String({ minLength: 1, maxLength: 100 }),
          credentialId: Type.Integer(),
          timezone: Type.Optional(Type.String()),
        }),
        response: { 201: Account, 400: ErrorBody, 403: ErrorBody, 409: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { number, displayName, credentialId, timezone } = request.body;
      if (!cipher) return reply.code(503).send({ error: "master_key_missing" });
      if (timezone !== undefined && !isTimeZone(timezone)) return reply.code(400).send({ error: "invalid_timezone" });

      const brokerId = adapters.broker.id;
      const duplicate = await db
        .selectFrom("accounts")
        .select("id")
        .where("adapter", "=", brokerId)
        .where("number", "=", number)
        .executeTakeFirst();
      if (duplicate) return reply.code(409).send({ error: "account_exists" });

      const { credential, found } = await brokerKnows(credentialId, number);
      if (!credential) return reply.code(400).send({ error: "credential_not_found" });
      if (!found) return reply.code(400).send({ error: "account_not_found_at_broker" });
      if (found.active === false) return reply.code(400).send({ error: "account_inactive" });

      const now = new Date().toISOString();
      const row = {
        adapter: brokerId,
        number,
        broker: found.broker,
        currency: found.currency,
        display_name: displayName,
        credential_id: credentialId,
        timezone: timezone ?? null,
        created_at: now,
        updated_at: now,
      };
      const { id } = await db.insertInto("accounts").values(row).returning("id").executeTakeFirstOrThrow();
      await audit(db, { action: "account.create", target: number, ...actor(request) });
      return reply.code(201).send(await loadAccount(id));
    },
  );

  app.patch(
    "/accounts/:id",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["accounts"],
        summary: "Rename an account or switch it to another stored login",
        params: Type.Object({ id: Type.Integer() }),
        body: Type.Object({
          displayName: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
          credentialId: Type.Optional(Type.Integer()),
        }),
        response: { 200: Account, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const { displayName, credentialId } = request.body;
      const account = await findAccountById(accounts, id);
      if (!account) return reply.code(404).send({ error: "not_found" });
      if (credentialId !== undefined && credentialId !== account.credentialId) {
        if (!cipher) return reply.code(503).send({ error: "master_key_missing" });
        const { credential, found } = await brokerKnows(credentialId, account.number);
        if (!credential) return reply.code(400).send({ error: "credential_not_found" });
        if (!found) return reply.code(400).send({ error: "account_not_found_at_broker" });
      }
      await db
        .updateTable("accounts")
        .set({
          ...(displayName !== undefined ? { display_name: displayName } : {}),
          ...(credentialId !== undefined ? { credential_id: credentialId } : {}),
          updated_at: new Date().toISOString(),
        })
        .where("id", "=", id)
        .execute();
      await audit(db, {
        action: "account.update",
        target: account.number,
        details: { changed: Object.keys(request.body) },
        ...actor(request),
      });
      return loadAccount(id);
    },
  );

  app.delete(
    "/accounts/:id",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["accounts"],
        summary: "Remove an account from wickwatch (nothing changes at the broker)",
        params: Type.Object({ id: Type.Integer() }),
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const account = await findAccountById(accounts, request.params.id);
      if (!account) return reply.code(404).send({ error: "not_found" });
      const used = await db
        .selectFrom("instances")
        .select("id")
        .where("account_id", "=", request.params.id)
        .executeTakeFirst();
      if (used) return reply.code(409).send({ error: "account_in_use" });
      await db.transaction().execute(async (trx) => {
        await trx.deleteFrom("accounts").where("id", "=", request.params.id).execute();
        await forgetUnusedTags(trx);
      });
      await audit(db, { action: "account.delete", target: account.number, ...actor(request) });
      return reply.code(204).send(null);
    },
  );

  app.get(
    "/accounts/:id/symbols",
    {
      schema: {
        tags: ["accounts"],
        summary: "Symbols the broker offers on the account (cached for an hour)",
        params: Type.Object({ id: Type.Integer() }),
        response: { 200: Type.Array(Type.String()), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const entry = await findAccountById(accounts, request.params.id);
      if (!entry) return reply.code(404).send({ error: "not_found" });
      return [...(await symbols.get(entry))].sort((a, b) => a.localeCompare(b));
    },
  );

  app.get(
    "/accounts/:number/deals",
    {
      schema: {
        tags: ["accounts"],
        summary: "The account's deals of the last days, each with the instance it belongs to",
        description:
          "Also the deals of no instance (manual trades, unclear ones), which no instance page shows. Asks the " +
          "broker, so it is loaded when needed and not with every poll.",
        params: Type.Object({ number: Type.String({ minLength: 1, maxLength: 64 }) }),
        querystring: Type.Object({
          days: Type.Optional(Type.Integer({ minimum: 1, maximum: RECENT_DAYS, default: 30 })),
        }),
        response: { 200: AccountDeals, 404: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { number } = request.params;
      const account = await findAccount(accounts, number);
      if (!account) return reply.code(404).send({ error: "not_found" });
      const now = new Date();
      const from = new Date(now.getTime() - (request.query.days ?? 30) * DAY_MS);
      const [instances, overrides, remembered, deals] = await Promise.all([
        adapters.runtime.list(),
        loadOverrides(db, adapters.broker.id),
        loadRemembered(db, adapters.broker.id),
        account.credentials().then((c) => adapters.broker.deals(c, number, from.toISOString(), now.toISOString())),
      ]);
      return {
        range: { from: toIsoTime(from), to: toIsoTime(now) },
        deals: attributeDeals({ instances, labelPrefix, overrides, remembered }, number, deals),
      };
    },
  );

  app.get(
    "/accounts/:number/positions/:positionId/changes",
    {
      schema: {
        tags: ["accounts"],
        summary: "Changes wickwatch noticed on a position (stop loss, take profit, volume, entry), oldest first",
        description:
          "Also for a closed position. The broker is not asked: wickwatch compares the values of each load, so `at` " +
          "is when a change was noticed and changes from before it first saw the position are missing.",
        params: PositionParams,
        response: { 200: Type.Array(PositionChange), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { number, positionId } = request.params;
      const id = await findAccountId(accounts, number);
      if (id === undefined) return reply.code(404).send({ error: "not_found" });
      return positionHistory.changes(id, positionId);
    },
  );

  app.get(
    "/accounts/:number/positions/:positionId/chart",
    {
      schema: {
        tags: ["accounts"],
        summary: "Candles around a position, open or closed, and its stop loss and take profit over its life",
        description:
          "`from` is when the position opened, `to` when it closed (missing while open). The candles start some bars " +
          "before the opening and end some after the close. `period` is the chart period wanted, e.g. the " +
          "instance's; a longer one is used when the trade does not fit, any one that fits without it. `levels` are " +
          "what wickwatch saw, like the changes. 501 when the broker adapter has no candles.",
        params: PositionParams,
        querystring: Type.Object({
          symbol: Type.String({ minLength: 1, maxLength: 64 }),
          from: IsoTime,
          to: Type.Optional(IsoTime),
          period: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
        }),
        response: { 200: TradeChart, 400: ErrorBody, 404: ErrorBody, 501: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { number, positionId } = request.params;
      const { symbol } = request.query;
      if (!charts) return reply.code(501).send({ error: "unsupported" });
      // An instance's period from a container label may be spelled otherwise (H1 for h1).
      const period =
        request.query.period === undefined ? undefined : findPeriod(charts.broker.periods, request.query.period);
      const account = await findAccount(accounts, number);
      if (!account) return reply.code(404).send({ error: "not_found" });
      const now = Date.now();
      const opened = Date.parse(request.query.from);
      const closed = request.query.to === undefined ? undefined : Date.parse(request.query.to);
      if (opened > now || (closed !== undefined && closed < opened) || (request.query.period && !period)) {
        return reply.code(400).send({ error: "invalid_input" });
      }
      const window = chartWindow({ opened, closed, now }, period, charts.broker.timed);
      const [bars, levels] = await Promise.all([
        charts.candles.get(account, symbol, window),
        positionHistory.levels(account.id, positionId),
      ]);
      return { period: window.period, candles: bars, levels };
    },
  );

  app.post(
    "/accounts/:number/positions/:positionId/close",
    {
      preHandler: [requireAdmin, requireConfirmation("positionId")],
      schema: {
        tags: ["accounts"],
        summary: "Close one open position at the broker",
        description: "Destructive. `confirm` must repeat the position id.",
        params: PositionParams,
        body: Type.Object({ confirm: Type.String() }),
        response: { 204: Type.Null(), 400: ErrorBody, 403: ErrorBody, 404: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { number, positionId } = request.params;
      const account = await findAccount(accounts, number);
      if (!account) return reply.code(404).send({ error: "not_found" });

      await auditOutcome(
        db,
        { action: "position.close", target: `${number}/${positionId}`, ...actor(request) },
        async () => adapters.broker.closePosition(await account.credentials(), number, positionId),
      );
      return reply.code(204).send(null);
    },
  );

  app.post(
    "/accounts/:number/orders/:orderId/cancel",
    {
      preHandler: [requireAdmin, requireConfirmation("orderId")],
      schema: {
        tags: ["accounts"],
        summary: "Cancel one pending order at the broker",
        description: "Destructive. `confirm` must repeat the order id.",
        params: Type.Object({ number: Type.String({ minLength: 1 }), orderId: Type.String({ minLength: 1 }) }),
        body: Type.Object({ confirm: Type.String() }),
        response: { 204: Type.Null(), 400: ErrorBody, 403: ErrorBody, 404: ErrorBody, 502: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { number, orderId } = request.params;
      const account = await findAccount(accounts, number);
      if (!account) return reply.code(404).send({ error: "not_found" });

      await auditOutcome(db, { action: "order.cancel", target: `${number}/${orderId}`, ...actor(request) }, async () =>
        adapters.broker.cancelOrder(await account.credentials(), number, orderId),
      );
      return reply.code(204).send(null);
    },
  );

  app.put(
    "/accounts/:number/positions/:positionId/attribution",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["accounts"],
        summary: "Attribute a position (and its deals) by hand",
        description: "`instance: null` means the position belongs to no instance, e.g. a manual trade.",
        params: PositionParams,
        body: Type.Object({ instance: Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()]) }),
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { number, positionId } = request.params;
      const id = await findAccountId(accounts, number);
      if (id === undefined) return reply.code(404).send({ error: "not_found" });
      const row = {
        instance: request.body.instance,
        user_id: request.user?.id ?? null,
        created_at: new Date().toISOString(),
      };
      await db
        .insertInto("attribution_overrides")
        .values({ account_id: id, position_id: positionId, ...row })
        .onConflict((oc) => oc.columns(["account_id", "position_id"]).doUpdateSet(row))
        .execute();
      await audit(db, {
        action: "attribution.set",
        target: `${number}/${positionId}`,
        details: { instance: request.body.instance },
        ...actor(request),
      });
      return reply.code(204).send(null);
    },
  );

  app.delete(
    "/accounts/:number/positions/:positionId/attribution",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["accounts"],
        summary: "Remove a manual attribution; the rules decide again",
        params: PositionParams,
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { number, positionId } = request.params;
      const id = await findAccountId(accounts, number);
      if (id === undefined) return reply.code(404).send({ error: "not_found" });
      await db
        .deleteFrom("attribution_overrides")
        .where("account_id", "=", id)
        .where("position_id", "=", positionId)
        .execute();
      await audit(db, { action: "attribution.clear", target: `${number}/${positionId}`, ...actor(request) });
      return reply.code(204).send(null);
    },
  );

  app.post(
    "/accounts/:number/pause",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["accounts"],
        summary: "Pause the account: stop asking the broker about it",
        description:
          "Only for an account without a running bot and without open positions or pending orders (409 `bot_running`, " +
          "`positions_open`). Its balance and equity from now are shown meanwhile. Ends when resumed or when a bot " +
          "runs on the account.",
        params: Type.Object({ number: Type.String({ minLength: 1 }) }),
        response: {
          200: Type.Object({ since: IsoTime }),
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          502: ErrorBody,
          503: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const account = await findAccount(accounts, request.params.number);
      if (!account) return reply.code(404).send({ error: "not_found" });
      const result = await accountPause.pause(account, actor(request));
      return "refused" in result ? reply.code(409).send({ error: result.refused }) : result;
    },
  );

  app.delete(
    "/accounts/:number/pause",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["accounts"],
        summary: "End the account's pause: wickwatch asks the broker again",
        params: Type.Object({ number: Type.String({ minLength: 1 }) }),
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const account = await findAccount(accounts, request.params.number);
      if (!account) return reply.code(404).send({ error: "not_found" });
      await accountPause.resume(account, actor(request));
      return reply.code(204).send(null);
    },
  );

  app.post(
    "/accounts/:number/emergency-stop",
    {
      preHandler: [requireAdmin, requireConfirmation("number")],
      schema: {
        tags: ["accounts"],
        summary: "Stop all instances of the account, cancel pending orders and close all positions",
        description: "Destructive. `confirm` must repeat the account number.",
        params: Type.Object({ number: Type.String({ minLength: 1 }) }),
        body: Type.Object({ confirm: Type.String() }),
        response: {
          200: EmergencyStopReport,
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          502: ErrorBody,
          503: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { number } = request.params;

      const account = await findAccount(accounts, number);
      if (!account) return reply.code(404).send({ error: "not_found" });

      return auditOutcome(
        db,
        { action: "account.emergency_stop", target: number, ...actor(request) },
        async () => {
          // Told to the global pause, so neither a pause nor a resume asked for meanwhile starts the account's bots again.
          return app.pause.halt(account.number, () =>
            stopAccount(db, account, { runtime: adapters.runtime, broker: adapters.broker, labelPrefix }),
          );
        },
        (report) => report,
      );
    },
  );
};
