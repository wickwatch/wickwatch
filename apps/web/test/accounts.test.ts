import type { Account, Credential, Markets } from "@wickwatch/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppModal from "../src/components/AppModal.vue";
import MarketsCard from "../src/components/MarketsCard.vue";
import { i18n, setLocale } from "../src/i18n";
import { router } from "../src/router";
import { session } from "../src/session";
import AccountsView from "../src/views/AccountsView.vue";

const accounts: Account[] = [
  {
    id: 1,
    adapter: "demo",
    number: "1111111",
    broker: "Demo",
    currency: "USD",
    displayName: "Prop A",
    credentialId: 1,
    credentialLabel: "Login A",
    timezone: null,
    hasChallenge: true,
  },
];
const credentials: Credential[] = [
  { id: 1, label: "Login A", login: "me@example.com", createdAt: "2026-09-01T00:00:00.000Z", accounts: 1 },
];

const markets: Markets = {
  assigned: [{ symbol: "US30", market: "Dow" }],
  symbols: ["GER40", "US30", "US30.cash"],
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  setLocale("en", false);
  fetchMock = vi.fn((input: URL) => {
    const body = input.pathname.endsWith("/accounts")
      ? accounts
      : input.pathname.endsWith("/credentials")
        ? credentials
        : input.pathname.endsWith("/markets")
          ? markets
          : [];
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const render = async () => {
  const wrapper = mount(AccountsView, { global: { plugins: [i18n, router] } });
  await flushPromises();
  return wrapper;
};

describe("AccountsView", () => {
  it("shows accounts and logins to admins, never a password", async () => {
    session.value = {
      setupRequired: false,
      masterKeyConfigured: true,
      user: { username: "a", role: "admin", totpEnabled: false, apiTokens: 0 },
    };
    const wrapper = await render();
    expect(wrapper.text()).toContain("Prop A");
    expect(wrapper.text()).toContain("me@example.com");
    // A login in use cannot be removed.
    const removeLogin = wrapper
      .findAll("section[aria-labelledby=logins-title] .table-wrap button")
      .find((b) => b.attributes("aria-label")?.startsWith("Remove") === true);
    expect(removeLogin?.attributes("disabled")).toBeDefined();
    // The reason shows as tooltip and is read out with the button.
    const reason = wrapper.find(`#${removeLogin?.attributes("aria-describedby") ?? ""}`).text();
    expect(reason).toMatch(/^Used by accounts/);
    expect(removeLogin?.element.parentElement?.dataset["tooltip"]).toBe(reason);
  });

  it("marks the empty fields of a new login instead of sending it, and clears them after saving", async () => {
    session.value = {
      setupRequired: false,
      masterKeyConfigured: true,
      user: { username: "a", role: "admin", totpEnabled: false, apiTokens: 0 },
    };
    const wrapper = await render();
    // "Add login" is a button that opens the form in a modal.
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Add login")
      ?.trigger("click");
    const form = wrapper.find(".page > dialog form");
    await form.trigger("submit");
    await flushPromises();
    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === "POST")).toBe(false);
    expect(form.findAll(".field__error").map((e) => e.text())).toEqual(["Required.", "Required.", "Required."]);

    const inputs = form.findAll("input");
    await inputs[0]?.setValue("Spotware demo");
    await inputs[1]?.setValue(" me@example.com ");
    await inputs[2]?.setValue("secret");
    expect((inputs[1]?.element as HTMLInputElement).value).toBe("me@example.com");
    await form.trigger("submit");
    await flushPromises();
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === "POST");
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      label: "Spotware demo",
      login: "me@example.com",
      secret: "secret",
    });
    // Saved: the modal closes and the page says so.
    expect(wrapper.find(".page > dialog form").exists()).toBe(false);
    expect(wrapper.find(".status").text()).toBe("Login added.");
  });

  it("edits an account and changes a password in the modal, like adding", async () => {
    session.value = {
      setupRequired: false,
      masterKeyConfigured: true,
      user: { username: "a", role: "admin", totpEnabled: false, apiTokens: 0 },
    };
    const wrapper = await render();
    const sent = (method: string) =>
      fetchMock.mock.calls
        .filter((c) => (c[1] as RequestInit | undefined)?.method === method)
        .map((c) => [(c[0] as URL).pathname, JSON.parse(String((c[1] as RequestInit).body)) as unknown]);

    await wrapper.find('button[aria-label="Edit: Prop A"]').trigger("click");
    expect(wrapper.find(".page > dialog h2").text()).toBe("Edit: Prop A");
    await wrapper.find(".page > dialog input").setValue("Prop A renamed");
    await wrapper.find(".page > dialog form").trigger("submit");
    await flushPromises();
    expect(sent("PATCH")[0]).toEqual([
      expect.stringMatching(/accounts\/1$/) as unknown,
      { displayName: "Prop A renamed", credentialId: 1 },
    ]);
    expect(wrapper.find(".page > dialog form").exists()).toBe(false);

    await wrapper.find('button[aria-label="Change password: Login A"]').trigger("click");
    await wrapper.find('.page > dialog input[type="password"]').setValue("new secret");
    await wrapper.find(".page > dialog form").trigger("submit");
    await flushPromises();
    expect(sent("PATCH")[1]).toEqual([expect.stringMatching(/credentials\/1$/) as unknown, { secret: "new secret" }]);
  });

  it("shows a spinner on the button whose broker call runs, and only there", async () => {
    session.value = {
      setupRequired: false,
      masterKeyConfigured: true,
      user: { username: "a", role: "admin", totpEnabled: false, apiTokens: 0 },
    };
    const wrapper = await render();
    // The broker answers only when the test says so.
    let answer: (response: Response) => void = () => undefined;
    const fallback = fetchMock.getMockImplementation() as (input: URL) => Promise<Response>;
    fetchMock.mockImplementation((input: URL) =>
      input.pathname.endsWith("/broker-accounts")
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : fallback(input),
    );
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Add account")
      ?.trigger("click");
    await wrapper.find(".page > dialog select").setValue("1");
    await wrapper.find(".page > dialog form").trigger("submit");
    await flushPromises();
    const fetchButton = () =>
      wrapper.findAll(".page > dialog button").find((b) => b.text() === "Get accounts from the broker");
    expect(fetchButton()?.attributes("aria-busy")).toBe("true");
    expect(fetchButton()?.attributes("disabled")).toBeDefined();
    // Elsewhere on the page nothing spins.
    expect(wrapper.findAll('[aria-busy="true"]')).toHaveLength(1);

    answer(new Response(JSON.stringify([{ number: "2222222", name: "Prop B" }]), { status: 200 }));
    await flushPromises();
    expect(wrapper.findAll('[aria-busy="true"]')).toHaveLength(0);
    expect(wrapper.find(".page > dialog").text()).toContain("2222222");
  });

  it("shows viewers the accounts only, without actions or logins", async () => {
    session.value = {
      setupRequired: false,
      masterKeyConfigured: true,
      user: { username: "v", role: "viewer", totpEnabled: false, apiTokens: 0 },
    };
    const wrapper = await render();
    expect(wrapper.text()).toContain("Prop A");
    expect(wrapper.findAll("button").filter((b) => !b.element.closest("dialog"))).toHaveLength(0);
    expect(wrapper.text()).not.toContain("Broker logins");
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/credentials"))).toBe(false);
  });

  it("sets the market of each symbol; viewers only see them", async () => {
    const as = (role: "admin" | "viewer") => ({
      setupRequired: false,
      masterKeyConfigured: true,
      user: { username: "a", role, totpEnabled: false, apiTokens: 0 },
    });
    session.value = as("viewer");
    const viewer = await render();
    expect(viewer.get("[aria-labelledby=markets-title]").text()).toMatch(/Dow.*US30/s);
    expect(viewer.find("[aria-labelledby=markets-title] .card__head button").exists()).toBe(false);
    viewer.unmount();

    session.value = as("admin");
    const wrapper = await render();
    const card = wrapper.get("[aria-labelledby=markets-title]");
    await card.get(".card__head button").trigger("click");
    await flushPromises();
    const inputs = card.findAll<HTMLInputElement>("input");
    expect(inputs.map((i) => [i.attributes("aria-label"), i.element.value])).toEqual([
      ["Market of GER40", ""],
      ["Market of US30", "Dow"],
      ["Market of US30.cash", ""],
    ]);
    const submit = card.get("button[type=submit]");
    expect(submit.attributes("disabled")).toBeDefined();
    await inputs[2]!.setValue("Dow");
    expect(submit.attributes("disabled")).toBeUndefined();
    await card.get("form").trigger("submit");
    await flushPromises();
    const [, init] = fetchMock.mock.calls.find(([, o]) => (o as RequestInit | undefined)?.method === "PUT")!;
    expect(JSON.parse((init as { body: string }).body)).toEqual([
      { symbol: "US30", market: "Dow" },
      { symbol: "US30.cash", market: "Dow" },
    ]);
    expect(card.text()).toContain("Markets saved.");
    expect(card.find("form").exists()).toBe(false);
    wrapper.unmount();
  });

  it("shows a failed save of the markets on the card once the form is closed, not in the next form", async () => {
    session.value = {
      setupRequired: false,
      masterKeyConfigured: true,
      user: { username: "a", role: "admin", totpEnabled: false, apiTokens: 0 },
    };
    const wrapper = await render();
    const card = wrapper.get("[aria-labelledby=markets-title]");
    const edit = card.get(".card__head button");
    const respond = fetchMock.getMockImplementation() as (input: URL) => Promise<Response>;
    let fail: () => void = () => undefined;
    fetchMock.mockImplementation((input: URL, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Promise<Response>((resolve) => {
            fail = () => {
              resolve(new Response(JSON.stringify({ error: "internal" }), { status: 500 }));
            };
          })
        : respond(input),
    );
    await edit.trigger("click");
    // Disabled, it would lose the focus before the dialog can remember it.
    expect([edit.attributes("disabled"), edit.attributes("aria-disabled")]).toEqual([undefined, "true"]);
    await flushPromises();
    await card.findAll("input")[0]!.setValue("DAX");
    await card.get("form").trigger("submit");
    wrapper.getComponent(MarketsCard).getComponent(AppModal).vm.$emit("close");
    await flushPromises();
    fail();
    await flushPromises();
    expect(card.findAll("[role=alert]")).toHaveLength(1);
    await edit.trigger("click");
    await flushPromises();
    expect(card.find("form").exists()).toBe(true);
    expect(card.find("[role=alert]").exists()).toBe(false);
    wrapper.unmount();
  });
});
