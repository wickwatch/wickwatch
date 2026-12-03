import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InstanceSpec } from "@wickwatch/core";
import { describeRuntimeAdapter } from "@wickwatch/core/testing";
import { describe, expect, it } from "vitest";
import { DockerRuntimeAdapter } from "../src";
import { tarFiles } from "../src/tar";
import { FakeDocker, fakeContainer } from "./fake-docker";

const IMAGE = "example/bot:1.2.3";
const spec = (overrides: Partial<InstanceSpec> = {}): InstanceSpec => ({
  name: "bot-new",
  image: IMAGE,
  command: ["run", "/mnt/wickwatch/bot.algo", "--symbol=GER40"],
  labels: { "wickwatch.instance": "bot-new", "wickwatch.symbol": "GER40" },
  files: [
    { path: "/mnt/wickwatch/bot.algo", content: new TextEncoder().encode("algo"), mode: 0o444 },
    { path: "/mnt/wickwatch/ctid.pwd", content: new TextEncoder().encode("secret"), mode: 0o400 },
  ],
  ...overrides,
});

function setup() {
  const docker = new FakeDocker().add(fakeContainer("compose-bot", { "wickwatch.instance": "compose-bot" }));
  return { docker, adapter: new DockerRuntimeAdapter({ client: docker, diskPath: "/", now: () => new Date(1000) }) };
}

describeRuntimeAdapter("docker (fake daemon, create)", { setup: () => setup().adapter, spec: spec() });

describe("creating instances", () => {
  it("pulls a missing image, creates a stopped, managed container and copies the files in", async () => {
    const { docker, adapter } = setup();
    const created = await adapter.create(spec());
    expect(created).toMatchObject({ ref: "bot-new", status: "stopped", image: IMAGE });
    expect(created.labels).toMatchObject({ "wickwatch.managed": "true", "wickwatch.symbol": "GER40" });
    expect(docker.pulls).toEqual([IMAGE]);
    const c = docker.containers.get("bot-new");
    expect(c?.created).toMatchObject({
      restartPolicy: "on-failure",
      stopTimeout: 30,
      command: spec().command,
      hostname: "bot-new",
    });
    expect(c?.created?.memoryBytes).toBeUndefined();
    expect(c?.archives.map((a) => a.path)).toEqual(["/"]);
    // The image is there now; no second pull.
    await adapter.create(spec({ name: "bot-two" }));
    expect(docker.pulls).toEqual([IMAGE]);
  });

  it("gives created and replaced containers the memory limit", async () => {
    const docker = new FakeDocker();
    const adapter = new DockerRuntimeAdapter({ client: docker, diskPath: "/", memoryLimitBytes: 1024 ** 3 });
    await adapter.create(spec());
    expect(docker.containers.get("bot-new")?.created?.memoryBytes).toBe(1024 ** 3);
    await adapter.update("bot-new", spec({ command: ["run", "v2"] }));
    expect(docker.containers.get("bot-new")?.created).toMatchObject({ command: ["run", "v2"], memoryBytes: 1024 ** 3 });
  });

  describe("runtime settings of existing containers", () => {
    const GIB = 1024 ** 3;
    type Host = NonNullable<ReturnType<FakeDocker["containers"]["get"]>>["details"]["HostConfig"];
    /** The differences of a container created with the defaults, seen by an adapter with `options`. */
    async function differences(
      options: Partial<ConstructorParameters<typeof DockerRuntimeAdapter>[0]>,
      host: Host = {},
      managed = "true",
    ) {
      const { docker, adapter } = setup();
      await adapter.create(spec());
      const details = docker.containers.get("bot-new")!.details;
      details.HostConfig = { ...details.HostConfig, ...host };
      details.Config.Labels = { ...details.Config.Labels, "wickwatch.managed": managed };
      const now = new DockerRuntimeAdapter({ client: docker, diskPath: "/", ...options });
      const find = async () => (await now.list()).find((i) => i.ref === "bot-new")?.settingDifferences;
      return { now, find, found: await find() };
    }

    it("reports a missing, changed or removed memory limit", async () => {
      const limited = { Memory: GIB, MemorySwap: GIB };
      expect((await differences({})).found).toBeUndefined();
      expect((await differences({ memoryLimitBytes: GIB }, limited)).found).toBeUndefined();
      expect((await differences({ memoryLimitBytes: GIB })).found).toEqual([{ setting: "memory_limit", wanted: GIB }]);
      expect((await differences({ memoryLimitBytes: 2 * GIB }, limited)).found).toEqual([
        { setting: "memory_limit", current: GIB, wanted: 2 * GIB },
      ]);
      expect((await differences({}, limited)).found).toEqual([{ setting: "memory_limit", current: GIB }]);
      expect((await differences({ memoryLimitBytes: GIB }, { Memory: GIB, MemorySwap: 2 * GIB })).found).toHaveLength(
        1,
      );
    });

    it("stays quiet about a limit the host cannot apply, which a new container would not get either", async () => {
      expect((await differences({ memoryLimitBytes: GIB }, { Memory: 0, MemorySwap: -1 })).found).toBeUndefined();
      expect((await differences({ memoryLimitBytes: GIB }, { Memory: GIB, MemorySwap: -1 })).found).toBeUndefined();
    });

    it("reports another restart policy; an empty name means no", async () => {
      expect((await differences({ restartPolicy: "unless-stopped" })).found).toEqual([{ setting: "restart_policy" }]);
      expect((await differences({ restartPolicy: "no" }, { RestartPolicy: { Name: "" } })).found).toBeUndefined();
    });

    it("leaves containers alone that wickwatch did not create", async () => {
      expect((await differences({ memoryLimitBytes: GIB }, {}, "false")).found).toBeUndefined();
    });

    it("has no differences left after an update", async () => {
      const { now, find, found } = await differences({ memoryLimitBytes: GIB, restartPolicy: "no" });
      expect(found).toHaveLength(2);
      expect((await now.update("bot-new", spec())).settingDifferences).toBeUndefined();
      expect(await find()).toBeUndefined();
    });
  });

  it("rejects unpinned images and bad names, and cleans up when copying fails", async () => {
    const { docker, adapter } = setup();
    await expect(adapter.create(spec({ image: "example/bot" }))).rejects.toMatchObject({ code: "invalid_input" });
    await expect(adapter.create(spec({ image: "example/bot:latest" }))).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(adapter.create(spec({ name: "bad name" }))).rejects.toMatchObject({ code: "invalid_input" });
    docker.failArchive = true;
    await expect(adapter.create(spec())).rejects.toMatchObject({ code: "unavailable" });
    expect(docker.containers.has("bot-new")).toBe(false);
  });

  it("replaces a running instance and starts the new one; keeps the old one if the new one fails", async () => {
    const { docker, adapter } = setup();
    await adapter.create(spec());
    await adapter.start("bot-new");
    const updated = await adapter.update("bot-new", spec({ command: ["run", "v2"] }));
    expect(updated.status).toBe("running");
    expect(docker.containers.get("bot-new")?.created?.command).toEqual(["run", "v2"]);
    // Built under a temporary name, but keeps the instance's hostname.
    expect(docker.containers.get("bot-new")?.created?.hostname).toBe("bot-new");
    expect([...docker.containers.keys()].sort()).toEqual(["bot-new", "compose-bot"]);

    docker.failArchive = true;
    await expect(adapter.update("bot-new", spec({ command: ["run", "v3"] }))).rejects.toBeDefined();
    expect(docker.containers.get("bot-new")?.created?.command).toEqual(["run", "v2"]);
    expect(docker.containers.get("bot-new")?.details.State.Status).toBe("running");
  });

  it("lets the caller keep the old container's log once it stopped, before it is removed", async () => {
    const { docker, adapter } = setup();
    await adapter.create(spec());
    await adapter.start("bot-new");
    const seen: string[] = [];
    await adapter.update("bot-new", spec({ command: ["run", "v2"] }), {
      beforeRemove: async () => {
        const old = docker.containers.get("bot-new");
        seen.push(`${String(old?.created?.command.at(-1))} ${String(old?.details.State.Status)}`);
      },
    });
    expect(seen).toEqual(["--symbol=GER40 exited"]);
    expect(docker.containers.get("bot-new")?.created?.command).toEqual(["run", "v2"]);
  });

  it("leaves a crashed instance stopped after replacing it", async () => {
    const { docker, adapter } = setup();
    await adapter.create(spec());
    const state = docker.containers.get("bot-new")?.details.State;
    // Exited with code 1, e.g. the runtime refused the parameters.
    Object.assign(state ?? {}, { Status: "exited", ExitCode: 1 });
    const updated = await adapter.update("bot-new", spec({ command: ["run", "v2"] }));
    expect(updated.status).toBe("stopped");
  });

  it("writes files into an instance without replacing or restarting it, never into one it did not create", async () => {
    const { docker, adapter } = setup();
    await adapter.create(spec());
    await adapter.start("bot-new");
    const before = docker.containers.get("bot-new");
    const pwd = { path: "/mnt/wickwatch/ctid.pwd", content: new TextEncoder().encode("new secret"), mode: 0o400 };
    await adapter.writeFiles("bot-new", [pwd]);
    const after = docker.containers.get("bot-new");
    expect(after).toBe(before);
    expect(after?.details.State.Status).toBe("running");
    expect(after?.details.RestartCount).toBe(0);
    const tar = after?.archives.at(-1)?.tar;
    expect(tar && Buffer.compare(tar, tarFiles([pwd]))).toBe(0);
    await expect(adapter.writeFiles("compose-bot", [pwd])).rejects.toMatchObject({ code: "invalid_input" });
    await expect(adapter.writeFiles("missing", [pwd])).rejects.toMatchObject({ code: "not_found" });
  });

  it("never replaces or removes containers it did not create", async () => {
    const { adapter } = setup();
    await expect(adapter.update("compose-bot", spec({ name: "compose-bot" }))).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(adapter.remove("compose-bot")).rejects.toMatchObject({ code: "invalid_input" });
    await adapter.create(spec());
    await expect(adapter.update("bot-new", spec({ name: "other" }))).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("tarFiles", () => {
  it("writes an archive that tar extracts with directories, content and modes", () => {
    const dir = mkdtempSync(join(tmpdir(), "ww-tar-"));
    const archive = join(dir, "files.tar");
    writeFileSync(archive, tarFiles(spec().files));
    const out = join(dir, "out");
    execFileSync("mkdir", [out]);
    execFileSync("tar", ["-xf", archive, "-C", out]);
    expect(readFileSync(join(out, "mnt/wickwatch/ctid.pwd"), "utf8")).toBe("secret");
    expect(statSync(join(out, "mnt/wickwatch/ctid.pwd")).mode & 0o777).toBe(0o400);
    expect(statSync(join(out, "mnt/wickwatch/bot.algo")).mode & 0o777).toBe(0o444);
    expect(() => tarFiles([{ path: "relative.txt", content: new Uint8Array(), mode: 0o644 }])).toThrow(/absolute/);
    expect(() => tarFiles([{ path: "/a/../b", content: new Uint8Array(), mode: 0o644 }])).toThrow(/absolute/);
  });
});
