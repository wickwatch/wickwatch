import { AdapterError, type BrokerAdapter, type Deal } from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dbAccountDirectory, findAccount, type AccountEntry } from "../src/accounts";
import { createDealHistory, type DealHistory } from "../src/services/deal-history";
import { DealStore, withDealStore } from "../src/services/deal-store";
import { AccountPoller } from "../src/services/poller";
import { startApp, type TestApp } from "./helpers";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const NOW = Date.parse("2026-09-29T12:00:00.000Z");
const CUTOFF = Date.parse("2026-09-29T00:00:00.000Z") - 90 * DAY_MS;
const C = { login: "l", secret: "s" };

const dealAt = (time: number, values: Partial<Deal> = {}): Deal => ({
  id: `d${time}`,
  positionId: `p${time}`,
  symbol: "GER40",
  side: "buy",
  volume: 1,
  price: 1,
  pnl: 1,
  label: "alpha",
  time: new Date(time).toISOString(),
  ...values,
});
const old = (daysBeforeCutoff: number) => dealAt(CUTOFF - daysBeforeCutoff * DAY_MS, { id: `d${daysBeforeCutoff}` });
const ids = (deals: Deal[] | undefined) => deals?.map((d) => d.id);

let t: TestApp;
let entry: AccountEntry;
let store: DealStore;
let history: DealHistory;
let now: number;
/** What the broker knows; answers ranges like the adapters (both ends included). */
let known: Deal[];
let broker: BrokerAdapter;
let calls: ReturnType<typeof vi.fn<BrokerAdapter["deals"]>>;
let log: { warn: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  t = await startApp();
  const accounts = dbAccountDirectory(t.db, t.cipher, "demo");
  entry = (await findAccount(accounts, "1111111"))!;
  now = NOW;
  known = [];
  log = { warn: vi.fn() };
  calls = vi.fn<BrokerAdapter["deals"]>((_c, _a, from, to) =>
    Promise.resolve(known.filter((d) => d.time >= from && d.time <= to)),
  );
  broker = { deals: calls } as unknown as BrokerAdapter;
  store = new DealStore({ db: t.db, accounts, log: log as never, now: () => new Date(now) });
  history = createDealHistory(broker, store, log as never);
});
afterEach(async () => {
  await t.app.close();
});

const all = () => store.before(entry.id, new Date(now + DAY_MS));

describe("deal history", () => {
  it("walks back over a long break, each deal once, oldest first", async () => {
    // Two years without a deal end the history, less does not; the deal on the cutoff belongs to the recent part.
    known = [old(0), old(10), old(800), old(95), old(1800)];
    expect(ids(await history.load(entry, history.cutoff()))).toEqual(["d800", "d95", "d10"]);
    // Ten pieces of 90 days with the last deal in the tenth, then nine empty ones.
    expect(calls).toHaveBeenCalledTimes(19);
    expect(history.cutoff().getTime()).toBe(CUTOFF);
  });

  it("starts loading on peek and keeps the older deals, also over a restart", async () => {
    known = [old(10)];
    expect(await history.peek(entry)).toBeUndefined();
    await history.load(entry, history.cutoff());
    expect(ids(await history.peek(entry))).toEqual(["d10"]);
    calls.mockClear();
    now += 2 * DAY_MS;
    // Also after a restart: the deals are in the database.
    const restarted = createDealHistory(broker, store, log as never);
    expect(ids(await restarted.load(entry, restarted.cutoff()))).toEqual(["d10"]);
    expect(calls).not.toHaveBeenCalled();
  });

  it("goes on after a failure where it stopped, and waits before asking again", async () => {
    known = [old(10), old(95)];
    const answer = calls.getMockImplementation()!;
    let asked = 0;
    calls.mockImplementation((...args) => {
      asked += 1;
      return asked === 3 ? Promise.reject(new Error("down")) : answer(...args);
    });
    await expect(history.load(entry, history.cutoff())).rejects.toThrow("down");
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(await history.peek(entry)).toBeUndefined();
    await history.catchUp(entry);
    expect(asked).toBe(3);

    // An open page asks every 30 seconds.
    await expect(history.load(entry, history.cutoff())).rejects.toThrow("not asked again yet");
    expect(asked).toBe(3);

    now += 6 * MINUTE_MS;
    await history.catchUp(entry);
    expect(asked).toBe(3);
    await history.load(entry, history.cutoff());
    expect(ids(await history.peek(entry))).toEqual(["d95", "d10"]);
    // The piece that failed first; those stored before it are not asked again.
    expect(calls.mock.calls[3]?.[3]).toBe(calls.mock.calls[2]?.[3]);
  });

  it("does not report a paused account and loads it as soon as the pause ends", async () => {
    calls.mockRejectedValueOnce(new AdapterError("paused", "paused"));
    await history.catchUp(entry);
    expect(log.warn).not.toHaveBeenCalled();
    known = [old(10)];
    await history.catchUp(entry);
    expect(ids(await history.peek(entry))).toEqual(["d10"]);
  });

  it("catches up on a downtime, and only then", async () => {
    await history.catchUp(entry);
    calls.mockClear();
    now += 60 * MINUTE_MS;
    await history.catchUp(entry);
    expect(calls).not.toHaveBeenCalled();

    const missed = dealAt(now + 2 * DAY_MS);
    known = [missed];
    now += 5 * DAY_MS;
    await history.catchUp(entry);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(ids(await all())).toEqual([missed.id]);
  });

  it("finds the deals before a break also when the recent ones are stored already", async () => {
    // The poller's first run covers the last 30 days; the account rested for months before.
    await store.record(entry.id, new Date(NOW - 30 * DAY_MS), new Date(NOW), [], new Date(NOW));
    known = [dealAt(NOW - 230 * DAY_MS), dealAt(NOW - 700 * DAY_MS)];
    await history.catchUp(entry);
    expect(await all()).toHaveLength(2);
  });

  it("reads the whole history again after a month, and keeps the stored one while that fails", async () => {
    known = [];
    await history.catchUp(entry);
    // Missed by the first walk.
    known = [old(10)];
    now += 31 * DAY_MS;
    calls.mockRejectedValue(new Error("down"));
    await history.catchUp(entry);
    expect(await history.peek(entry)).toEqual([]);

    now += 61 * MINUTE_MS;
    calls.mockImplementation((_c, _a, from, to) =>
      Promise.resolve(known.filter((d) => d.time >= from && d.time <= to)),
    );
    await history.catchUp(entry);
    expect(ids(await history.peek(entry))).toEqual(["d10"]);
    calls.mockClear();
    await history.catchUp(entry);
    expect(calls).not.toHaveBeenCalled();
  });

  it("goes on with a repeated walk where it failed", async () => {
    await history.catchUp(entry);
    now += 31 * DAY_MS;
    calls.mockClear();
    const answer = calls.getMockImplementation()!;
    calls.mockImplementationOnce(answer).mockImplementationOnce(answer).mockRejectedValueOnce(new Error("timeout"));
    await history.catchUp(entry);
    const failedAt = calls.mock.lastCall?.[3];
    now += 61 * MINUTE_MS;
    await history.catchUp(entry);
    expect(calls.mock.calls[3]?.[3]).toBe(failedAt);
  });

  it("keeps to the cutoff it was asked for when the load runs over midnight", async () => {
    const before = history.cutoff();
    known = [old(10), dealAt(before.getTime() + 60 * MINUTE_MS)];
    const answer = calls.getMockImplementation()!;
    calls.mockImplementationOnce((...args) => {
      now += DAY_MS;
      return answer(...args);
    });
    expect(ids(await history.load(entry, before))).toEqual(["d10"]);
  });

  it("logs when the stored deals cannot be read", async () => {
    vi.spyOn(store, "coverage").mockRejectedValue(new Error("disk"));
    await expect(history.load(entry, history.cutoff())).rejects.toThrow("disk");
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it("is loaded by the poller", async () => {
    const catchUp = vi.fn(() => Promise.resolve());
    const poller = new AccountPoller({
      db: t.db,
      adapters: t.adapters,
      accounts: dbAccountDirectory(t.db, t.cipher, "demo"),
      log: log as never,
      history: { catchUp },
    });
    await poller.pollDeals();
    expect(catchUp).toHaveBeenCalledTimes(3);
  });
});

describe("deal store", () => {
  const record = (from: number, to: number, ...deals: Deal[]) =>
    store.record(entry.id, new Date(from), new Date(to), deals, new Date(now));

  it("keeps every field, and what a later answer leaves out", async () => {
    const full = dealAt(NOW - DAY_MS, {
      commission: -1.5,
      swap: -0.25,
      entryPrice: 0.1 + 0.2,
      initialStopLoss: 99.5,
      openedAt: "2026-09-27T08:00:00.000Z",
    });
    const { initialStopLoss: _stop, openedAt: _opened, ...partial } = full;
    await record(NOW - 2 * DAY_MS, NOW, partial);
    await record(NOW - 2 * DAY_MS, NOW, full);
    expect(await all()).toEqual([full]);
    await record(NOW - 2 * DAY_MS, NOW, { ...partial, swap: -0.5 });
    expect(await all()).toEqual([{ ...full, swap: -0.5 }]);
  });

  it("keeps several fills of one order, and no deal twice", async () => {
    const at = NOW - DAY_MS;
    const fills = [
      dealAt(at, { id: "o1", volume: 1 }),
      dealAt(at, { id: "o1", volume: 2 }),
      dealAt(at + 1000, { id: "o1", volume: 3 }),
    ];
    await record(NOW - 2 * DAY_MS, NOW, ...fills);
    await record(NOW - 2 * DAY_MS, NOW, ...fills);
    expect((await all()).map((d) => d.volume)).toEqual([1, 2, 3]);
  });

  it("keeps every fill when an answer misses some or lists them in another order", async () => {
    const at = NOW - DAY_MS;
    const [a, b, c] = [1, 2, 3].map((volume) => dealAt(at, { id: "o1", volume })) as [Deal, Deal, Deal];
    const volumes = async () => (await all()).map((d) => d.volume).sort();
    await record(NOW - 2 * DAY_MS, NOW, a, b);
    await record(NOW - 2 * DAY_MS, NOW, b);
    expect(await volumes()).toEqual([1, 2]);
    // As many as are stored, but one of them new.
    await record(NOW - 2 * DAY_MS, NOW, b, c);
    expect(await volumes()).toEqual([1, 2, 3]);
    await record(NOW - 2 * DAY_MS, NOW, c, b, a);
    expect(await volumes()).toEqual([1, 2, 3]);
    // One is corrected, not added a second time, also when the answer misses another.
    await record(NOW - 2 * DAY_MS, NOW, a, { ...b, price: 111 });
    expect(await volumes()).toEqual([1, 2, 3]);
    await record(NOW - 2 * DAY_MS, NOW, a, b, c);
    // Two that look the same are still two.
    await record(NOW - 2 * DAY_MS, NOW, a, a, b, c);
    expect(await volumes()).toEqual([1, 1, 2, 3]);
  });

  it("keeps the earlier opening and its stop, whichever answer came first", async () => {
    const right = dealAt(NOW - DAY_MS, { openedAt: "2026-09-01T08:00:00.000Z", initialStopLoss: 90 });
    const { initialStopLoss: _stop, ...rest } = right;
    const wrong = { ...rest, openedAt: right.time };
    for (const answers of [
      [right, wrong],
      [wrong, right],
    ]) {
      await t.db.deleteFrom("deals").execute();
      for (const deal of answers) await record(NOW - 2 * DAY_MS, NOW, deal);
      expect(await all()).toEqual([right]);
    }
  });

  it("keeps deals an answer misses", async () => {
    await record(NOW - 2 * DAY_MS, NOW, dealAt(NOW - DAY_MS));
    await record(NOW - 2 * DAY_MS, NOW);
    expect(await all()).toHaveLength(1);
  });

  it("covers only time without a gap, and not the last minutes", async () => {
    await record(NOW - DAY_MS, NOW);
    const settled = new Date(NOW - 5 * MINUTE_MS);
    expect(await store.coverage(entry.id)).toEqual({ from: new Date(NOW - DAY_MS), to: settled });

    now = NOW + 3 * DAY_MS;
    await record(NOW + 2 * DAY_MS, now, dealAt(NOW + 2 * DAY_MS));
    expect((await store.coverage(entry.id))?.to).toEqual(settled);
    // The deal after the gap is kept all the same.
    expect(await all()).toHaveLength(1);

    await record(NOW - DAY_MS, now);
    expect((await store.coverage(entry.id))?.to).toEqual(new Date(now - 5 * MINUTE_MS));
  });

  it("stores what the broker answers to others, and never fails them", async () => {
    known = [dealAt(NOW - DAY_MS)];
    const storing = withDealStore(broker, store);
    const from = new Date(NOW - 2 * DAY_MS).toISOString();
    const to = new Date(NOW).toISOString();
    expect(await storing.deals(C, "1111111", from, to)).toEqual(known);
    expect(ids(await all())).toEqual(ids(known));
    // An account that is not stored yet.
    expect(await storing.deals(C, "999", from, to)).toEqual(known);

    vi.spyOn(store, "record").mockRejectedValueOnce(new Error("disk full"));
    expect(await storing.deals(C, "1111111", from, to)).toEqual(known);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it("is fed by the app's broker and emptied with the account", async () => {
    const { broker: used } = t.app.adapters;
    const to = new Date();
    const answer = await used.deals(
      await entry.credentials(),
      "1111111",
      new Date(to.getTime() - 30 * DAY_MS).toISOString(),
      to.toISOString(),
    );
    expect(answer.length).toBeGreaterThan(0);
    expect(await store.before(entry.id, new Date(to.getTime() + 1))).toEqual(answer);
    await t.db.deleteFrom("accounts").where("id", "=", entry.id).execute();
    expect(await t.db.selectFrom("deals").selectAll().execute()).toEqual([]);
    expect(await t.db.selectFrom("deal_coverage").selectAll().execute()).toEqual([]);
  });
});
