# Exposure across accounts

Status: built.

## Goal

Several bots on the same market can lose together, on one account or on several. Each looks harmless on its own page. The exposure answers two questions about the open positions, now:

1. **Per account:** what is lost if every stop is hit, and does the account's daily or max loss limit survive it?
2. **Per market:** how much rides on the same market, in which direction and on how many accounts?

It is no history and no forecast. Past results per symbol are in the statistics.

## What exists

| Need | Already there |
| --- | --- |
| Open positions with price, stop and P&L | Loaded by `OverviewLoader` for the overview; no extra broker calls |
| Value of a price move without contract sizes | `risk.ts`: P&L per price unit of the position itself |
| Limits of an account | `evaluateChallenge` |
| Alerts, webhook, MCP | Notifier, `get_overview` |

## Figures

**Open risk** of a position: what its result changes by from the current price to its **current** stop, in the account currency. Not the initial stop, which R is based on: a stop that was moved up risks less.

- From the current price, not the entry, as loss limits compare the equity. Profit that is given back counts.
- **Without a stop** the risk is unknown, not 0. Such positions are counted and named next to the sum. A bot that keeps its stop to itself is one of them.
- At or very close to the entry price a position's P&L is too small to value a move by. So all positions in a symbol on the account are valued, per lot, by the one with the largest P&L, as it is the most exact; while none has a P&L of at least 0.10, they count as unknown.
- It assumes that stops fill at their price. Gaps and slippage cost more; the page says so.

**Sums**
- Long and short are shown apart and never offset: both stops can be hit on the same day.
- Money is only added up within a currency. To compare accounts, each risk is also given in % of its account's equity; percentages of different accounts are not added up.
- Paused accounts and those the broker did not answer for are named as missing.

**Against the limits:** for an account with a challenge profile, what is left until the daily and the max loss limit, next to its open risk. If the risk is higher, the account can fail although every stop works.

## Markets

The same index has different names at different brokers, e.g. `US30` and `US30.cash`, or `US100` and `USTEC`. wickwatch does not guess: a wrong match would hide a risk or invent one, and names are broker-specific, which the core must not know.

Admins define **markets**: a name and the symbols in it, picked from those the accounts have traded or the instances are set up for. They are set per symbol, on the Accounts page, so also without open positions. A symbol belongs to at most one market; one without a market stands for itself. A market can also hold what moves together, e.g. "US indices" with `US30`, `US500` and `US100`.

Correlations are not calculated: that needs price histories of all symbols, and they change just when it matters.

## Where it shows

A section **Open risk** on the overview, while there are open positions or an account whose positions are not known:

- by account: open risk in money and %, what is left of the limits, positions without a stop
- by market: long and short, each with the number of positions and accounts, and the risk per currency; opens to the single positions

A row links to its account or instance. As everywhere, a warning has a text and not only a colour.

## Alerts

One alert, `account_open_risk`: the open risk of an account is higher than what is left of its daily or max loss limit. It is on for accounts with a challenge profile that have not breached a rule yet (a breach has an alert of its own), needs no threshold, and is sent once until it is over. wickwatch closes nothing because of it; that stays with the loss guard.

A limit per market (e.g. "at most 2 % on US indices") would be a second step, once real figures show which values make sense.

## Not included

- Blocking or closing trades: bots place their orders themselves.
- Pending orders: they are counted, but not in the risk, as many are cancelled. To be decided later with real figures.
- Exchange rates for one sum over all currencies.

## Where it goes

- Core, pure: `openRisk()` in `risk.ts` values an account's positions at their stops and compares the sum with its limits; `exposure.ts` builds the section from it, `overview.ts` the alert. The amount left until a limit comes out of `challenge.ts`.
- Database: one migration, `market_symbols`: the market of each symbol that has one.
- Server: `GET /exposure` from the data of `OverviewLoader`; `GET` and `PUT /markets`, audit-logged.
- Web: the section on the overview, a card and dialog for the markets on the Accounts page.
- MCP: `get_exposure`.

## Steps, one pull request each

1. Core, `GET /exposure`, the section by account and by symbol, `get_exposure`.
2. Markets.
3. The alert.
