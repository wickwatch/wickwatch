import { sql } from "kysely";
import { NO_MIGRATIONS } from "kysely/migration";
import { afterEach, describe, expect, it } from "vitest";
import { createDatabase, createMigrator, migrateToLatest, type Db } from "../src/db";

let db: Db;
afterEach(async () => {
  await db.destroy();
});

describe("database", () => {
  it("repairs colour parameters of algos uploaded before the colour type", async () => {
    db = createDatabase({ client: "sqlite", filename: ":memory:" });
    await createMigrator(db).migrateTo("0008-guard-trips");
    const metadata = {
      name: "Oldman",
      parameters: [
        { name: "SLColor", type: "string", default: { A: 255, R: 255, G: 0, B: 0 } },
        { name: "Tag", type: "string", default: "x" },
      ],
    };
    await db
      .insertInto("algos")
      .values({
        name: "Oldman",
        version: "4.03",
        sha256: "a".repeat(64),
        file_path: "Oldman/4.03/Oldman.algo",
        size: 1,
        build_time: null,
        full_access: 1,
        metadata: JSON.stringify(metadata),
        uploaded_by: null,
        uploaded_at: "2026-09-28T00:00:00.000Z",
      })
      .execute();
    await migrateToLatest(db);
    const row = await db.selectFrom("algos").select("metadata").executeTakeFirstOrThrow();
    expect((JSON.parse(row.metadata) as typeof metadata).parameters).toEqual([
      { name: "SLColor", type: "color", default: "#FFFF0000" },
      { name: "Tag", type: "string", default: "x" },
    ]);
  });

  it("takes over which algo the instances ran from their configurations", async () => {
    db = createDatabase({ client: "sqlite", filename: ":memory:" });
    await createMigrator(db).migrateTo("0033-deals");
    const at = (day: number) => `2026-10-0${String(day)}T00:00:00.000Z`;
    await sql`INSERT INTO accounts (id, adapter, number, broker, currency, display_name, created_at, updated_at)
      VALUES (1, 'demo', '1', 'Demo', 'USD', 'Demo', ${at(1)}, ${at(1)})`.execute(db);
    await sql`INSERT INTO instances (id, name, account_id, created_at) VALUES (1, 'x1', 1, ${at(1)})`.execute(db);
    for (const [index, algo] of ["A", "A", "B", "A"].entries()) {
      await sql`INSERT INTO instance_configs
        (instance_id, version, algo_name, algo_version, symbol, period, parameters, attribution, created_at)
        VALUES (1, ${index + 1}, ${algo}, '1', 'GER40', 'h1', '{}', 'auto', ${at(index + 1)})`.execute(db);
    }
    await migrateToLatest(db);
    const rows = await db
      .selectFrom("instance_algos")
      .select(["account_id", "instance", "algo_name", "since"])
      .execute();
    const row = (algo_name: string, day: number) => ({ account_id: 1, instance: "x1", algo_name, since: at(day) });
    expect(rows).toEqual([row("A", 1), row("B", 3), row("A", 4)]);
  });

  it("migrates up, is idempotent and migrates down", async () => {
    db = createDatabase({ client: "sqlite", filename: ":memory:" });
    expect((await migrateToLatest(db)).map((r) => r.status)).toEqual(Array(37).fill("Success"));
    expect(await migrateToLatest(db)).toEqual([]);

    const tables = (await db.introspection.getTables()).map((t) => t.name).sort();
    expect(tables).toEqual([
      "accounts",
      "algo_settings",
      "algos",
      "api_tokens",
      "attribution_overrides",
      "attribution_remembered",
      "audit_log",
      "challenge_profiles",
      "credentials",
      "daily_stats",
      "daily_summaries",
      "deal_coverage",
      "deals",
      "guard_trips",
      "hidden_algos",
      "hidden_trades",
      "holiday_calendars",
      "instance_algos",
      "instance_configs",
      "instance_schedules",
      "instances",
      "journal_entries",
      "journal_entry_tags",
      "journal_tags",
      "log_rule_actions",
      "market_hours",
      "market_symbols",
      "news_events",
      "notified_alerts",
      "parameter_templates",
      "position_history",
      "schedules",
      "sessions",
      "settings",
      "users",
    ]);

    const { error } = await createMigrator(db).migrateTo(NO_MIGRATIONS);
    expect(error).toBeUndefined();
    expect(await db.introspection.getTables()).toEqual([]);
  });

  it("enforces roles and foreign keys", async () => {
    db = createDatabase({ client: "sqlite", filename: ":memory:" });
    await migrateToLatest(db);
    const now = new Date().toISOString();
    const user = {
      username: "admin",
      password_hash: "x",
      totp_secret: null,
      totp_last_counter: null,
      created_at: now,
      updated_at: now,
    };

    await expect(
      db
        .insertInto("users")
        .values({ ...user, role: "root" as "admin" })
        .execute(),
    ).rejects.toThrow(/CHECK constraint/);
    await expect(
      db
        .insertInto("accounts")
        .values({
          adapter: "demo",
          number: "1111111",
          broker: "Demo",
          currency: "USD",
          display_name: "Demo",
          credential_id: 99,
          timezone: null,
          created_at: now,
          updated_at: now,
        })
        .execute(),
    ).rejects.toThrow(/FOREIGN KEY/);
  });
});
