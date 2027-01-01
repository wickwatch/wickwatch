<p align="center">
  <img src="assets/logo/wickwatch-logo-horizontal-dark.svg" alt="wickwatch" width="420">
</p>

**wickwatch** is a self-hosted dashboard to monitor and control trading bots: see what runs where and with which parameters, start and stop instances, follow positions and deals live, and keep prop-firm challenge limits in view.

It is free and open source (AGPL-3.0). The first adapters run **cTrader bots (cBots) in Docker** through the cTrader CLI and track the limits of prop-firm challenges such as FTMO; the core is broker- and strategy-neutral. Project page: [wickwatch.dev](https://wickwatch.dev) ([Deutsch](https://wickwatch.dev/de/)).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/img/overview-light.webp">
    <img src="docs/img/overview-dark.webp" alt="wickwatch overview: three accounts with balance, equity and today's P&amp;L, an alert for a bot that failed to log in, and the table of bot instances with status, uptime and last log line." width="900">
  </picture>
</p>

<p align="center"><a href="https://wickwatch.dev/#video">Watch the 40-second video</a> (demo data, no sound)</p>

> **Status:** early development, used on demo and prop-challenge accounts. Phase 1 of the [roadmap](docs/ROADMAP.md) is done and in daily use: wickwatch runs cTrader bots in Docker containers through the cTrader CLI, reads accounts, positions and deals, and can stop everything on an account.

## Try it
wickwatch starts with a **demo adapter**: fake accounts, instances, positions and logs, so you can look around without a broker or bots.

With Docker:

```sh
docker run --rm -p 127.0.0.1:3000:3000 -e MASTER_KEY="$(openssl rand -base64 32)" ghcr.io/wickwatch/wickwatch:0.16.1
```

It listens on this machine only and keeps nothing: every run starts fresh with a new key. On a server, first run `ssh -L 3000:localhost:3000 user@server` on your own computer.

To build the image yourself instead: `docker build -t wickwatch .` and run `wickwatch` in place of the image name.

Or from source (Node 24+, pnpm):

```sh
pnpm install
cp .env.example .env    # then set MASTER_KEY=$(openssl rand -base64 32) in .env
pnpm start
```

Then:
1. Copy the **setup token** from the log line `No admin yet. Open /setup and enter the setup token: …`.
2. Open http://localhost:3000, enter the token, a user name and a password.
3. Scan the QR code with an authenticator app (e.g. 2FAS, Aegis, Google Authenticator) and enter the code, or skip two-factor authentication and set it up later under *Profile*. The overview with demo data opens.

How to use it: [`docs/USER-GUIDE.md`](docs/USER-GUIDE.md). Running real bots and deploying behind a reverse proxy: [`deploy/README.md`](deploy/README.md), step by step on a Linux server: [`deploy/INSTALL.md`](deploy/INSTALL.md). All settings: [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md). AI clients: [`docs/MCP.md`](docs/MCP.md). Prop-firm accounts (rules on devices, IP addresses and automation): [`docs/PROP-FIRMS.md`](docs/PROP-FIRMS.md). The API is described with OpenAPI: [`docs/openapi.json`](docs/openapi.json) in the repo, interactive docs at `/api/docs` after login.

## Features
- **Overview:** accounts with balance, equity, today's P&L, open positions and pending orders; the open risk if every stop loss is hit, per account against its challenge limits and per market across accounts, also where brokers name it differently; all instances with status, uptime, positions, today's P&L and the last log line; alerts for stopped, crashed, disconnected or silent bots, bots that could not be stopped, broker errors, challenge limits and an open risk higher than what they leave.
- **Instances:** start, stop, restart, with a failed stop repeated until the bot is down; create, edit, duplicate and delete bots from an uploaded algo, with a form generated from the algo's parameters. Load parameters from a `.cbotset` file or download them as one. Every save is a version; older versions can be restored. Parameter templates keep named parameter sets of an algo and apply them to any of its instances, on any account or timeframe. An optional account size check warns when the capital a bot calculates with is far off the account's, and a risk preview shows the risk per trade in money against the challenge's loss limits.
- **Instance detail:** key figures, realised P&L curve (7, 30, 90 days or all), live log, open positions with costs and current R, pending orders and trade history with risk in % and R per trade; a details panel per position, order and trade.
- **Accounts:** broker logins stored encrypted, an account page with all its bots, positions and orders, and an **emergency stop** that stops the account's bots, cancels its orders and closes its positions (with confirmation, audit-logged).
- **Statistics:** closed trades of all accounts compared by bot, instance, symbol, account, direction, month, weekday or time of day, with filters for each and a heatmap of weekday by time: win rate, profit factor, R, net result, max. drawdown and streaks, with CSV export. Deleted bots can be hidden from it.
- **Schedules:** pause bots on weekends, on exchange holidays (calendars for NYSE/Nasdaq, Xetra, London, Euronext, Tokyo and Hong Kong included) and around economic news (from a calendar such as Forex Factory's), and start them again afterwards.
- **Log rules:** restart or stop a bot when its log shows a line you name (text or regular expression), optionally only if it does not report itself fine again in time; with cooldown, daily limit and an alert.
- **Sign of life:** an alert, and if you want a restart, when a bot that logs signs of life stays silent although its market is open.
- **Prop challenges:** a profile per account with profit target, daily loss (reset time and zone, balance or equity), max drawdown (static, trailing, or trailing on the end-of-day balance), minimum trading days, duration and the days without a trade after which the firm closes an inactive account. Templates for FTMO and The Trading Pit. An optional **loss guard** runs the emergency stop when a limit is nearly used up.
- **Trade journal:** a note and tags on every trade, open or closed, a page with the closed trades of all accounts to filter by them, a calendar with the result of each day, and statistics by tag.
- **API and MCP:** REST API with OpenAPI docs, API tokens for scripts, and a read-only MCP endpoint so AI clients can read accounts, instances, the open risk, statistics, trades with their notes, logs and alerts.
- **Operations:** built-in login with optional two-factor authentication and read-only users, audit log, bots started again after a host or Docker restart, webhook and heartbeat notifications, backups and data retention, host status.
- Dark and light mode, English and German, usable on a phone.
- Deploy standalone, behind nginx-proxy, Traefik or any reverse proxy.

## Architecture
A strategy- and broker-neutral core talks to pluggable adapters. Docker is reached only through a docker-socket-proxy that allows the few API calls wickwatch needs.

```mermaid
flowchart LR
  web["Web app (Vue)"] -- "REST, SSE" --> server["Server (Fastify)"]
  server --- core["Core: overview, challenges, risk, validation"]
  server --- db[("SQLite")]
  server --> runtime["Runtime adapter: Docker"]
  server --> broker["Broker adapter: cTrader CLI"]
  server --> config["Config adapter: .cbotset"]
  runtime --> proxy["docker-socket-proxy"] --> docker["Docker"]
  docker --> bots["Bot containers (cTrader CLI run)"]
  broker --> cli["cTrader CLI (helper container or local)"]
```

| Adapter | First implementation |
| --- | --- |
| Runtime (run, stop, logs) | Docker |
| Broker (accounts, positions, deals, metadata, trading actions) | cTrader CLI |
| Config (parameter files) | `.cbotset` |

Every adapter also has a demo implementation with fake data. See [`docs/ROADMAP.md`](docs/ROADMAP.md) and [`docs/ADAPTERS.md`](docs/ADAPTERS.md). Security model: [`SECURITY.md`](SECURITY.md).

## About the name
A *wick* is the thin line above and below a candlestick that shows how far price moved. *wickwatch* keeps watch over your trading bots, down to every wick.

## Contributing
Contributions are welcome, see [`CONTRIBUTING.md`](CONTRIBUTING.md). Commits must be signed off (DCO).

## Support

wickwatch is a hobby project. If it helps you, you can support it on [Ko-fi](https://ko-fi.com/mmohrx) or through [GitHub Sponsors](https://github.com/sponsors/mmohrx). The dashboard's footer links there too; `SUPPORT_URL=off` hides the link.

## Disclaimer
wickwatch is a monitoring and control tool, not financial advice. Trading involves risk; you are responsible for your bots and accounts. cTrader is a trademark of its respective owner; wickwatch is not affiliated with or endorsed by Spotware. wickwatch does not include or redistribute any cTrader software: you pull the cTrader CLI image from Spotware yourself, and it is subject to Spotware's licence terms ([EULA](https://www.spotware.com/eula/), [Terms of Service](https://www.spotware.com/terms-of-service/)).

## License
[AGPL-3.0](LICENSE)
