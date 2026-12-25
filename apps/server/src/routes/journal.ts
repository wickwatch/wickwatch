import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { JournalEntry, JournalInput } from "@wickwatch/core";
import { tagName } from "@wickwatch/core/rules";
import Type from "typebox";
import { findAccountId, type AccountDirectory } from "../accounts";
import type { Db } from "../db";
import { actor, requireAdmin } from "../plugins/auth";
import { ErrorBody } from "../plugins/errors";
import { audit } from "../services/audit";
import { knowsPosition, listTags, readEntry, saveEntry } from "../services/journal";

const PositionParams = Type.Object({
  number: Type.String({ minLength: 1 }),
  positionId: Type.String({ minLength: 1, maxLength: 64 }),
});

export const journalRoutes: FastifyPluginAsyncTypebox<{ db: Db; accounts: AccountDirectory }> = async (
  app,
  { db, accounts },
) => {
  app.get(
    "/journal/tags",
    {
      schema: {
        tags: ["journal"],
        summary: "The tags in use, by name",
        response: { 200: Type.Array(Type.String()) },
      },
    },
    async () =>
      listTags(
        db,
        (await accounts.list()).map((a) => a.id),
      ),
  );

  app.get(
    "/accounts/:number/positions/:positionId/journal",
    {
      schema: {
        tags: ["journal"],
        summary: "The note and tags of a trade",
        description:
          "Of the position, open or closed; its partial closes share them. Empty with `revision` 0 without any.",
        params: PositionParams,
        response: { 200: JournalEntry, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { number, positionId } = request.params;
      const id = await findAccountId(accounts, number);
      if (id === undefined) return reply.code(404).send({ error: "not_found" });
      return readEntry(db, id, positionId);
    },
  );

  app.put(
    "/accounts/:number/positions/:positionId/journal",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["journal"],
        summary: "Set the note and tags of a trade",
        description:
          "`revision` is that of the entry the change is based on; 409 `journal_changed` when it was changed since. " +
          "404 also for a position wickwatch has never seen. The audit log gets no text.",
        params: PositionParams,
        body: JournalInput,
        response: { 200: JournalEntry, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { number, positionId } = request.params;
      const accountId = await findAccountId(accounts, number);
      if (accountId === undefined || !(await knowsPosition(db, accountId, positionId))) {
        return reply.code(404).send({ error: "not_found" });
      }
      if (request.body.tags.some((tag) => !tagName(tag))) return reply.code(400).send({ error: "invalid_input" });
      const { userId } = actor(request);
      if (!(await saveEntry(db, { accountId, positionId, userId }, request.body))) {
        return reply.code(409).send({ error: "journal_changed" });
      }
      const entry = await readEntry(db, accountId, positionId);
      await audit(db, {
        action: "journal.update",
        target: `${number}/${positionId}`,
        details: { note: entry.note !== "", tags: entry.tags.length },
        ...actor(request),
      });
      return entry;
    },
  );
};
