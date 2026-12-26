# MCP endpoint

wickwatch has a read-only [Model Context Protocol](https://modelcontextprotocol.io) endpoint at `<your wickwatch>/mcp`. AI clients that speak MCP can read the overview, accounts with their challenge status, instances with positions and deals, trade statistics, trades with your notes, logs, alerts and the host status, and, with an admin token, the audit log and the parameter values of instance configurations. They cannot start, stop, change or trade anything.

## Set it up

1. In wickwatch, open the user menu → **API tokens** (admins) and create a token. **Viewer** is enough: the endpoint only reads. Confirm with your password (and the 2FA code, when it is on). Copy the token; it is shown only once.
2. Add wickwatch to your client with the address shown on that page and the header `Authorization: Bearer <token>`.

With Claude Code:

```sh
claude mcp add --transport http wickwatch https://wickwatch.example.com/mcp \
  --header "Authorization: Bearer ww_…"
```

Clients configured with JSON usually take:

```json
{
  "mcpServers": {
    "wickwatch": {
      "type": "http",
      "url": "https://wickwatch.example.com/mcp",
      "headers": { "Authorization": "Bearer ww_…" }
    }
  }
}
```

The endpoint is on by default. `MCP=off` switches it off ([CONFIGURATION.md](CONFIGURATION.md)); `/mcp` then answers 404, and API tokens still work for the REST API.

## Tools

All tools only read and give the same data as the REST API for the token's role. None returns broker credentials or the parameter values of parameter templates. The parameter values of instance configurations go to admin tokens only (`get_instance_parameters`), without text values whose name looks like a secret, since they may hold licence keys. Each answers with one JSON text. Times are UTC, money is in the account currency.

| Tool | Arguments | What it returns | Role |
| --- | --- | --- | --- |
| `get_overview` | – | All accounts (balance, equity, today's P&L, open positions, challenge status), all instances (status, uptime, broker connection, crashes, sign of life, open positions, today's P&L, last log line) and the current alerts. Names the account numbers and instance refs the other tools take. | viewer |
| `get_exposure` | – | What the open positions of all accounts stand to lose if every stop loss is hit now: per account in money and % of the equity, next to what is `left` until each loss limit of the challenge; per market across accounts (the symbols joined under **Accounts → Markets**), buys and sells apart; and the single positions. `unknown` counts positions without a stop loss, or whose stop cannot be valued yet. `missing` names accounts whose positions are not known. | viewer |
| `get_alerts` | – | The current alerts only: stopped, crashed, disconnected or silent instances, broker errors, challenge limits and breaches, an open risk higher than what is left until a loss limit, an unsynchronised clock. | viewer |
| `get_account` | `number` | One account: summary with the challenge evaluation (profit target, daily loss, max drawdown, trading days, days without a trade), its instances, open positions and pending orders with their instance. | viewer |
| `get_position_changes` | `account`, `positionId` | What changed on one position while it was open, oldest first: stop loss, take profit, volume (a partial close, or more added) and entry price, each with the old and the new value and the time wickwatch noticed it (it compares about once a minute). Also for a closed position, by the `positionId` of its deals. Not who changed it; changes from before wickwatch first saw the position are missing. | viewer |
| `get_instance` | `ref`, `days` (1–366, default 30) | One instance: status, open positions, pending orders, the deals of the range with realised P&L curve and key figures (win rate, profit factor, drawdown, risk per trade). | viewer |
| `get_statistics` | `groupBy` (`bot`, `instance`, `symbol`, `account`, `side`, `month`, `weekday`, `hour` or `tag`; default `bot`), `days` (1–3650, default all), `timeZone` (IANA name, default UTC), and as filters lists of `account`, `bot`, `instance`, `symbol`, `side`, `month`, `weekday`, `hour`, `tag` (`,` for trades without one) | Key figures of the closed trades of all accounts, in total and per group of one dimension: trades, win rate, R, series of wins and losses, and per currency net result, profit factor and max. drawdown. The `key` of a group is what the filters take. A trade with several tags counts for each `tag`, so those groups do not add up to the total. `incomplete` names accounts that miss trades. `hidden` names deleted bots and instances left out of the figures; `list_trades` still has their trades. | viewer |
| `list_trades` | the filters of `get_statistics` (`days`, `timeZone`, `account`, `bot`, `instance`, `symbol`, `side`, `month`, `weekday`, `hour`, `tag`), `day` (`2026-12-03`), `withNote` (`true` or `false`), `limit` (1–200, default 50), `before` (`next` of the page before) | The closed trades behind the statistics, and those hidden there, newest first: result with costs, R, times, prices, instance and algo, and the tags and note of the journal. `total` is over all matching trades. | viewer |
| `get_instance_logs` | `ref`, `lines` (1–1000, default 200), `since` (ISO time), `contains` (text, case ignored), `filter` (`problems` or `setups`) | The last log lines of an instance, oldest first, each with its time; with `LOG_ARCHIVE` also the kept lines of containers replaced by a redeploy. With `contains` or `filter` it searches the whole log since `since` (default: the last 24 hours) and returns the last `lines` matches. | viewer |
| `list_parameter_templates` | `algo` (only its templates) | The named parameter sets of the algos: name, algo, the names of the parameters each sets (never their values), where it came from and when it was changed. | viewer |
| `get_instance_parameters` | `ref`, `version` (default: the current one) | The configuration of an instance set up in wickwatch: algo, symbol, period and the parameter values of a configuration version, with `deployedVersion`, the version the instance runs with. Text values whose parameter name contains `key`, `token`, `secret`, `passw`, `licence`/`license`, `credential` or `api` are left out and named in `hidden`. Each call is in the audit log (`instance.parameters_read`). | admin |
| `get_host_status` | – | CPU, memory and disk of the host, and whether its clock is in sync. | viewer |
| `get_audit_log` | `action` (exact, or a prefix ending in `.`), `target` (part of it), `since`, `before` (id, to page back), `limit` (1–200, default 50) | Audit log entries, newest first: who did what (`user`, and `token` when it came through an API token), and what wickwatch did by itself. | admin |

### Is a bot running?

`get_overview` (all instances) and `get_instance` (one) answer it with these fields of each instance:

| Field | Meaning |
| --- | --- |
| `status` | `running`, `stopped`, `restarting`, `error` or `unknown` (the runtime could not tell). |
| `startedAt` | When it started; the uptime is the time since. |
| `connectionLostSince` | It runs, but logged that its broker connection is lost, at this time. `status` still says `running`. |
| `crashes` | Errors the algo threw since it started, while it kept running: count, time and log line of the latest. |
| `stopFailedSince` | It was to be stopped at this time (stop, emergency stop, loss guard, a schedule's pause) but still runs; wickwatch goes on trying. |
| `alive` | The latest sign of life the bot logged (`at`) and how many seconds may pass until the next (`every`), and when the connection was lost since (`offline`, at most 100 times, not counted as silence); missing for bots that log none ([BOT-CONTRACT.md](BOT-CONTRACT.md#recommendations-for-bots-you-write)). |
| `silentSince` | It runs, but gave no sign of life since then (its latest one), although its market is open and another one was due. Missing when the instance's **Sign of life** setting is "Do nothing". |
| `stoppedByUser` | Stopped on purpose through wickwatch (stop, emergency stop, loss guard, a schedule's pause); such a stop raises no alert. |
| `paused` | Its schedule holds it stopped, with `until` and `reasons`; wickwatch starts it again afterwards. |
| `restartCount` | How often the runtime restarted it. |
| `marketHours` | When its symbol can be traded, by the broker's weekly schedule: sessions in seconds from Sunday 00:00 UTC, or `alwaysOpen`. Holidays are not in it; missing while unknown. |

So "running and fine" is `status` `running` without `connectionLostSince`, `crashes`, `silentSince` and `stopFailedSince`. `get_alerts` lists the instances that are not: `instance_stopped`, `instance_error`, `instance_disconnected`, `instance_crashed` (for an hour after the error), `instance_silent` and `instance_stop_failed`, with the instance name as `subject`. What a log rule did comes as `instance_log_rule_…`, the restart of a silent instance (or why there was none) as `instance_silence_…`.

An unknown account or instance, or an invalid argument, comes back as a tool error (e.g. `Error: not_found`), so the model can correct itself. A viewer token does not see `get_audit_log` at all.

### Evaluating trades

With `get_statistics` a model can follow a question step by step: compare by one dimension, then filter by the `key` of a group and compare by another. Questions to start with:

- "Which bots got worse over the last three months, compared by R?"
- "When does this bot lose money: which weekdays, hours and symbols?"
- "Which of my accounts depends most on a single bot?"
- "If every stop is hit now, does each of my challenges survive the day?"
- "Which of my tags cost me the most, measured in R?"
- "What do the losing trades of this bot in November have in common? Look at the trades and my notes."
- "Which tags would you suggest for the trades without one?" (It can only suggest them: you set tags in wickwatch.)

Ask for the number of trades behind each statement: with fewer than about 30, a difference may be chance. The more groups are compared, the more likely one of them stands out by chance alone.

## Security

- **Tokens only.** The endpoint takes an API token as `Authorization: Bearer`, never the session cookie of the web app. Requests from another site's page (an `Origin` header of another host) are rejected, as the MCP specification asks against DNS rebinding.
- **Read-only.** There are no tools that change anything, on purpose: log lines, order labels and comments are written by bots and brokers and reach the model as untrusted text. A text in a log that reads like an instruction must not be able to stop a bot or close a position. The server also tells the client to treat such text as data.
- **Your notes leave wickwatch.** `list_trades` gives the notes and tags of the journal to the AI client, `get_statistics` the tags when it groups by them, and so to its provider, as every tool does with what it returns. Do not note what the provider must not see.
- **Least privilege.** Use a viewer token. A request acts as the token's creator with at most the token's role; deleting the token cuts the client off at once. When it was last used shows in the token list.
- **Lifetime.** A token needs no 2FA code and outlives a password change; it ends when it expires or is deleted. Pick a lifetime when you create it. If the password may have leaked, tick **Also delete my API tokens** when you change it. With `ALERT_WEBHOOK_URL` set, every new token is reported there, so a token nobody meant to create shows up at once.

More on tokens and roles: [SECURITY.md](../SECURITY.md).

## Protocol

- Transport: Streamable HTTP, **stateless**. Every `POST /mcp` with a JSON-RPC message (or a batch) gets a JSON answer; notifications get `202 Accepted`. There are no sessions (`Mcp-Session-Id`) and no server-sent events: `GET` and `DELETE` answer `405`.
- Protocol versions: `2025-11-25`, `2025-06-18`, `2025-03-26`. A client asking for another one gets the newest and decides whether it can use it; an `MCP-Protocol-Version` header with an unsupported version answers `400`.
- Methods: `initialize`, `ping`, `tools/list`, `tools/call`. No resources, prompts or sampling.
- Authentication: a static bearer token, no OAuth. A missing or wrong token answers `401` with `WWW-Authenticate: Bearer`.

## Troubleshooting

- **The client wants to log in with OAuth, or reports an authorization error.** Some clients start an OAuth login when they get `401`. The cause is almost always the header: it is missing, the token is mistyped, deleted or expired, or `Bearer ` is missing in front of it. Check the token in the list (expired?) and the client's header setting.
- **`404`.** The endpoint is switched off (`MCP=off`), or the address lacks the base path (`BASE_PATH`): take the address from the API tokens page.
- **`403 forbidden_origin`.** The request came with an `Origin` of another host, e.g. from a web page. Desktop and command-line clients send none.
- **Behind a reverse proxy.** The proxy must pass `/mcp` (with the base path) and the `Authorization` header on to wickwatch. The answers are plain JSON, so no buffering settings are needed.
- **No audit log or instance parameters tool.** They are offered to admin tokens only, and only while their user is still an admin: a token never has more rights than its user.
- **No "Create token" button.** The server allows tokens only to users with 2FA (`API_TOKENS_REQUIRE_2FA=on`): set up 2FA in your profile first. Creating a token also fails with a wrong password or code; it asks for both again on purpose.
