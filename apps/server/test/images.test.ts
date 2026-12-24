import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AdapterError } from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listTags, registryOf } from "../src/services/registry";
import { loginAs, startApp, type TestApp } from "./helpers";

const DEMO = "wickwatch-demo-runtime";

/** A registry that wants an anonymous token and pages its tags two at a time. */
function fakeRegistry(tags: Record<string, string[]>, calls: string[] = []): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push(url.href);
    if (url.pathname === "/token") {
      return Response.json({ token: `t-${url.searchParams.get("scope") ?? ""}` });
    }
    const name = /^\/v2\/(.+)\/tags\/list$/.exec(url.pathname)?.[1] ?? "";
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Bearer t-repository:${name}:pull`) {
      return new Response("", {
        status: 401,
        headers: {
          "www-authenticate": `Bearer realm="https://${url.host}/token",service="${url.host}",scope="repository:${name}:pull"`,
        },
      });
    }
    const all = tags[`${url.host}/${name}`];
    if (!all) return new Response("", { status: 404 });
    const from = Number(url.searchParams.get("last") ?? 0);
    const page = all.slice(from, from + 2);
    const more = from + 2 < all.length;
    return Response.json(
      { name, tags: page },
      more ? { headers: { link: `</v2/${name}/tags/list?n=2&last=${String(from + 2)}>; rel="next"` } } : {},
    );
  };
}

describe("registry", () => {
  it("knows where an image repository lives", () => {
    expect(registryOf("ghcr.io/example/platform")).toEqual({ host: "ghcr.io", name: "example/platform" });
    expect(registryOf("localhost:5000/platform")).toEqual({ host: "localhost:5000", name: "platform" });
    expect(registryOf("example/platform")).toEqual({ host: "registry-1.docker.io", name: "example/platform" });
    expect(registryOf("platform")).toEqual({ host: "registry-1.docker.io", name: "library/platform" });
  });

  it("lists all tags with an anonymous token, page by page", async () => {
    const calls: string[] = [];
    const fetchFn = fakeRegistry({ "ghcr.io/example/platform": ["1.0", "1.1", "2.0-alpha", "2.0", "2.1"] }, calls);
    expect(await listTags("ghcr.io/example/platform", fetchFn)).toEqual(["1.0", "1.1", "2.0-alpha", "2.0", "2.1"]);
    // One token for all pages.
    expect(calls.filter((c) => c.includes("/token"))).toHaveLength(1);
  });

  it("fails on an unknown repository", async () => {
    await expect(listTags("ghcr.io/example/missing", fakeRegistry({}))).rejects.toThrow(/404/);
  });
});

describe("platform image", () => {
  let t: TestApp;
  let admin: string;

  beforeEach(async () => {
    t = await startApp({ ALGOS_DIR: mkdtempSync(join(tmpdir(), "ww-algos-")) });
    admin = await loginAs(t, "admin");
    algoId = undefined;
  });
  afterEach(async () => {
    await t.app.close();
  });

  const inject = (
    method: "GET" | "PUT" | "POST" | "DELETE",
    url: string,
    payload?: Record<string, unknown>,
    cookie = admin,
  ) =>
    t.app.inject({ method, url: `/api/v1${url}`, headers: { cookie }, ...(payload === undefined ? {} : { payload }) });
  const platform = async () => (await inject("GET", "/platform")).json<{ platform?: { image: string } }>().platform;

  let algoId: number | undefined;
  async function createInstance(name: string, symbol: string): Promise<void> {
    algoId ??= (
      await t.app.inject({
        method: "POST",
        url: "/api/v1/algos?fileName=alpha.algo",
        headers: { cookie: admin, "content-type": "application/octet-stream" },
        payload: Buffer.from("alpha-v1"),
      })
    ).json<{ id: number }>().id;
    const account = await t.db
      .selectFrom("accounts")
      .select("id")
      .where("number", "=", "1111111")
      .executeTakeFirstOrThrow();
    const created = await inject("POST", "/managed-instances", {
      name,
      accountId: account.id,
      config: {
        algoId,
        symbol,
        period: "m5",
        parameters: { RiskPercent: 0.5, EntryMode: "Pullback" },
        attribution: { mode: "auto" },
      },
    });
    expect(created.statusCode).toBe(201);
    expect((await inject("POST", `/managed-instances/${name}/deploy`, { confirm: name })).statusCode).toBe(200);
  }
  const deployedImage = async (name: string) =>
    (await inject("GET", `/managed-instances/${name}`)).json<{ deployment?: { image?: string } }>().deployment?.image;

  it("keeps a failed stop pending on a deploy without start, and drops it on one with start", async () => {
    await createInstance("x1", "GER40");
    await inject("POST", "/instances/x1/start");
    const since = new Date(Date.now() - 120_000).toISOString();
    await t.db
      .updateTable("instances")
      .set({ should_run: 0, stopped_by_user: 1, stop_pending: since })
      .where("name", "=", "x1")
      .execute();
    const row = () =>
      t.db
        .selectFrom("instances")
        .select(["should_run", "stop_pending"])
        .where("name", "=", "x1")
        .executeTakeFirstOrThrow();
    const detail = async () =>
      (await inject("GET", "/instances/x1")).json<{ instance: { status: string; stopFailedSince?: string } }>()
        .instance;

    expect((await inject("POST", "/managed-instances/x1/deploy", { confirm: "x1" })).statusCode).toBe(200);
    expect(await row()).toEqual({ should_run: 0, stop_pending: since });
    // The instance page says so, too.
    expect(await detail()).toMatchObject({ status: "running", stopFailedSince: since });

    const started = await inject("POST", "/managed-instances/x1/deploy", { confirm: "x1", start: true });
    expect(started.statusCode).toBe(200);
    expect(await row()).toEqual({ should_run: 1, stop_pending: null });
    expect((await detail()).stopFailedSince).toBeUndefined();
  });

  it("stops a replacement again whose bot was stopped while the deploy ran", async () => {
    await createInstance("x1", "GER40");
    await inject("POST", "/instances/x1/start");
    const { runtime } = t.adapters;
    const update = runtime.update.bind(runtime);
    vi.spyOn(runtime, "update").mockImplementationOnce(async (ref, spec) => {
      // Stopped, seen down and settled, before the runtime starts the replacement.
      await t.db.updateTable("instances").set({ should_run: 0, stopped_by_user: 1 }).where("name", "=", ref).execute();
      return update(ref, spec);
    });
    expect((await inject("POST", "/managed-instances/x1/deploy", { confirm: "x1" })).statusCode).toBe(200);
    const row = await t.db
      .selectFrom("instances")
      .select(["should_run", "stop_pending"])
      .where("name", "=", "x1")
      .executeTakeFirstOrThrow();
    expect(row.should_run).toBe(0);
    expect(row.stop_pending).not.toBeNull();
  });

  it("ends the pause on a deploy with start although the bot still ran", async () => {
    await createInstance("x1", "GER40");
    await inject("POST", "/instances/x1/start");
    const at = new Date().toISOString();
    await t.db
      .updateTable("instances")
      .set({ should_run: 0, stopped_by_user: 1, stop_pending: at, paused_until: "2099-01-01T00:00:00.000Z" })
      .where("name", "=", "x1")
      .execute();
    const deployed = await inject("POST", "/managed-instances/x1/deploy", { confirm: "x1", start: true });
    expect(deployed.statusCode).toBe(200);
    const row = await t.db
      .selectFrom("instances")
      .select(["should_run", "stopped_by_user", "stop_pending", "paused_until"])
      .where("name", "=", "x1")
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ should_run: 1, stopped_by_user: 0, stop_pending: null, paused_until: null });
  });

  it("shows the image in use, and versions only after a check", async () => {
    expect((await inject("GET", "/platform")).json()).toEqual({
      platform: { image: `${DEMO}:1.0.0`, repository: DEMO, versions: [] },
      wickwatch: { current: expect.any(String) as string },
      // The demo has no registry to ask.
      updateCheck: false,
    });
  });

  it("lets only admins pick another version, of the same repository only, and keeps it", async () => {
    const viewer = await loginAs(t, "viewer");
    expect((await inject("PUT", "/platform/image", { image: `${DEMO}:1.1.0` }, viewer)).statusCode).toBe(403);
    for (const image of [`other/${DEMO}:1.1.0`, `${DEMO}:latest`, DEMO]) {
      expect((await inject("PUT", "/platform/image", { image })).json()).toEqual({ error: "invalid_image" });
    }
    expect(await platform()).toMatchObject({ image: `${DEMO}:1.0.0` });

    const set = await inject("PUT", "/platform/image", { image: `${DEMO}:1.1.0` });
    expect(set.statusCode).toBe(200);
    expect(await platform()).toMatchObject({ image: `${DEMO}:1.1.0` });
    expect(t.adapters.broker.image?.()).toBe(`${DEMO}:1.1.0`);
    const log = await t.db
      .selectFrom("audit_log")
      .select(["target", "details"])
      .where("action", "=", "platform.image")
      .execute();
    expect(log).toEqual([{ target: `${DEMO}:1.1.0`, details: JSON.stringify({ ok: true, from: `${DEMO}:1.0.0` }) }]);

    // After a restart: the stored choice wins over the adapter's setting.
    t.adapters.broker.useImage?.(`${DEMO}:1.0.0`);
    await t.app.images.load();
    expect(t.adapters.broker.image?.()).toBe(`${DEMO}:1.1.0`);
  });

  it("keeps an instance on its image when its configuration is applied, and updates it on request", async () => {
    await createInstance("x1", "GER40");
    expect(await deployedImage("x1")).toBe(`${DEMO}:1.0.0`);
    await inject("PUT", "/platform/image", { image: `${DEMO}:1.1.0` });

    expect((await inject("POST", "/managed-instances/x1/deploy", { confirm: "x1" })).statusCode).toBe(200);
    expect(await deployedImage("x1")).toBe(`${DEMO}:1.0.0`);

    const bad = await inject("POST", "/managed-instances/x1/deploy", { confirm: "x1", image: "other/image:1.1.0" });
    expect(bad.json()).toEqual({ error: "invalid_image" });
    const update = await inject("POST", "/managed-instances/x1/deploy", { confirm: "x1", image: `${DEMO}:1.1.0` });
    expect(update.statusCode).toBe(200);
    expect(await deployedImage("x1")).toBe(`${DEMO}:1.1.0`);
    const row = await t.db.selectFrom("instances").select("image").where("name", "=", "x1").executeTakeFirstOrThrow();
    expect(row.image).toBe(`${DEMO}:1.1.0`);
  });

  it("updates all instances on another image, leaving those with an open position alone", async () => {
    await createInstance("x1", "GER40");
    await createInstance("x2", "US30");
    expect((await inject("POST", "/managed-instances/update-images", { confirm: "x" })).json()).toEqual({
      error: "confirmation_required",
    });
    const viewer = await loginAs(t, "viewer");
    expect((await inject("POST", "/managed-instances/update-images", { confirm: "all" }, viewer)).statusCode).toBe(403);

    // x1 holds a position.
    const real = t.app.overview.overview.bind(t.app.overview);
    vi.spyOn(t.app.overview, "overview").mockImplementation(async (...args) => {
      const loaded = await real(...args);
      return {
        ...loaded,
        instances: loaded.instances.map((i) => (i.name === "x1" ? { ...i, openPositions: 1 } : i)),
      };
    });

    await inject("PUT", "/platform/image", { image: `${DEMO}:1.1.0` });
    // The runtime fetches the image first; until then nothing is deployed.
    let fetched = () => {};
    const download = new Promise<void>((resolve) => (fetched = resolve));
    const prepare = vi.fn(() => download);
    t.adapters.runtime.prepareImage = prepare;

    const started = await inject("POST", "/managed-instances/update-images", { confirm: "all" });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ image: `${DEMO}:1.1.0`, running: true, pending: ["x1", "x2"] });
    expect((await inject("POST", "/managed-instances/update-images", { confirm: "all" })).json()).toEqual({
      error: "update_running",
    });
    const progress = async () =>
      (await inject("GET", "/managed-instances/update-images")).json<{
        rollout?: { running: boolean; updated: string[]; skipped: { name: string; reason: string }[] };
      }>().rollout;
    expect(await progress()).toMatchObject({ running: true, updated: [] });
    expect(await deployedImage("x2")).toBe(`${DEMO}:1.0.0`);

    fetched();
    await vi.waitFor(async () => {
      expect((await progress())?.running).toBe(false);
    });
    expect(prepare).toHaveBeenCalledWith(`${DEMO}:1.1.0`);
    expect(await progress()).toMatchObject({ updated: ["x2"], skipped: [{ name: "x1", reason: "open_position" }] });
    expect(await deployedImage("x1")).toBe(`${DEMO}:1.0.0`);
    expect(await deployedImage("x2")).toBe(`${DEMO}:1.1.0`);
    const log = await t.db
      .selectFrom("audit_log")
      .select("details")
      .where("action", "=", "instance.update_images")
      .execute();
    expect(log.map((l) => JSON.parse(l.details ?? "{}") as unknown)).toEqual([
      { updated: ["x2"], skipped: ["x1: open_position"] },
    ]);

    // Nothing left to do but the one held back.
    expect((await inject("POST", "/managed-instances/update-images", { confirm: "all" })).json()).toMatchObject({
      pending: ["x1"],
    });
    await vi.waitFor(async () => {
      expect((await progress())?.running).toBe(false);
    });
  });

  it("updates stopped instances whose positions are unknown, but not running ones or those with a position", async () => {
    await createInstance("x1", "GER40");
    await createInstance("x2", "US30");
    await createInstance("x3", "NAS100");
    // Deployed without `start`, x1 and x3 stay stopped; x2 runs.
    await inject("POST", "/managed-instances/x2/deploy", { confirm: "x2", start: true });
    // The broker is not asked about the account (e.g. a schedule's pause holds it): positions unknown, except x3's.
    const real = t.app.overview.overview.bind(t.app.overview);
    vi.spyOn(t.app.overview, "overview").mockImplementation(async (...args) => {
      const loaded = await real(...args);
      return {
        ...loaded,
        accounts: loaded.accounts.map((a) => ({ ...a, error: "paused" as const })),
        instances: loaded.instances.map(({ openPositions: _, ...i }) =>
          i.name === "x3" ? { ...i, openPositions: 1 } : i,
        ),
      };
    });

    await inject("PUT", "/platform/image", { image: `${DEMO}:1.1.0` });
    expect((await inject("POST", "/managed-instances/update-images", { confirm: "all" })).statusCode).toBe(202);
    const progress = async () =>
      (await inject("GET", "/managed-instances/update-images")).json<{
        rollout?: { running: boolean; updated: string[]; skipped: { name: string; reason: string }[] };
      }>().rollout;
    await vi.waitFor(async () => {
      expect((await progress())?.running).toBe(false);
    });
    expect(await progress()).toMatchObject({
      updated: ["x1"],
      skipped: [
        { name: "x2", reason: "positions_unknown" },
        { name: "x3", reason: "open_position" },
      ],
    });
    expect(await deployedImage("x1")).toBe(`${DEMO}:1.1.0`);
    expect(await deployedImage("x2")).toBe(`${DEMO}:1.0.0`);
    // Updated, it stays stopped.
    expect((await t.adapters.runtime.list()).find((i) => i.ref === "x1")?.status).toBe("stopped");
  });

  it("applies runtime settings to all that differ only in them, except open positions and changed ones", async () => {
    // x1 holds a position, x3 has a newer version, x4 gets one during the rollout, x5 has nothing to apply.
    const symbols = { x1: "GER40", x2: "US30", x3: "GER40", x4: "US30", x5: "GER40" };
    for (const [name, symbol] of Object.entries(symbols)) await createInstance(name, symbol);
    const save = async (name: "x3" | "x4") => {
      const res = await inject("POST", `/managed-instances/${name}/configs`, {
        algoId,
        symbol: symbols[name],
        period: "m5",
        parameters: { RiskPercent: 1, EntryMode: "Pullback" },
        attribution: { mode: "auto" },
      });
      expect(res.statusCode).toBe(201);
    };
    await save("x3");
    await inject("POST", "/instances/x2/start", { confirm: "x2" });
    // x6 is down without the user having stopped it; x7 differs but is not among the confirmed ones.
    await createInstance("x6", "US30");
    await createInstance("x7", "GER40");
    await createInstance("x8", "GER40");
    // x9 has lost its container; x10 is deleted during the rollout.
    await createInstance("x9", "GER40");
    await createInstance("x10", "GER40");
    const removed = new Set(["x9"]);
    await t.db.updateTable("instances").set({ should_run: 1, stopped_by_user: 0 }).where("name", "=", "x6").execute();
    // What the runtime would report: a difference until the instance is updated.
    const outdated = new Set(["x1", "x2", "x3", "x4", "x6", "x7", "x8", "x9", "x10"]);
    const { runtime } = t.adapters;
    const list = runtime.list.bind(runtime);
    vi.spyOn(runtime, "list").mockImplementation(async () =>
      (await list())
        .filter((i) => !removed.has(i.ref))
        .map((i) => (outdated.has(i.ref) ? { ...i, settingDifferences: [{ setting: "restart_policy" as const }] } : i)),
    );
    const update = runtime.update.bind(runtime);
    const updates = vi.spyOn(runtime, "update").mockImplementation(async (ref, spec, opts) => {
      outdated.delete(ref);
      return update(ref, spec, opts);
    });
    const real = t.app.overview.overview.bind(t.app.overview);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(t.app.overview, "overview").mockImplementation(async (...args) => {
      await held;
      const loaded = await real(...args);
      return {
        ...loaded,
        // x8 holds one too, but is applied meanwhile: nothing is left to apply.
        instances: loaded.instances.map((i) => ({ ...i, openPositions: ["x1", "x8"].includes(i.name) ? 1 : 0 })),
      };
    });

    const url = "/managed-instances/apply-settings";
    const viewer = await loginAs(t, "viewer");
    const instances = ["x1", "x2", "x3", "x4", "x5", "x6", "x8", "x9", "x10", "gone"];
    expect((await inject("POST", url, { confirm: "all", instances }, viewer)).statusCode).toBe(403);
    expect((await inject("POST", url, { confirm: "x", instances })).json()).toEqual({ error: "confirmation_required" });
    expect((await inject("POST", url, { confirm: "all" })).statusCode).toBe(400);
    for (const bad of [["No instance name"], Array.from({ length: 1001 }, (_, i) => `x${String(i)}`)]) {
      expect((await inject("POST", url, { confirm: "all", instances: bad })).statusCode).toBe(400);
    }
    const started = await inject("POST", url, { confirm: "all", instances });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ running: true, pending: ["x1", "x2", "x4", "x6", "x8", "x10"] });
    for (const other of [url, "/managed-instances/update-images"]) {
      expect((await inject("POST", other, { confirm: "all", instances })).json()).toEqual({ error: "update_running" });
    }
    await save("x4");
    // Applied on its own page meanwhile.
    outdated.delete("x8");
    expect((await inject("DELETE", "/managed-instances/x10", { confirm: "x10" })).statusCode).toBe(204);
    release();
    const progress = async () => (await inject("GET", url)).json<{ rollout?: { running: boolean } }>().rollout;
    await vi.waitFor(async () => {
      expect((await progress())?.running).toBe(false);
    });
    expect(await progress()).toMatchObject({
      updated: ["x2", "x6"],
      skipped: [
        // x3 was saved, x5 has nothing to apply, "gone" is no instance.
        { name: "x3", reason: "failed", error: "instance_changed" },
        { name: "x5", reason: "up_to_date" },
        // x9 has no container: nothing was changed on it.
        { name: "x9", reason: "failed", error: "not_deployed" },
        { name: "gone", reason: "failed", error: "not_found" },
        { name: "x1", reason: "open_position" },
        { name: "x4", reason: "failed", error: "instance_changed" },
        { name: "x8", reason: "up_to_date" },
        { name: "x10", reason: "failed", error: "not_found" },
      ],
    });
    expect(updates.mock.calls.map((c) => c[0])).toEqual(["x2", "x6"]);
    const x6 = await t.db
      .selectFrom("instances")
      .select(["should_run", "stopped_by_user"])
      .where("name", "=", "x6")
      .executeTakeFirstOrThrow();
    expect(x6).toEqual({ should_run: 1, stopped_by_user: 0 });
    expect((await list()).find((i) => i.ref === "x2")?.status).toBe("running");
    const log = await t.db
      .selectFrom("audit_log")
      .select("details")
      .where("action", "=", "instance.apply_settings")
      .execute();
    expect(log.map((l) => JSON.parse(l.details ?? "{}") as unknown)).toEqual([
      {
        updated: ["x2", "x6"],
        skipped: [
          "x3: failed",
          "x5: up_to_date",
          "x9: failed",
          "gone: failed",
          "x1: open_position",
          "x4: failed",
          "x8: up_to_date",
          "x10: failed",
        ],
      },
    ]);
  });

  it("reports a runtime that becomes unreachable while settings are applied as such", async () => {
    await createInstance("x1", "GER40");
    const { runtime } = t.adapters;
    const list = runtime.list.bind(runtime);
    let down = false;
    vi.spyOn(runtime, "list").mockImplementation(async () => {
      if (down) throw new AdapterError("unavailable", "down");
      return (await list()).map((i) => ({ ...i, settingDifferences: [{ setting: "restart_policy" as const }] }));
    });
    const real = t.app.overview.overview.bind(t.app.overview);
    vi.spyOn(t.app.overview, "overview").mockImplementation(async (...args) => {
      const loaded = await real(...args);
      down = true;
      return { ...loaded, instances: loaded.instances.map((i) => ({ ...i, openPositions: 0 })) };
    });
    const url = "/managed-instances/apply-settings";
    expect((await inject("POST", url, { confirm: "all", instances: ["x1"] })).statusCode).toBe(202);
    await vi.waitFor(async () => {
      const { rollout } = (await inject("GET", url)).json<{ rollout: { running: boolean; skipped: unknown } }>();
      expect(rollout).toMatchObject({
        running: false,
        skipped: [{ name: "x1", reason: "failed", error: "unavailable" }],
      });
    });
  });

  it("does not report an unreachable runtime as nothing to apply", async () => {
    vi.spyOn(t.adapters.runtime, "list").mockRejectedValue(new AdapterError("unavailable", "down"));
    // As many as there are: the card sends all of them.
    const body = { confirm: "all", instances: Array.from({ length: 201 }, (_, i) => `x${String(i)}`) };
    const res = await inject("POST", "/managed-instances/apply-settings", body);
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    // The slot is free again.
    vi.restoreAllMocks();
    expect((await inject("POST", "/managed-instances/apply-settings", body)).statusCode).toBe(202);
  });

  it("fetches a chosen image ahead and shows the download", async () => {
    let fetched = () => {};
    const download = new Promise<void>((resolve) => (fetched = resolve));
    t.adapters.runtime.prepareImage = vi.fn(() => download);
    await inject("PUT", "/platform/image", { image: `${DEMO}:1.1.0` });
    expect(await platform()).toMatchObject({ image: `${DEMO}:1.1.0`, download: "running" });
    fetched();
    await vi.waitFor(async () => {
      expect(await platform()).not.toHaveProperty("download");
    });

    t.adapters.runtime.prepareImage = vi.fn(() => Promise.reject(new Error("pull denied")));
    await inject("PUT", "/platform/image", { image: `${DEMO}:1.2.0` });
    await vi.waitFor(async () => {
      expect(await platform()).toMatchObject({ download: "failed" });
    });
  });

  it("tells about newer stable versions after a check, as info alerts", async () => {
    const registry = fakeRegistry({
      [`registry-1.docker.io/library/${DEMO}`]: ["1.0.0", "1.2.0", "2.0.0-alpha"],
      "ghcr.io/wickwatch/wickwatch": ["0.0.1", "99.0.0"],
    });
    const { Images } = await import("../src/services/images");
    const images = new Images({
      db: t.db,
      broker: t.adapters.broker,
      log: t.app.log,
      version: "0.8.7",
      check: true,
      fetch: registry,
    });
    expect(images.updates()).toEqual({});
    expect(await images.check()).toBe(true);
    expect(images.platform()).toMatchObject({ versions: ["1.2.0", "1.0.0"], latest: "1.2.0" });
    expect(images.updates()).toEqual({
      platform: { current: "1.0.0", latest: "1.2.0" },
      wickwatch: { current: "0.8.7", latest: "99.0.0" },
    });
    // A registry that does not answer: no versions, no alert.
    const failing = new Images({
      db: t.db,
      broker: t.adapters.broker,
      log: t.app.log,
      version: "0.8.7",
      check: true,
      fetch: async () => new Response("", { status: 503 }),
    });
    expect(await failing.check()).toBe(false);
    expect(failing.updates()).toEqual({});
  });
});
