# Trade journal, months and AI evaluation

Status: steps 1 to 3 built (months, statistics over MCP, notes and tags on a trade, the journal page and `list_trades`); tags in the statistics and the calendar are not.

## Goal

Three parts that build on each other:

1. The **statistics** also group by month.
2. The **journal** adds what the broker does not know: a note and tags per trade. Tags become one more dimension of the statistics.
3. An **AI client** reads statistics, trades and journal through the MCP endpoint and answers questions such as "Which bot got worse since October, and what do its losing trades have in common?"

## What exists

| Need | Already there |
| --- | --- |
| Closed trades of all accounts | `deals`, also for paused accounts |
| Figures, groups, filters, heatmap | `buildStatistics`, `filterDeals`, `GET /statistics` |
| Filters in the address, chips, click to narrow | `StatisticsView.vue`; now `useTradeFilters.ts` and `TradeFilterBar.vue`, shared with the journal |
| One place that shows everything about a trade | `TradeDetail.vue` |
| Read-only access for AI clients | MCP endpoint with API tokens |

Missing at the time: a list of all trades across accounts.

## Months

- New dimension `month`, key `2026-12`, newest last; group and filter like the others.
- A trade counts in the month it **closed**, so a month's net matches the account. Weekday and hour keep the opening, since they are about when to enter. The page says so.
- Calendar months, not "all Decembers": that needs years of trades to mean anything.

## Journal

**What an entry belongs to:** the position (`account` + `positionId`), not the single deal. Partial closes share one entry, and an entry written while the position is open stays with the closed trade.

**What it holds**
- a note, plain text, up to 5000 characters
- up to 20 tags, free text, suggested from those in use; "News" and "news" are the same tag

**Where to write it:** in the trade's detail panel, for open positions and closed trades. Admins write, viewers read. Every change is in the audit log, without the text.

**Journal page**
- All closed trades across accounts, newest first, with the same filters as the statistics, plus tag and "with a note". A line per closed deal, as the statistics count them.
- A **calendar** of the month: net result per day and currency, number of trades, a mark on days with notes. A click shows that day's trades. Days are those the trades closed on.
- From the statistics, "Show trades" opens the journal with the current filters.

**Tags in the statistics:** new dimension `tag`, plus a group for trades without one. A trade with two tags counts in both groups, so these groups do not add up to the total. The page says so.

**CSV:** two more columns, `tags` and `note`, protected against formulas like the labels.

## AI evaluation

Through MCP, not inside wickwatch: no API key to keep, no provider to choose, and nothing leaves the server unless the user connects a client.

| New tool | Returns |
| --- | --- |
| `get_statistics` | Total and the groups of **one** dimension, with all filters. One dimension per call keeps the answer small. |
| `list_trades` | Closed trades with result, R, opening (if known) and closing time, tags and note; same filters, at most 200 per call, with paging. |

- Both name the accounts that miss trades (`incomplete`), so the model does not draw conclusions from half the data.
- They stay read-only. The model can suggest tags; a person sets them.
- Notes reach the AI provider of the connected client. The API token page and `docs/MCP.md` say so.
- `docs/MCP.md` gets a few example questions, with the advice to look at the number of trades before trusting a difference.

## Where it goes

- Database: one migration, `journal_entries` (account, position, note, revision, who changed it when), `journal_tags` and the link between them, `journal_entry_tags`. Removed with the account, part of the backups.
- Core: `month` and `tag` in `statistics.ts`; a trade can have several keys in a dimension, so far it has exactly one.
- Server: `GET /trades`, `GET /journal/calendar`, `GET` and `PUT /accounts/:number/positions/:id/journal`, `GET /journal/tags`. A `PUT` on an entry changed meanwhile answers 409 instead of overwriting it.
- Web: `JournalView.vue`, a calendar component, the entry in `TradeDetail.vue`; the filter bar moves out of `StatisticsView.vue` to be shared.

## Steps, one pull request each

1. **Months and statistics over MCP** (`month`, `get_statistics`). Small, useful by itself.
2. **Notes and tags** in the trade's detail panel.
3. **Journal page** with the list of trades and the filters, `list_trades`, "Show trades" in the statistics.
4. **Tags in the statistics** and in the CSV file, and the **calendar**.

## Not now

- Screenshots and other attachments: storage, backups and upload checks for little gain, as the trade chart exists.
- Tags set by rules or by bots. `WW-SETUP` lines are the better source for that (phase 3).
- Renaming and merging tags. The table allows it; build it when the list gets messy.
- An AI chat or scheduled reports inside wickwatch.
