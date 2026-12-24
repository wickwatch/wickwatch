import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdapterError } from "@wickwatch/core";
import { dbAccountDirectory } from "../src/accounts";
import { LogTracker } from "../src/services/log-tracker";
import { OverviewLoader, type OverviewLoaderOptions } from "../src/services/overview";
import { loginAs, startApp, type TestApp } from "./helpers";

let t: TestApp;
let log: { error: ReturnType<typeof vi.fn> };
let loader: OverviewLoader;
let accounts: number;

const makeLoader = (extra: Partial<OverviewLoaderOptions> = {}) =>
  new OverviewLoader({
    adapters: t.adapters,
    directory: dbAccountDirectory(t.db, t.cipher, "demo"),
    db: t.db,
    labelPrefix: "wickwatch",
    logTracker: new LogTracker(t.adapters.runtime),
    log: log as never,
    ...extra,
  });

beforeEach(async () => {
  t = await startApp();
  log = { error: vi.fn() };
  accounts = (await dbAccountDirectory(t.db, t.cipher, "demo").list()).length;
  loader = makeLoader();
});
afterEach(async () => {
  await t.app.close();
});

describe("OverviewLoader", () => {
  it("asks the broker once for callers that load at the same time", async () => {
    const stats = vi.spyOn(t.adapters.broker, "stats");
    const list = vi.spyOn(t.adapters.runtime, "list");
    const [a, b] = await Promise.all([loader.overview(), loader.overview()]);
    expect(accounts).toBeGreaterThan(1);
    expect(stats).toHaveBeenCalledTimes(accounts);
    expect(list).toHaveBeenCalledTimes(1);
    expect(b.accounts).toEqual(a.accounts);

    // Kept for a short while once done, e.g. for another browser tab; a change drops it.
    await loader.overview();
    expect(stats).toHaveBeenCalledTimes(accounts);
    loader.invalidate();
    await loader.overview();
    expect(stats).toHaveBeenCalledTimes(2 * accounts);
  });

  it("raises an alert for a silent bot on the overview and its account's page, only while the market is open", async () => {
    const now = new Date();
    const alive = { at: new Date(now.getTime() - 3 * 60 * 60_000).toISOString(), every: 900 };
    const silentWith = async (alwaysOpen: boolean) => {
      const silent = makeLoader({
        logTracker: {
          read: () => Promise.resolve({ states: new Map([["alpha-ger40-a", { alive }]]), lastLines: new Map() }),
        } as never,
        marketHours: {
          attach: (instances: object[]) => instances.map((i) => ({ ...i, marketHours: { alwaysOpen, sessions: [] } })),
        } as never,
      });
      const { alerts, instances } = await silent.overview(now);
      const account = instances.find((i) => i.ref === "alpha-ger40-a")?.account ?? "";
      const page = await silent.accountDetail(account, now);
      const only = (list: typeof alerts = []) => list.filter((a) => a.code === "instance_silent");
      return [only(alerts), only(page?.alerts)];
    };
    const alert = { level: "error", code: "instance_silent", subject: "alpha-ger40-a", params: { since: alive.at } };
    expect(await silentWith(true)).toEqual([[alert], [alert]]);
    expect(await silentWith(false)).toEqual([[], []]);

    // Not for an instance whose silence is of no interest.
    const account = await t.db.selectFrom("accounts").select("id").limit(1).executeTakeFirstOrThrow();
    await t.db
      .insertInto("instances")
      .values({ name: "alpha-ger40-a", account_id: account.id, created_at: now.toISOString(), on_silence: "off" })
      .onConflict((c) => c.column("name").doUpdateSet({ on_silence: "off" }))
      .execute();
    expect(await silentWith(true)).toEqual([[], []]);
  });

  it("remembers the owner of a position first seen open and keeps it, whatever the rules say later", async () => {
    const before = await loader.accountDetail("1111111");
    const owned = before?.positions.filter((p) => p.instance) ?? [];
    expect(owned.length).toBeGreaterThan(0);
    const rows = await t.db.selectFrom("attribution_remembered").select(["position_id", "instance"]).execute();
    for (const p of owned) expect(rows).toContainEqual({ position_id: p.id, instance: p.instance });

    // The rules would give it to someone else now (another bot started, one stopped): the remembered owner stays.
    const [first] = owned;
    await t.db
      .updateTable("attribution_remembered")
      .set({ instance: "elsewhere" })
      .where("position_id", "=", first?.id ?? "")
      .execute();
    loader.invalidate();
    const after = await loader.accountDetail("1111111");
    const again = after?.positions.find((p) => p.id === first?.id);
    expect(again?.instance).toBe("elsewhere");
    expect(again?.manual).toBeUndefined();
  });

  it("asks again once the shared load is older than its time to live", async () => {
    const stats = vi.spyOn(t.adapters.broker, "stats");
    const now = new Date();
    await loader.overview(now);
    await loader.overview(new Date(now.getTime() + 15_000));
    expect(stats).toHaveBeenCalledTimes(accounts);
    await loader.overview(new Date(now.getTime() + 15_001));
    expect(stats).toHaveBeenCalledTimes(2 * accounts);
  });

  it("drops the shared load after an action on bots or positions, and the broker answers after one on positions", async () => {
    const stats = vi.spyOn(t.adapters.broker, "stats");
    // Not counted: the global pause's check of what runs after an action.
    vi.spyOn(t.app.pause, "refresh").mockResolvedValue();
    const list = vi.spyOn(t.adapters.runtime, "list");
    const cookie = await loginAs(t, "admin");
    const post = (url: string, payload?: object) =>
      t.app.inject({ method: "POST", url, headers: { cookie }, ...(payload ? { payload } : {}) });
    const overview = () => t.app.inject({ url: "/api/v1/overview", headers: { cookie } });
    await overview();
    await overview();
    expect(stats).toHaveBeenCalledTimes(accounts);
    expect(list).toHaveBeenCalledTimes(1);

    // A bot stopped: its instances are read again, the broker's answers still serve.
    expect((await post("/api/v1/instances/alpha-ger40-a/stop")).statusCode).toBe(204);
    await overview();
    expect(list).toHaveBeenCalledTimes(2);
    expect(stats).toHaveBeenCalledTimes(accounts);

    // A position closed: the broker is asked again.
    const detail = await t.app.inject({ url: "/api/v1/accounts/1111111/detail", headers: { cookie } });
    const [position] = detail.json<{ positions: { id: string }[] }>().positions;
    expect(position).toBeDefined();
    const close = await post(`/api/v1/accounts/1111111/positions/${position!.id}/close`, { confirm: position!.id });
    expect(close.statusCode).toBe(204);
    await overview();
    expect(stats).toHaveBeenCalledTimes(2 * accounts);
  });

  it("shares an account's broker answer between its own loads and those of all, but not with an earlier time", async () => {
    const stats = vi.spyOn(t.adapters.broker, "stats");
    const now = new Date();
    await Promise.all([
      loader.accountDetail("1111111", now),
      loader.accountDetail("2222222", now),
      loader.overview(now),
      loader.overview(new Date(now.getTime() - 60_000)),
    ]);
    expect(stats).toHaveBeenCalledTimes(2 * accounts);
  });

  it("serves one account from a running load of all accounts, as its own load would", async () => {
    const stats = vi.spyOn(t.adapters.broker, "stats");
    const list = vi.spyOn(t.adapters.runtime, "list");
    const now = new Date();
    // The demo broker's prices move with the clock: hold it still, or the two loads may differ by a tick.
    vi.useFakeTimers({ toFake: ["Date"], now });
    try {
      const [, joined] = await Promise.all([loader.overview(now), loader.accountDetail("1111111", now)]);
      expect(stats).toHaveBeenCalledTimes(accounts);
      expect(list).toHaveBeenCalledTimes(1);

      loader.invalidate();
      const own = await loader.accountDetail("1111111", now);
      expect(stats).toHaveBeenCalledTimes(accounts + 1);
      expect(joined).toEqual(own);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("while the broker does not answer", () => {
    /** Makes the broker's next `stats` call wait until the returned function is called. */
    function hangStats() {
      let release = () => {};
      const hanging = new Promise<void>((resolve) => (release = resolve));
      const real = t.adapters.broker.stats.bind(t.adapters.broker);
      const stats = vi.spyOn(t.adapters.broker, "stats").mockImplementationOnce(async (...args) => {
        await hanging;
        return real(...args);
      });
      return { stats, release };
    }
    /** Loads while the broker's next `stats` call hangs and expects the load to wait for it. */
    async function expectWaits(fast: OverviewLoader, at: Date) {
      const { release } = hangStats();
      let loaded = false;
      const detail = fast.accountDetail("1111111", at).then((d) => {
        loaded = true;
        return d;
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(loaded).toBe(false);
      release();
      expect((await detail)?.account.asOf).toBeUndefined();
    }

    it("shows the last answer with its time, asks once, and shows the new answer once there", async () => {
      const fast = makeLoader({ answerWaitMs: 20 });
      const now = new Date();
      expect((await fast.accountDetail("1111111", now))?.account.asOf).toBeUndefined();
      const { stats, release } = hangStats();

      const later = new Date(now.getTime() + 60_000);
      const [first, second] = [
        await fast.accountDetail("1111111", later),
        // Shared until the query is done: no second query behind the hanging one.
        await fast.accountDetail("1111111", new Date(later.getTime() + 1000)),
      ];
      for (const detail of [first, second]) {
        expect(detail?.account.asOf).toBe(now.toISOString());
        expect(detail?.account.state).not.toBe("error");
        expect(detail?.account.balance).toBeDefined();
      }
      expect(stats).toHaveBeenCalledTimes(1);

      release();
      await vi.waitFor(async () => {
        expect((await fast.accountDetail("1111111", new Date(later.getTime() + 2000)))?.account.asOf).toBeUndefined();
      });
      // The answer, asked shortly before, is used without asking again.
      expect(stats).toHaveBeenCalledTimes(1);
    });

    it("waits for the current open positions of an instance, and has none when the broker fails", async () => {
      const fast = makeLoader({ answerWaitMs: 20 });
      const now = new Date();
      const { instances } = await fast.overview(now);
      const instance = instances.find((i) => i.account === "1111111" && (i.openPositions ?? 0) > 0);
      const { stats, release } = hangStats();
      const later = new Date(now.getTime() + 60_000);
      let known: number | undefined | "waiting" = "waiting";
      const asked = fast.openPositions(instance?.ref ?? "", later).then((open) => (known = open));
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(known).toBe("waiting");
      release();
      expect(await asked).toBe(instance?.openPositions);

      // Asked for anew each time, also when an answer is only a second old or a query from before still runs.
      const calls = stats.mock.calls.length;
      const soon = new Date(later.getTime() + 1000);
      expect(await fast.openPositions(instance?.ref ?? "", soon)).toBe(instance?.openPositions);
      expect(stats).toHaveBeenCalledTimes(calls + 1);
      let fail = () => {};
      const failing = new Promise<void>((resolve) => (fail = resolve));
      stats.mockImplementationOnce(async () => {
        await failing;
        throw new AdapterError("timeout", "no answer");
      });
      const page = fast.accountDetail("1111111", new Date(later.getTime() + 60_000));
      await vi.waitFor(() => {
        expect(stats).toHaveBeenCalledTimes(calls + 2);
      });
      const newer = fast.openPositions(instance?.ref ?? "", new Date(later.getTime() + 61_000));
      await new Promise((resolve) => setTimeout(resolve, 30));
      fail();
      expect(await newer).toBe(instance?.openPositions);
      await page;
      expect(stats).toHaveBeenCalledTimes(calls + 3);

      stats.mockRejectedValue(new AdapterError("timeout", "no answer"));
      expect(await fast.openPositions(instance?.ref ?? "", new Date(later.getTime() + 120_000))).toBeUndefined();
      expect(await fast.openPositions("nope", later)).toBeUndefined();
    });

    it("does not wait again after a timeout, shows it with its time, and the new answer once there", async () => {
      // Longer than the test's own timeout: a load that waited would fail the test.
      const fast = makeLoader({ answerWaitMs: 60_000 });
      const now = new Date();
      vi.spyOn(t.adapters.broker, "stats").mockRejectedValueOnce(new AdapterError("timeout", "no answer"));
      expect((await fast.accountDetail("1111111", now))?.account.error).toBe("timeout");
      const { stats, release } = hangStats();

      const later = new Date(now.getTime() + 60_000);
      const detail = await fast.accountDetail("1111111", later);
      expect(detail?.account.error).toBe("timeout");
      expect(detail?.account.asOf).toBe(now.toISOString());
      expect(stats).toHaveBeenCalledTimes(2);

      release();
      await vi.waitFor(async () => {
        expect((await fast.accountDetail("1111111", new Date(later.getTime() + 2000)))?.account.state).not.toBe(
          "error",
        );
      });
    });

    it("waits for the broker without an answer to show: at the start, after a change, or when it is too old", async () => {
      const fast = makeLoader({ answerWaitMs: 20 });
      const now = new Date();
      await expectWaits(fast, now);
      // After a change through wickwatch: the last answer may be from before it.
      fast.invalidate();
      await expectWaits(fast, new Date(now.getTime() + 1000));
      // More than five minutes after the last answer was asked.
      await expectWaits(fast, new Date(now.getTime() + 1000 + 5 * 60_000 + 1));
    });
  });

  it("derives the time-dependent parts with each caller's own time", async () => {
    const now = new Date();
    const later = new Date(now.getTime() + 1000);
    const [first, second] = await Promise.all([loader.overview(now), loader.overview(later)]);
    expect(first.time).toBe(now.toISOString());
    expect(second.time).toBe(later.toISOString());
  });

  it("logs a failed broker query once, however many callers share it", async () => {
    vi.spyOn(t.adapters.broker, "stats").mockRejectedValue(new Error("boom"));
    const [a, b] = await Promise.all([loader.overview(), loader.overview()]);
    expect(log.error).toHaveBeenCalledTimes(accounts);
    for (const overview of [a, b]) {
      expect(overview.accounts.every((account) => account.state === "error")).toBe(true);
    }
  });
});
