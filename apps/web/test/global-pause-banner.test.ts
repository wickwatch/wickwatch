import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GlobalPauseBanner from "../src/components/GlobalPauseBanner.vue";
import { i18n, setLocale } from "../src/i18n";

const fetchMock = vi.fn();

beforeEach(() => {
  setLocale("en", false);
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

const resumeWith = async (failed: string[], leftStopped: string[] = [], notStopped: string[] = []) => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ failed, leftStopped, notStopped }), { status: 200 }));
  const wrapper = mount(GlobalPauseBanner, {
    props: { pause: { since: "2026-12-05T08:00:00.000Z" }, canAct: true },
    global: { plugins: [i18n] },
  });
  await wrapper.find("button").trigger("click");
  await flushPromises();
  return wrapper.emitted("notice")?.[0]?.[0];
};

describe("GlobalPauseBanner", () => {
  it("reports a resume as done", async () => {
    expect(await resumeWith([])).toEqual({
      tone: "positive",
      text: "wickwatch resumed; the stopped bots are starting.",
    });
  });

  it("names the bots that could not be started instead of reporting plain success", async () => {
    expect(await resumeWith(["loose-a"])).toEqual({
      tone: "negative",
      text: "wickwatch resumed; the stopped bots are starting. Could not start, still stopped: loose-a.",
    });
  });

  it("names the bots of an emergency-stopped account it could not stop again", async () => {
    expect(await resumeWith([], [], ["loose-a"])).toEqual({
      tone: "negative",
      text: "wickwatch resumed; the stopped bots are starting. Their account was emergency-stopped meanwhile, but they could not be stopped again and still run: loose-a.",
    });
  });

  it("names the bots it left stopped as they were not running properly when paused", async () => {
    expect(await resumeWith([], ["loose-sick"])).toEqual({
      tone: "negative",
      text: "wickwatch resumed; the stopped bots are starting. Not started again, as they were not running properly when paused: loose-sick.",
    });
  });
});
