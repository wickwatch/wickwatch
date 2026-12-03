import type { ManagedInstance, SettingsRollout } from "@wickwatch/core";
import { flushPromises, mount, RouterLinkStub } from "@vue/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RuntimeSettings from "../src/components/RuntimeSettings.vue";
import { i18n, setLocale } from "../src/i18n";
import { session } from "../src/session";

const instance = (name: string, configVersion: number, differs = true) =>
  ({
    name,
    config: { version: 2 },
    deployment: {
      status: "running",
      managed: true,
      configVersion,
      ...(differs ? { settingDifferences: [{ setting: "memory_limit", wanted: 1024 ** 3 }] } : {}),
    },
  }) as ManagedInstance;
let instances: ManagedInstance[];
let rollout: SettingsRollout | undefined;
let posted: unknown[];
let failing: boolean;

beforeEach(() => {
  setLocale("en", false);
  signIn("admin");
  instances = [instance("a", 2), instance("b", 1), instance("c", 2, false)];
  rollout = undefined;
  posted = [];
  failing = false;
  localStorage.clear();
  vi.stubGlobal("fetch", (input: URL, init?: RequestInit) => {
    if (!input.pathname.endsWith("/apply-settings")) return Promise.resolve(Response.json(instances));
    if (init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      rollout = { running: true, startedAt: "2026-11-29T12:00:00.000Z", pending: ["a"], updated: [], skipped: [] };
      return Promise.resolve(Response.json(rollout, { status: 202 }));
    }
    if (failing) return Promise.resolve(Response.json({ error: "unavailable" }, { status: 503 }));
    return Promise.resolve(Response.json(rollout ? { rollout } : {}));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function signIn(role: "admin" | "viewer", username = "a") {
  session.value = {
    setupRequired: false,
    masterKeyConfigured: true,
    user: { username, role, totpEnabled: false, apiTokens: 0 },
  };
}
const render = async () => {
  const wrapper = mount(RuntimeSettings, { global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub } } });
  await flushPromises();
  return wrapper;
};

it("applies to the instances that differ only in settings, after confirmation, and says what it did", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const wrapper = await render();
  expect(wrapper.findAll("li").map((l) => l.text())).toEqual([
    "a · The container runs without the memory limit of 1,024 MB.",
  ]);
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "Apply to all")
    ?.trigger("click");
  const dialog = wrapper.findComponent({ name: "ConfirmDialog" });
  expect(dialog.props("message")).toContain("Deploys a again");
  expect(dialog.props("message")).toContain("Each running bot restarts");
  expect(posted).toEqual([]);
  dialog.vm.$emit("confirm");
  await flushPromises();
  expect(posted).toEqual([{ confirm: "all", instances: ["a"] }]);
  expect(wrapper.text()).toContain("Applying to one instance");

  rollout = { ...rollout!, running: false, pending: [], skipped: [{ name: "a", reason: "open_position" }] };
  await vi.advanceTimersByTimeAsync(2000);
  await flushPromises();
  expect(wrapper.text()).toContain("No instance changed. a left alone: open position.");
});

it("offers viewers no button, and stays away while nothing differs", async () => {
  signIn("viewer");
  const viewer = await render();
  expect(viewer.text()).toContain("without the memory limit");
  expect(viewer.findAll("button")).toHaveLength(0);
  instances = [instance("c", 2, false)];
  expect((await render()).find("section").exists()).toBe(false);
});

it("says when it cannot ask how far it is, and when the result is lost", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  rollout = { running: true, startedAt: "2026-11-29T12:00:00.000Z", pending: ["a"], updated: [], skipped: [] };
  const wrapper = await render();
  const next = async () => {
    await vi.advanceTimersByTimeAsync(2000);
    await flushPromises();
  };
  failing = true;
  await next();
  expect(wrapper.find("[role=alert]").exists()).toBe(true);
  expect(wrapper.text()).toContain("Applying to one instance");
  // Asked again, with success: the message goes.
  failing = false;
  await next();
  expect(wrapper.find("[role=alert]").exists()).toBe(false);
  // The server restarted: it no longer knows the rollout.
  rollout = undefined;
  await next();
  expect(wrapper.find("[role=alert]").text()).toContain("the result is unknown");
});

it("shows a result once to those who left before the end", async () => {
  // Finished before this browser ever saw it run: nothing to report.
  const done = { running: false, startedAt: "2026-11-29T12:00:00.000Z", pending: [], updated: ["a"], skipped: [] };
  rollout = done;
  const before = await render();
  expect(before.text()).not.toContain("Runtime settings applied");
  before.unmount();

  rollout = { ...done, running: true, pending: ["a"], updated: [] };
  (await render()).unmount();
  // Answered only after the page was left: that does not count as shown.
  rollout = done;
  const leaving = mount(RuntimeSettings, { global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub } } });
  leaving.unmount();
  await flushPromises();

  expect((await render()).text()).toContain("Runtime settings applied: a.");
  expect((await render()).text()).not.toContain("Runtime settings applied");
});

it("reports on a later visit only the rollout it saw, and no restart since", async () => {
  const running = { running: true, startedAt: "2026-11-29T12:00:00.000Z", pending: ["a"], updated: [], skipped: [] };
  rollout = running;
  (await render()).unmount();
  // Another one ran meanwhile.
  rollout = { ...running, running: false, startedAt: "2026-11-30T12:00:00.000Z", pending: [], updated: ["b"] };
  const other = await render();
  expect(other.text()).not.toContain("Runtime settings applied");
  other.unmount();

  rollout = running;
  (await render()).unmount();
  rollout = undefined;
  expect((await render()).find("[role=alert]").exists()).toBe(false);
});

it("never shows another admin's rollout as its own", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const wrapper = await render();
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "Apply to all")
    ?.trigger("click");
  wrapper.findComponent({ name: "ConfirmDialog" }).vm.$emit("confirm");
  await flushPromises();
  const next = async () => {
    await vi.advanceTimersByTimeAsync(2000);
    await flushPromises();
  };
  // This one ended, and another admin started the next before the card asked again.
  const other = { running: true, startedAt: "2026-11-29T12:00:05.000Z", pending: ["b"], updated: [], skipped: [] };
  rollout = other;
  await next();
  expect(wrapper.find("[role=alert]").text()).toContain("Somebody applied the settings again");
  rollout = { ...other, running: false, pending: [], updated: ["b"] };
  await next();
  expect(wrapper.text()).not.toContain("Runtime settings applied");
  expect(localStorage.length).toBe(0);
});

it("keeps a result owed to one user from the next one on the same browser", async () => {
  const running = { running: true, startedAt: "2026-11-29T12:00:00.000Z", pending: ["a"], updated: [], skipped: [] };
  rollout = running;
  (await render()).unmount();
  rollout = { ...running, running: false, pending: [], updated: ["a"] };
  signIn("admin", "b");
  expect((await render()).text()).not.toContain("Runtime settings applied");
  signIn("admin", "a");
  expect((await render()).text()).toContain("Runtime settings applied: a.");
});

it("watches the running rollout on a later visit, also with an older one still stored", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  rollout = { running: true, startedAt: "2026-11-29T12:00:00.000Z", pending: ["a"], updated: [], skipped: [] };
  (await render()).unmount();
  // That one is gone (e.g. a restart); somebody else's runs now.
  const other = { running: true, startedAt: "2026-11-30T12:00:00.000Z", pending: ["b"], updated: [], skipped: [] };
  rollout = other;
  const wrapper = await render();
  const next = async () => {
    await vi.advanceTimersByTimeAsync(2000);
    await flushPromises();
  };
  await next();
  expect(wrapper.find("[role=alert]").exists()).toBe(false);
  rollout = { ...other, running: false, pending: [], updated: ["b"] };
  await next();
  expect(wrapper.text()).toContain("Runtime settings applied: b.");
});
