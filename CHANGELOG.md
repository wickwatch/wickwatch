# Changelog

All notable changes are listed here. The project follows [Semantic Versioning](https://semver.org); versions are released as Git tags `vX.Y.Z`.

## Unreleased

### Fixed
- The demo data had trades on weekends and in the daily break of the market. They are now within the trading hours the demo reports.

## 0.16.1 – 2026-12-31

### Fixed
- The chart of an open position showed "Invalid input" when the broker already gives the bar still open, as cTrader CLI 5.12.1 seems to do.
- Charts with monthly bars showed an extra bar on the 31st, and none for March on its first two days: a month counted as 30 days.

### Security
- Transitive dependencies with known vulnerabilities updated: glob, minimatch and @grpc/grpc-js.

### Changed
- Dependencies updated: fastify 5.12.10, vue-i18n 11.7.3, vue-router 5.7.7, kysely 0.29.10, the @fontsource fonts 6.0.1, other fastify plugins, and the dev tooling.

## 0.16.0 – 2026-12-26

### Added
- **Open risk** on the overview: what the open positions stand to lose if every stop loss is hit, per account next to what is left until its loss limits, and per market across accounts. In the API as `GET /exposure`, over MCP as `get_exposure`; loss limits of a challenge have `left`.
- **Markets** under Accounts: which symbols are the same market, as brokers name them differently (`US30`, `US30.cash`). The open risk adds them up. In the API as `GET` and `PUT /markets`.
- **Alert for the open risk** (`account_open_risk`): an account with a challenge stands to lose more at its stops than is left until its daily or max loss limit. Also over the webhook; wickwatch closes nothing because of it.
- **Hide deleted bots** in the statistics: admins leave a deleted instance, or a bot no instance runs any more, out of all figures and the CSV export, and can bring it back. In the API as `POST` and `DELETE /statistics/hidden`.
- **Journal** page: the closed trades of all accounts, newest first, with result, R, tags and note, and the filters of the statistics plus tag and note. **Show trades** in the statistics opens it with the current filters. In the API as `GET /trades`, in pages.
- **Calendar** in the journal: net result, number of trades and notes per day of a month, to click a day and see its trades. In the API as `GET /journal/calendar`, and `day` in `GET /trades`.
- **Tags in the statistics:** compare and filter closed trades by the tags of the journal. The CSV export has two more columns at the end, `tags` and `note`. In the API as `tag`.
- **Trade journal:** a note and tags on a trade, open or closed, in its details panel. Admins write, viewers read; the audit log says that an entry changed, not its text. In the API as `GET` and `PUT /accounts/{number}/positions/{positionId}/journal` and `GET /journal/tags`.
- Forms in dialogs (challenge profile, schedules, holiday calendars and others) now also ask before **leaving the page** loses what was typed: by a link, Back, a reload or logging out.
- **Statistics by month:** compare closed trades by the month they closed in, or filter by one or more months. In the API as `month` and `months`.
- **MCP:** `get_statistics` gives AI clients the key figures of the closed trades, compared by one dimension and with all filters of the statistics page; `list_trades` gives the trades behind them with their tags and notes, so your notes reach the provider of the AI client you connect.

### Fixed
- Screen readers are told about an alert that comes while the overview or an account page is open; before, none was announced.
- Where the clocks go forward at midnight (e.g. Cairo and Beirut), that day began at 23:00 of the day before: its results counted for the wrong trading day of a challenge, and pauses from or to midnight were an hour early. A time in a skipped hour now counts as an hour later, also elsewhere, e.g. 02:30 as 03:30.

## 0.15.1 – 2026-12-25

### Added
- **Statistics filters:** bot, instance, symbol, account, direction, weekday and time of day, each with one or more values and combined at will, also for the CSV export. A click on a row shows only its trades, to compare them by something else, e.g. the symbols traded on Tuesdays. The choice is kept in the address. Trades can also be compared by direction (buy, sell). In the API, `account` and `bot` of `GET /statistics` can be repeated, and `instance`, `symbol`, `side`, `weekday` and `hour` are new.
- **Weekday × time** in the statistics: a heatmap of net result or average R by weekday and hour, to click a cell and see what was traded then. In the API as `heatmap`.

## 0.15.0 – 2026-12-25

### Added
- **Holiday calendars:** schedules can pause for the holidays of an exchange instead of days typed in one by one, on request also on days it closes early. Calendars for NYSE/Nasdaq, Xetra/Frankfurt, London, Euronext, Tokyo and Hong Kong, and one for CFDs on gold and US indices, come with wickwatch (`templates/holidays/`) and get new years with updates; your changes to them stay. Calendars of your own can be typed in or imported from an `.ics` file. An alert says when a calendar in use has no days for the coming year. Existing schedules stay as they are.
- **Statistics** page: closed trades compared by bot (all versions together), instance, symbol or account, over 30, 90 or 365 days or all, for all accounts or one: trades, win rate, profit factor, average and total R, net result and max. drawdown. Amounts in different currencies are never added up, and groups with fewer than 30 trades are marked. Also in the API (`GET /statistics`).
- Statistics by the **weekday** and **time of day** trades were opened, for all bots or one, with the longest series of wins and losses, and a **CSV export** of the trades (`GET /statistics/trades.csv`).

### Changed
- Closed trades are now kept in the database, from the answers wickwatch gets from the broker anyway. The older history of each account is loaded in the background after the update and then checked once a month, instead of every day; an account that is paused then follows once it is resumed.
- A trade whose result is 0 after costs no longer counts as a win or loss because of rounding noise, on the instance page too.

### Fixed
- **Alert webhook:** alerts about new versions no longer carry an `account`, and when they are gone the message no longer says an account was removed.

## 0.14.1 – 2026-12-25

### Fixed
- Algos: **Update instances** and **File under…** did nothing on a click; their dialogs open again.

### Security
- Transitive dependencies with known vulnerabilities updated: the API docs at `/api/docs` no longer bring their own older glob and minimatch; domutils in the dev tooling.

## 0.14.0 – 2026-12-24

### Added
- **No sign of life:** a bot that keeps running but no longer works, e.g. because no bars reach it after a dropped connection, now raises an alert (and a notification) and shows as such in the instance tables and on its page. For bots that log a `WW-ALIVE` line with how often it comes ([BOT-CONTRACT.md](docs/BOT-CONTRACT.md)); it counts only while the market of the instance's symbol is open. Per instance (Configuration tab, **Sign of life**) you choose nothing, an alert (default) or an alert and a restart: at most twice a day, an hour apart, and with an open position only if you allow it.

### Fixed
- A bot that could not be stopped (by hand, by an emergency stop, the protection or a schedule, or because it was just being restarted) ran on without a word after the first message, and wickwatch took it over as meant to run after its own restart. The stop is now repeated until the bot is down, and an alert says so while it still runs (status **Stop failed**).
- An emergency stop or a stop by hand that came while a schedule was stopping its bots at the start of a pause could become part of that pause: the bot started again when it ended. It now stays stopped.
- Log rules: a rule that stops a bot goes before any restart. A rule no longer restarts a bot that was stopped or paused while the rule was about to act. A rule that leaves bots with an open position alone asks the broker anew and waits when it is slow, instead of deciding on an older answer; without an answer for ten minutes it does nothing and says so in the server log.

### Security
- Transitive dependencies with known vulnerabilities updated, among them ip-address 10.7.8 (used by the login rate limit), fast-uri 3.1.9/4.2.4, glob 13.0.7/14.0.9 and minimatch 11.0.22, and pnpm 12.30.1 for the build.

### Changed
- Dependencies updated: vue 3.5.48, typebox 1.4.10, @fastify/type-provider-typebox 6.3.1, and the dev tooling.

## 0.13.2 – 2026-12-19

### Fixed
- **Update all** (platform image, algo version, runtime settings) left stopped instances alone when their positions were unknown, e.g. all bots of an account held stopped by a schedule's weekend pause, as wickwatch does not ask the broker about such an account. Stopped instances are now updated and stay stopped; running ones with unknown positions, and any with an open position, are still left alone.

### Changed
- Dependencies updated: Docker base image node:24.24.0-slim, fastify 5.12.9, vue 3.5.47, lightweight-charts 5.4.0, @fontsource/ibm-plex-mono 5.3.2, and the dev tooling.

## 0.13.1 – 2026-12-10

### Fixed
- A paused account showed today's result (and the challenge's daily loss) as 0, leaving out the trades closed earlier that day. Pausing now keeps them with the balance; an account paused with 0.13.0 shows them after it is resumed and paused again.

## 0.13.0 – 2026-12-10

### Added
- **Pause account** on the account's page (admins): wickwatch stops asking the broker about one account while its bots stay stopped for longer, so there are no more logins (and login mails) for it every `IDLE_ACCOUNT_POLL_SECONDS`. Only for an account without a running bot, open position or pending order. Meanwhile it shows as **Paused** with its balance and equity from when it was paused, and its challenge is still evaluated (inactivity warning included). **Resume account** ends it, and so does any bot that runs on the account. Audit-logged (API: `POST`/`DELETE /accounts/{number}/pause`; account state `paused`, field `pausedSince`; error codes `bot_running`, `positions_open`).

### Changed
- Dependencies updated: Docker base image node:24.23.0-slim, vue-i18n 11.4.26, @fastify/rate-limit 11.3.0, lightweight-charts 5.3.0, @fontsource/space-grotesk 5.3.1, and the dev tooling.

## 0.12.1 – 2026-12-05

### Fixed
- An account with an instance that was already stopped when its schedule's pause began (e.g. one never started) was still asked at the broker every 30 minutes, each time with a new login (and a login mail); only instances the schedule stopped itself counted as paused. Such an instance now counts as paused too, until its schedule's pause ends.

## 0.12.0 – 2026-12-05

### Added
- **Pause everything** on the overview (admins): stops every bot that runs and stops asking the broker, e.g. during the broker's maintenance, when the bots and wickwatch's own sessions otherwise logged in again and again and the broker sent a mail for each login. It also stops bots wickwatch only finds by their labels, and names bots it could not stop. Optionally it ends by itself at a set time; **Resume** starts exactly the bots it stopped (through the scheduler, so a schedule's pause still holds), except those started or stopped by hand or whose account was emergency-stopped meanwhile, and names bots it could not start. The emergency stop still works; positions are not listed meanwhile. The pause survives a restart and is audit-logged (API: `POST`/`GET`/`DELETE /pause`; new error code `paused`).

### Changed
- An account whose instances are all paused (by a schedule or by the global pause) is no longer asked at the broker: a weekend pause no longer brings a login, and a login mail, each time the idle session had closed. The account shows as paused, without an alert; positions left open meanwhile are not watched, also not by the loss guard.
- Open positions and today's P&L of an account or instance the broker could not be asked about (error, pause) show as unknown (–) instead of 0, in the API and the daily summary's webhook they are left out. The emergency stop stays offered while they are unknown.

## 0.11.0 – 2026-12-03

### Added
- Instances whose container runs with other runtime settings than it would get now (`INSTANCE_MEMORY_LIMIT`, `INSTANCE_RESTART_POLICY`) show it, with the reason, like a newer configuration version, and **Apply version N** gives them the settings. So far they kept the old settings without a sign until a new configuration version was saved. **Apply to all** on the Algos page does it for all instances that differ only in these settings, one after the other, leaving those with an open position alone (API: `POST`/`GET /managed-instances/apply-settings`). The result names the instances it updated and why it left others alone (open position, unknown positions, changed or applied meanwhile, no container), also when the page was left before the end, and says when it is unknown (a restart, or someone applied again meanwhile). Nothing is restarted on its own. A memory limit the host cannot apply (no memory cgroup) is not reported. (#81)

## 0.10.3 – 2026-11-27

### Added
- `INSTANCE_MEMORY_LIMIT` (default `off`): memory limit of each instance the Docker runtime creates, like Docker's `--memory` (`768m`, `1g`), without swap on top. A bot with a leak can no longer take the host and the other bots down; the kernel ends it, it shows as crashed, and with `on-failure` Docker starts it again. Instances take the limit when they are next created or updated.

## 0.10.2 – 2026-11-25

### Added
- `CTRADER_SESSION_IDLE_SECONDS` (default 600): how long a cTrader CLI shell session may stay without commands before wickwatch closes it. Each new session logs in again, which the broker may record as another login; a longer time means fewer of them.

### Fixed
- A changed password of a stored login now reaches the bots: wickwatch writes it into the deployed containers of the accounts using that login, running or stopped, without restarting them. So far a bot kept the password file from its last deploy; after a password change its next start failed with "Invalid ctid or password" and, with the container's restart policy, tried again every few seconds. The audit entry of the change names the instances updated (and any that failed).

## 0.10.1 – 2026-11-24

### Changed
- Containers started by the Docker runtime get a stable hostname: a bot the instance name, a tool container `<label prefix>-<purpose>` (e.g. `wickwatch-session-1234567`). So far Docker used the container id, and the cTrader login listed every new shell session or bot container as another "cTrader Console" session. Existing bot containers take the new hostname when they are next applied. The CLI has no logout command; entries already listed have to be ended in the cTrader ID account.

## 0.10.0 – 2026-11-22

### Added
- New algo version for several instances at once: on the Algos page the newest version of an algo offers "Update N instances" when instances still run an older one. A preview shows per instance what happens to its parameters: values you set stay, values still at the old default follow the new default (so a version parameter such as `BotVersion` moves along), new parameters take their default, values that no longer fit take the default, and instances that need a manual edit first cannot be chosen. Saving creates a new configuration version per instance (audit-logged as usual); optionally they are deployed right after, one after the other in the background, leaving instances with an open position alone, like "Update all" for the platform version. Each version on the Algos page now also names the instances using it. API: `GET`/`POST /managed-instances/algo-update`, `GET /managed-instances/algo-rollout`.
- Algo families, for bots that name each release differently (e.g. `Sample-Bot-v4.11`, `Sample-Bot-v4.2`), which so far looked like a new algo each time and lost their templates, settings and log rules: an upload can be filed as a new version of an existing algo (preselected when the file name matches but for the version, which then becomes the version), and "File under…" on the Algos page moves an existing version to another algo name and/or gives it another version. The configurations using it follow; when the old name has no version left, its templates and settings move along. The platform still starts the bot by the name in its file. API: `algo` on `POST /algos`, `PATCH /algos/:id`.

### Changed
- New API tokens can also be valid for 1 or 7 days, e.g. for a one-off script; so far the shortest choice was 30 days.

### Fixed
- After a restart while no bot was running (e.g. on a weekend), the trading days of a challenge could be lost: the cache for idle accounts answered the later pieces of the deal history from the first one, so they came back empty, and the challenge showed false "no trade for N days" warnings or an inactivity breach. Each piece is now asked on its own, and recorded trading days are only cleared for days the broker returned deals for.

## 0.9.2 – 2026-11-16

### Changed
- When a cTrader CLI session never reaches its prompt at startup, the warning "cTrader CLI did not answer" now includes the start of what the CLI printed (up to 500 characters, the cTrader ID replaced by `***`), so the log shows whether it got stuck connecting, logging in or loading the account.

## 0.9.1 – 2026-11-16

### Fixed
- "Update all to …" ran as one long request: with an image not on the host yet, its download and the deploys took longer than a reverse proxy waits (often 60 seconds), and the page showed "Unexpected server error" although the update went on and succeeded. It now answers at once and runs in the background; the Algos page shows how far it is ("2 of 4 done, now …") and what it did. A version picked on the Algos page is downloaded right away in the background (the page says so), and updating an instance waits until it is there.

### Changed
- Clearer texts: the alert for a new version reads "New platform version available: 5.10.6 (so far 5.9.11). Switch on the Algos page.", and the Algos page says which version wickwatch itself runs and whether it is the newest.

## 0.9.0 – 2026-11-16

### Added
- Platform versions: the Algos page shows the platform image new instances run on (for the cTrader CLI: `ghcr.io/spotware/ctrader-console`), the stable versions of its repository and the instances still on another one. Admins pick another version there, without editing `CTRADER_IMAGE` or restarting wickwatch; wickwatch's own cTrader CLI sessions use it from their next start. Each instance keeps the image it was deployed on when a new configuration is applied, and can be updated on its configuration tab ("Update to …"), or all at once ("Update all to …"), which leaves instances with an open position alone. Both ask for confirmation and are audit-logged. To try a new version on one bot first: pick it, update that instance, and pick the old one again for new instances if needed.
- Update check: once a day wickwatch asks the image registries (anonymously) for newer stable versions of the platform image and of wickwatch, and raises an info alert (also sent to `ALERT_WEBHOOK_URL`) when there is one. Pre-releases such as `-alpha` are left out. `UPDATE_CHECK=off` switches it off.

## 0.8.7 – 2026-11-16

### Fixed
- While an account's broker session kept timing out (the cTrader CLI not answering within 60 seconds), every load of the overview and the account pages waited 3 seconds for it. After a timeout the account's last answer now stands in at once, also when that answer is the error; the note "As of <time>" then shows how old it is.
- An instance stopped through wickwatch showed as an error and raised an alert, since the cTrader CLI ends with exit code 1 when it is stopped. It now shows as stopped; a crash of a running bot stays an error.
- Starting or stopping a second bot on the same account and symbol moved closed trades between instances or to no instance. The instance a trade is attributed to when its position is first seen open is now kept (after manual assignments, before the rules).

### Changed
- cTrader CLI sessions that start, end by themselves or close after a timeout are logged at `info`/`warn`, without `LOG_LEVEL=debug`. A timeout names the command that hung, the age of the session and whether the CLI wrote anything since the command, to tell a silent CLI from one that stopped showing its prompt.

## 0.8.6 – 2026-11-10

### Security
- Dependencies updated: fastify 5.12.7 (header validation bypass, GHSA-389g-gv7q-r4x8), vue-i18n 11.4.16 (escaping and HTML sanitising fixes), Docker base image node:24.22.2-slim.

### Fixed
- After a restart of Docker with `live-restore`, old cTrader CLI shell sessions stayed logged in next to their replacements until wickwatch was restarted: a kill that failed while Docker was down was never tried again. Failed kills of helper containers (including those left over from an earlier run) are now tried again before the next one starts, as long as Docker cannot be reached. A kill Docker keeps refusing is given up after 5 attempts and logged as a warning, since that session may still be logged in.

## 0.8.5 – 2026-11-03

### Added
- Log rules: wickwatch restarts or stops an instance when a line in its log matches a rule of its algo, e.g. a bot that reports it hangs. Rules are set per algo on the Algos page (for all its versions), several per algo: a text the line contains or a regular expression (both ignore case), restart or stop, and optionally a recovery pattern with a waiting time, so wickwatch acts only if the bot does not report itself fine again in time. A cooldown (default 30 minutes) and a daily limit (default 6) per instance and rule keep a bot from being restarted over and over; a rule can leave instances with an open position alone. Each instance can switch its algo's rules off in its configuration tab. What a rule did shows as an alert for an hour (and goes out as a notification) and is in the audit log; lines written before wickwatch started are left alone.

### Changed
- Starting, stopping or restarting a bot no longer makes the overview and the account pages wait for the broker: such an action changes nothing at the broker, so its last answers keep serving and only the instances are read again. An account whose session was closed while idle logged in again first, which held up the page for 10 seconds and more. After an action at the broker (closing a position, cancelling an order, the emergency stop) the page waits for the broker's new answer as before.

## 0.8.4 – 2026-11-03

### Changed
- The overview and the account pages no longer wait on a broker that answers slowly or not at all, such as a cTrader CLI command waiting for its 60-second timeout or a session logging in again. After 3 seconds they show the account's last answer, up to 5 minutes old, with a note "As of <time>: the broker has not answered yet". The query goes on, and the page asks again after 5 seconds and shows its answer once it is there. An account is asked at the broker by one query at a time, and its answer serves every caller for 15 seconds: callers that come meanwhile join it instead of queueing more commands. After an action in wickwatch, such as closing a position, the page waits for the broker's new answer as before.
- Trading days: the 5-minute run asks the broker only for the deals of the last three trading days, after one full run per account since the challenge start (after each server start, and when a profile is saved), which asks in pieces of 30 days. Before, every run asked for the whole challenge, for a long one some 200 days of deals and order history; when the broker was slow, that answer ran into the cTrader CLI's 60-second timeout, which ended the account's session and made it log in again.

## 0.8.3 – 2026-11-03

### Fixed
- Idle accounts without a challenge profile still kept their broker session running: the poller asks for the deals of the last 30 days, a start that moves on with every query, and the reuse of 0.8.2 only matched a query with the same start. A later start is now answered from an earlier answer, cut to the range asked.

## 0.8.2 – 2026-11-03

### Changed
- Idle accounts (no running bot, no open position or pending order) are asked at the broker only every 30 minutes instead of every minute (`IDLE_ACCOUNT_POLL_SECONDS`, `0` keeps the old behaviour). Their cTrader CLI session now closes in between instead of running for good, which saves memory on the host, and the overview no longer waits on a session of an account that has nothing to show. A trade by hand on such an account shows within that time; starting a bot or any action in wickwatch asks again right away.
- Changes of a position in the details panel: consecutive changes of the same value in the same direction, such as a trailing stop's moves about once a minute, show as one line with the first and last value, the time span and the number of steps; the single steps open on request. Manual changes no longer get lost among them.

## 0.8.1 – 2026-10-26

### Security
- The image runs on Node.js 24.22.1, which fixes CVE-2026-111497 ("Node2Shell", out-of-bounds write in the bundled Brotli decoder). wickwatch does not decode Brotli request bodies itself, but `fetch` decodes Brotli responses from the servers it calls (news calendar, clock check, notifications, webhooks). The Dockerfile now names the exact Node.js version instead of `24`, and Dependabot raises it.

### Fixed
- Trade chart of an open position: it lagged behind. Brokers give closed bars only, so the bar still open was missing (and a trade opened in it was marked on the bar before), and the server kept the answer until the next bar began. The bar still open is now built from a shorter period (up to 300 of its bars, m1 for an m30 chart), the server asks again after 30 seconds, and the details ask every minute while the chart is shown, keeping a view zoomed or scrolled by hand.

## 0.8.0 – 2026-10-17

### Added
- Chart in the details panel of open positions and closed trades: the candles around the trade in its instance's period (a longer one when the trade does not fit), with its entry and its stop loss and take profit over its life, so a stop moved to break even shows as a step marked BE; "Show larger" opens it in a larger window (up to 1200 × 820 px). The candles come from the broker adapter (`candles`, cTrader CLI `candles` command) only when a chart is opened. Uses TradingView Lightweight Charts (Apache-2.0).
- Open positions show their current R, measured against the stop they opened with (the first stop wickwatch saw on them if it saw them from their opening, so a stop moved to break even or trailed does not change it), and the commission and swap booked so far: P&L before costs and costs as columns like closed trades, and in the details panel current price, initial stop, gross, commission, swap and net.

### Fixed
- Instance page: "Excluded trades" lists only trades assigned by hand to no instance. A trade assigned by hand to another instance counts there and no longer shows as excluded on the instance the rules would pick (seen since 0.7.3, when a stopped instance's trade went to the one still running).

## 0.7.3 – 2026-10-15

### Changed
- Trade attribution: when several instances share an account and symbol and all but one are stopped, the one not stopped takes the trades without a matching label (so far they stayed without an instance until the stopped one was deleted). It applies to the older trades as well, and ends once a second one runs again; trades assigned by hand stay.

## 0.7.2 – 2026-10-15

Tagged, but no image was published: the release check failed on an older commit. Its changes ship with 0.7.3.

### Added
- `LOG_LEVEL=debug` also logs what the broker adapter does with its sessions: starts, commands (name and duration), timeouts, closes with their reason, and why a session was replaced. Never the login or password.

### Fixed
- cTrader CLI: a session that finished closing after it had been replaced dropped its successor from the pool, which then lived on unused for ten minutes while yet another one logged in. Once started, this chain repeated itself: up to 40 logins an hour on one account, several CLI containers at once, full memory and swap on a small host. Two calls that found the same session ended could also start two new ones.

## 0.7.1 – 2026-10-08

### Added
- Assign a trade to an instance by hand: the account page lists the **closed trades** of the last 30 days, also those of no instance (e.g. a trade opened by hand next to two bots on the same symbol, which so far showed nowhere once it had closed), with risk and R as on the instance page. Admins can **Assign instance** there and on open positions: one of the account's instances, no instance, or back to the rules. The trade then counts for that instance's figures, chart and history and is marked "by hand". API: `GET /accounts/:number/deals` (`days`, up to 90); `AccountPosition` has `manual`. The attribution route itself (`PUT /accounts/:number/positions/:positionId/attribution`) took an instance name before.

### Changed
- Audit log: `attribution.set` and `attribution.clear` read "Trade attributed by hand" and "Manual trade attribution removed", as they also cover a trade moved to an instance.

## 0.7.0 – 2026-10-06

### Added
- Challenge rule **Days without a trade**: a profile can hold the number of days without an executed trade after which the firm closes the account. wickwatch counts the days since a position was last opened: an alert (also to the webhook) warns from half of them on and clears when the account trades again, and the rule counts as breached on the last day. It has no bar on the account and no line in the daily summary; the API lists the days. The Trading Pit templates carry its 21 days, the FTMO Challenge and Verification templates 30; set the field in existing profiles yourself (they keep the rules they were saved with).
- MCP tool `get_position_changes`: what changed on one position while it was open (stop loss, take profit, volume, entry), by account number and position id, also for a closed position.

### Changed
- Audit log: the page loads 25 entries at a time instead of 100; **Show older entries** loads the next 25.

## 0.6.0 – 2026-10-06

### Added
- Position changes: the details panel of an open position lists when its stop loss, take profit, volume (a partial close, or more added) or entry price changed (from → to), whoever did it: the bot, a trailing stop or you in the broker's platform. A closed trade shows the list when there were changes. wickwatch compares the values it loads anyway (about once a minute, by the alert check) and asks the broker nothing extra, so the time is when a change was noticed, several changes between two loads show as one, and changes from before this version are missing. API: `GET /accounts/:number/positions/:positionId/changes` (migration 0024, table `position_history`).
- Stay logged in: the login has **Stay logged in** (on by default), which keeps the session for 30 days, also after closing the browser. Without it the session ends with the browser, after 12 hours without use, or after 7 days. **Profile → Sessions** lists where you are logged in (browser and system, since when, until when) and logs out a single session, e.g. on a lost phone, or all others. API: `POST /auth/login` takes `remember`; `GET /auth/sessions`, `DELETE /auth/sessions/:id` and `DELETE /auth/sessions` (migration 0023).
- MCP tool `get_instance_parameters` (admin tokens only): algo, symbol, period and the parameter values of an instance's configuration version, with the version it runs with. Text values whose parameter name looks like a secret (licence key, token, password) are left out and named in `hidden`; each call is audit-logged (`instance.parameters_read`).

### Fixed
- Schedule form: the preview of the next pauses did not ask again when the weekend's day or time changed.

## 0.5.0 – 2026-10-03

### Added
- Risk preview: an algo can name the parameter holding its risk per trade in percent (Algos page, **Account size and risk**, next to the account size parameter). The instance form and the Configuration tab show the risk per trade in money (that percentage of the account size parameter, else of the account's size) and the share of the challenge's daily and max loss limits it uses; from half a limit it warns, and saving a risk where one losing trade uses up a limit needs a confirmation. `Account` has the challenge's `lossLimits` in money, `ManagedInstanceDetail` a `riskCheck`; `PUT /algo-settings/:name` takes `riskParameter`, leaves fields out of the body as they are and accepts only number parameters of the newest version (migration 0020).
- `docs/PROP-FIRMS.md`: what wickwatch does on an account (logins, polling, trading actions) and which prop-firm rules to check before connecting one, with notes on FTMO and The Trading Pit.
- MCP tool `list_parameter_templates`: the parameter templates by algo and name, with the names of the parameters each sets, never their values (also not for admin tokens).
- Search the whole log: in the larger log view, **Search the whole log** looks for the search text in the last 24 hours, 7 days or everything kept (with `LOG_ARCHIVE` also the logs of replaced containers), on the server, so it finds lines the live view no longer holds (it keeps the last 1000); the warnings-and-errors and setups filters apply too. `GET /instances/:ref/logs/search?q=&filter=&period=` returns the newest 1000 matches; the MCP tool `get_instance_logs` takes `contains` and `filter`.
- Schedules (main menu): pause bots on weekends (a weekly window in a time zone), on holidays (whole days), in one-off windows (from a day and time to another, e.g. a broker's maintenance) and around economic news (currencies, impact, minutes before and after), with a preview of the next pauses. A schedule pauses the instances ticked in its form; an instance can have several (also on its Configuration tab) and is paused while any of them pauses. When a pause begins, wickwatch stops its running instances (status **Paused**, no alert, audited) and starts them again when it ends; open positions stay open. What you do by hand during a pause wins. News pauses need an economic calendar in the Forex Factory format (`NEWS_CALENDAR_URL`, e.g. Forex Factory's own; off unless set), fetched hourly only while a schedule uses news. API: `/schedules` (with `instances`), `PUT /managed-instances/:name/schedules`, `scheduleIds` on managed instances; instance summaries have `paused` (migrations 0021, 0022).
- Logs outlive a redeploy: applying a configuration replaces the container, and the runtime lost its log with it. wickwatch now keeps it (gzipped, in `LOG_ARCHIVE_DIR`, default `logs` next to the database) for `LOG_ARCHIVE_DAYS` (default 7); the live log, the download and the MCP tool `get_instance_logs` show the kept lines before the new container's own. Deleting an instance deletes its kept logs. `LOG_ARCHIVE=off` switches it off. The runtime adapter's `update` takes an optional `beforeRemove` hook for this.

### Changed
- The overview and account pages share what they loaded for 15 seconds (it was 5 seconds, and only while the load ran), so several open browser tabs, the alert check and MCP clients ask the broker once. Every action of wickwatch on bots and positions (start, stop, deploy, close, cancel, emergency stop, also by the loss guard or the instance keeper) drops it, so the page after an action shows the new state.
- cTrader CLI: after a failed login (wrong password, broker maintenance or outage) the adapter waits 1 minute before the same login, doubling up to 5 minutes; until then calls fail at once with the last error. A rejected password holds every login of that cTrader ID. Before, every poll and every open dashboard page logged in again, a few hundred times an hour, which brokers and prop firms may read as suspicious. Closing a position, cancelling an order and the emergency stop log in regardless.
- Balance and equity samples and the deal check skip a run while the last one still goes, so they no longer pile up behind a slow broker.
- README, `deploy/INSTALL.md`: wickwatch includes no cTrader software; the cTrader CLI image is pulled from Spotware and subject to its licence terms.

## 0.4.3 – 2026-10-03

### Fixed
- Market hours outlive a restart: the last ones the broker named are stored in the database (migration 0019, table `market_hours`) and loaded at start. A restart during the broker's maintenance used to lose them for an hour, so a lost connection waited the short `ALERT_DISCONNECT_GRACE_SECONDS` instead of `ALERT_DISCONNECT_GRACE_CLOSED_SECONDS`, and the market badge was missing.

## 0.4.2 – 2026-10-03

### Changed
- Notifications about a lost broker connection or an account the broker does not answer for (timeout, unavailable; a failed login still comes at once) wait until it lasted `ALERT_DISCONNECT_GRACE_SECONDS` (default 180), so short drops that pass by themselves no longer send an alert and a resolution each. While the market is closed (of the instance's symbol; for an account, of all its instances), when brokers do their maintenance, `ALERT_DISCONNECT_GRACE_CLOSED_SECONDS` applies (default 1800; `off` holds them until the market opens). Any alert is resolved only once it stayed away for `ALERT_RESOLVE_DELAY_SECONDS` (default 120), so one that comes right back no longer sends "Resolved" and a new alert. The dashboard still shows everything at once.
- The × at the top right of dialogs and the arrows of the details panel have no tooltips any more; they covered the content and said nothing the icons do not.
- Trade tables (positions, orders, history): a click on a row opens its details panel, not only the info button; the shown row stays marked. The panel no longer blocks the page: a click on another row shows that one, a click anywhere else (or Escape) closes it.

## 0.4.1 – 2026-10-02

### Changed
- Overview: at most three account cards side by side, so they stay wide enough to read.
- The challenge on an account card stays folded, also on a warning; the badge in its head ("Near limit", "Breached") says so, and all cards keep the same height.

### Fixed
- Market badge: a click or tap opened the hours inside the table cell and pushed the rows apart; it now pins the tooltip open (a click elsewhere, Escape or scrolling closes it). Hours over midnight (e.g. forex) read as the trading week and its daily break ("Sun 23:00 – Fri 22:29", "Daily break 22:29–23:00") instead of "Sun–Thu 23:00 – 22:29 next day". Tooltip text is left-aligned. The server time in the header pins its tooltip on a tap the same way; on a phone it had no way to show it.
- Market hours of The Trading Pit stayed unknown: its sessions come in "Turkey Standard Time", which the cTrader adapter did not map. It now knows that and the other common broker time zones.

## 0.4.0 – 2026-10-02

### Added
- Account size check: on the Algos page, name the parameter an algo calculates positions with as its account size (e.g. a starting capital). The instance form marks a value more than 25 % off the account's challenge start balance (else its balance at the start of the trading day) and asks before saving, **Apply template…** warns before saving the version, and the Configuration tab shows a warning while it stays. Set per algo for all its versions, audit-logged as `algo.settings`. API: `GET /api/v1/algo-settings`, `PUT /api/v1/algo-settings/:name`; accounts carry the size they are checked against (`accountSize`), instance details the check (`accountSizeCheck`); both come from the database, without a broker query.
- Home-screen icons for iPhone and Android: a web manifest (`manifest.webmanifest`), the Apple touch icon, a 192 px icon and a maskable 512 px icon for Android's adaptive shapes; "Add to Home Screen" opens wickwatch without the browser bar.
- Market hours: the instance tables (overview, account page) get a **Market** column (Open, Closing soon in the last 30 minutes, Closed) for the symbol of each instance, the instance page the same badge next to the status. Hovering or tapping the badge shows the weekly trading hours in local time and the next opening or closing. From the broker's weekly schedule, without holidays; wickwatch asks at most once a day per account and symbol, in the background. cTrader: `sessions <symbol>` in the account's shell session. Adapter API: optional `BrokerAdapter.marketHours()`, `InstanceSummary.marketHours`.
- Parameter templates can be edited: **Edit** on the Algos page opens name and values in the instance form's parameter list. Parameters the template does not set stay out unless changed; values the newest algo version no longer knows are kept. Replaces the rename dialog. API: `GET /api/v1/parameter-templates/:id`.

### Changed
- The daily summary reads better in chats: a block per account (name, balance and equity, today's P&L with positions and instances, the challenge with one rule per line), separated by blank lines. Telegram gets it, and the alerts, as HTML: headings bold, account numbers as code, so Telegram no longer turns them into phone links.

### Fixed
- Tooltips in tables (e.g. the trade info buttons) were cut off at the table's edge; inside an element that clips they are now placed on the window.

## 0.3.1 – 2026-10-02

### Changed
- Helper containers of the cTrader CLI get readable names instead of random Docker ones: `wickwatch-session-<account>-<random>` for an account's shell session, `wickwatch-accounts-…`, `wickwatch-symbols-…` and `wickwatch-metadata-…` for single calls (the label prefix comes first).

### Fixed
- An account opened after wickwatch started (e.g. a new challenge) was offered as inactive when adding it: the cTrader CLI shell lists the active accounts as of its login, and the list came from a long-running session. It now comes from a fresh one.
- A cTrader CLI session whose process stopped answering without its end being reported (e.g. its helper container killed from outside) blocked its account until wickwatch was restarted; every query ran into the 60 s timeout. The session now counts as ended at its first timeout and is replaced.
- Behind docker-socket-proxy, a helper container that ended after running for more than 10 minutes was never noticed: the proxy drops the idle wait for its exit without an error. A tool now also ends with the end of its output, and is killed when no exit code comes.

## 0.3.0 – 2026-10-02

### Added
- Parameter templates: named parameter values of an algo, for every instance of it, on any account and timeframe. Save one from any configuration version ("Save as template…", the same name replaces it) or from a `.cbotset` on the Algos page, where templates are listed, renamed and deleted. "Apply template…" on the Configuration tab shows each value it changes, lets you keep current ones (e.g. an account's licence key), lists what does not fit the algo version, and saves the rest as a new version; the instance form loads a template like a parameter file. Values are encrypted at rest and visible to admins only; saving, changing, deleting and applying are audit-logged (`parameter_template.*`, the template's name in `instance.config`). API: `/api/v1/parameter-templates`.

## 0.2.0 – 2026-10-02

### Added
- API tokens for scripts and external clients (user menu → *API tokens*, admins): sent as `Authorization: Bearer <token>`, stored only as a hash and shown once, with a role (viewer or admin) and an optional lifetime; deletable, with the last use shown. A token acts as its creator with at most its role and cannot reach the login, password, 2FA or token endpoints; the audit log names the token an action came through. The password change can delete the user's tokens along with it, and `ALERT_WEBHOOK_URL` gets an `api_token_created` notice for every new token. Creating a token asks for the password and, with 2FA on, a code; `API_TOKENS_REQUIRE_2FA=on` (default off) allows it only to users with 2FA.
- Read-only MCP endpoint at `<base>/mcp` (Model Context Protocol, Streamable HTTP) for AI clients with an API token: overview, alerts, accounts with challenge status, instances with deals and key figures, logs, host status, and the audit log for admin tokens. See `docs/MCP.md`; `MCP=off` switches it off.

### Changed
- Empty lists on the algo, audit log and API token pages show their text inside a panel instead of loose on the page.

## 0.1.2 – 2026-10-01

### Added
- Parameter form: the filter "Only missing" next to "Only changed" lists the required values that are still empty, with their count (cTrader: text parameters).
- Larger log view with a search that marks the matches; both log views keep 1000 lines (was 500).
- Log download as a text file for the last 24 hours, the last 7 days or everything the runtime still has (`GET /instances/:ref/logs/download`), open to viewers like the live log.
- The instance table (overview, account page) opens a row's log, also for viewers.
- The trade details drawer steps to the previous and next trade with its arrows or the up and down keys.
- Action buttons show a spinner while their action runs.

### Changed
- P&L chart and live log sit side by side at the same height.
- The repository and the Docker image are public: `deploy/INSTALL.md` no longer needs a GHCR login, and the README starts the published image.

### Fixed
- Following the live log no longer stops once the buffer is full.
- An account without a name shows its number once instead of "number · number".
- While a dialog is open the page behind it no longer scrolls.

## 0.1.1 – 2026-10-01

### Added
- `deploy/INSTALL.md`: a step-by-step install on a Linux server behind nginx-proxy with the cTrader CLI adapter.

### Changed
- Notifications for a resolved alert say what is fine again ("Resolved: ger40-demo is running again") instead of repeating the alert, and "Closed: … was removed" when the instance or account was deleted.
- An instance stopped on purpose through wickwatch (stop, emergency stop, loss guard, a version applied without starting) raises no "is stopped" alert any more; a bot that stopped itself still does.

### Fixed
- The accounts offered by the broker list the selectable ones first, inactive ones last.
- Switching to another window or tab no longer marks an empty form field as left (e.g. "Required" on the login page right after loading).

## 0.1.0 – 2026-09-30

First release.

### Added
- Monorepo with server (Fastify), web app (Vue 3), neutral core and demo adapter.
- Adapter contracts as TypeBox schemas with shared contract tests.
- Overview screen: accounts, instances, alerts, start/stop/restart, emergency stop per account.
- Built-in login with optional TOTP (can be skipped at setup, switched on/off under Profile), first-run setup with a one-time token, roles `admin` and `viewer`.
- Encrypted broker credentials (AES-256-GCM, `MASTER_KEY`), accounts stored in the database.
- English and German UI, dark and light mode.
- Docker image, CI with DCO check, release workflow for GHCR.
- cTrader CLI broker adapter: accounts with active flag and names, balances, positions, orders, deals, algo metadata; one shell session per account.
- Docker runtime adapter: finds labelled containers, start/stop/restart, logs (also followed), host status.
- Accounts page: add accounts from the broker's list, rename, switch login, remove; broker logins with password change (encrypted, never shown again).
- Challenge profiles per account (from a template or entered manually): profit target, daily loss with reset time and time zone, static or trailing max drawdown, minimum trading days, duration; traffic light on the account card and alerts near limits. A background poller records balance and equity per trading day.
- Trade attribution per instance (`auto`, `label`, `label-pattern`, `account-symbol`), so third-party bots with their own labels work too; the only instance on an account takes all its trades; manual correction per position ("not from this bot", restorable).
- Algos page: upload `.algo` files (admin), stored per name and version with their parameter metadata; version from the upload form, the bot's `BotVersion` parameter or its build time; duplicate files are rejected; old versions stay for rollbacks; delete with confirmation (audit-logged).
- Set up instances in the UI (admin): name, account, algo version, symbol (from the broker), timeframe, parameters generated from the algo metadata with defaults, ranges and "changed" markers, trade attribution. Every save is a configuration version with comment, author and a diff to the previous one; old versions can be restored or duplicated. Saving starts nothing; containers follow separately.
- Instances set up in wickwatch run as containers it creates (docker runtime): create, create and start, or apply a newer configuration version (a restart when running), each after confirmation and audit-logged. The container runs the pinned cTrader CLI image with the parameters as arguments; algo and password are copied in, never passed as arguments. Compose-defined containers are never changed.
- Instance detail page: key figures and realised P&L curve for 7/30/90 days (smooth or stepped, remembered per browser; "All" since the instance's first trade when it traded before that, from the account history loaded once a day in the background), open positions (close with confirmation), pending orders (with their expiry when set), trade history, live log via SSE with filters.
- "Connection lost" instead of "Running" when an instance's log says its broker connection is down (the container keeps running meanwhile), with an alert and the time it was lost. Broker adapters recognise such platform events in the log (cTrader CLI: lost/established/restored).
- Notifications without an open dashboard: `ALERT_WEBHOOK_URL` gets a JSON `POST` when an alert appears or goes away (text in `DEFAULT_LOCALE`, works with Telegram, Slack, Discord); `HEARTBEAT_URL` is pinged after every successful check (e.g. Healthchecks.io). Sent alerts are stored, so restarts do not repeat them; failed posts are retried.
- The cTrader CLI runs in the official image when wickwatch itself runs in Docker (`CTRADER_CLI=container`, default in the image): batch calls and shell sessions use short-lived helper containers (`RuntimeAdapter.runTool`), so the proprietary CLI is never bundled. Works through docker-socket-proxy.
- Housekeeping: a database backup every `BACKUP_INTERVAL_HOURS` (default 24, consistent while running, newest `BACKUP_KEEP` kept), audit entries older than `AUDIT_RETENTION_DAYS` (default 365) and expired sessions are deleted hourly. Restore steps in `docs/CONFIGURATION.md`.
- Errors a bot throws while it keeps running (cTrader: "Crashed in … event with …") are counted per start and shown on the instance with the latest message; a crash in the last hour raises an alert (and a notification).
- Form fields tell what is wrong right next to them, translated, with a red border and text: forbidden characters while typing, other problems when leaving the field or sending. Values are tidied while typing where that is safe (instance names in lower case with hyphens, no spaces in logins, codes and symbols); symbols and timeframes are sent in the broker's spelling. A field the server rejects is marked too. Applies to all forms.
- Logins that only accounts of another broker adapter use (e.g. the demo logins after switching to `ctrader-cli`) are hidden like those accounts.
- cTrader CLI: closing a position, cancelling an order and the emergency stop per account work (orders are cancelled before positions are closed); each counts only when a fresh listing shows the position or order gone. Pending orders can be cancelled on the instance page (confirmation, audit log). "Close position" is now called that on the button too.
- Optional protection per challenge profile: once the daily or max loss limit is used up to a chosen share (e.g. 80 %), wickwatch runs the emergency stop for the account, once per trading day (instances started again by hand are left alone), audit-logged, with an alert and a notification. Off by default, for bots whose own daily stop cannot be trusted.
- Bots started from wickwatch get their parameters as a `.cbotset` file in the container instead of `--Name=Value` arguments, so `docker inspect` no longer shows values like licence keys; such values are also hidden in the start table of the log. `.cbotset` format support (`CONFIG_ADAPTER=cbotset`), checked against 316 real files.
- Parameter files in the UI: "Load parameters from file" in the instance form takes the values, symbol and timeframe of a `.cbotset` (e.g. exported from cTrader) and says what it did not take (rejected values as a warning, all of them with the reason); every configuration version can be downloaded as `.cbotset` (admins, audit-logged).
- Colour parameters of cBots (`#AARRGGBB` with a colour picker); algos uploaded before are repaired at start.
- Account page per account: its instances, all open positions and pending orders (with the instance each belongs to), figures, the challenge profile in a modal and the emergency stop when there is something to stop.
- Risk in % of the balance and result in R per trade, from the stop loss the position opened with (cTrader: from `orders-history`); columns in the trade history and average/total R in the key figures.
- A details panel (drawer) per position, order and trade: entry and exit, initial stop, opening and closing time with holding time, gross result, commission, swap, net, risk and R, label and IDs.
- Bots set up in wickwatch are started again after a host or Docker restart when they were meant to run; a bot that stopped itself stays stopped, and one that ends again within 10 minutes is given up (audit-logged). Stops, the emergency stop and the loss guard are no longer undone by this.
- Password change in the profile (needs the current password; other sessions are logged out).
- Footer with the version, the source code link (`SOURCE_URL`, for AGPL-3.0 §13) and a support link (`SUPPORT_URL`, Ko-fi by default, `off` hides it).
- Challenge templates for FTMO (2-Step, 1-Step, Free Trial) and The Trading Pit (CFD Prime, Classic), grouped by firm in the form. New max-drawdown type trailing on the end-of-day balance; trailing limits are a share of the start balance.
- Trading days are counted by the day a position opened, as prop firms do, including positions still open; they are marked right after a profile is saved and show "loading …" until then.
- Where the runtime has no empty text (cTrader CLI), every text parameter needs a value: the form, a loaded parameter file and the configuration tab say which ones, and a version without them cannot be applied.
- Stored algo metadata is read again at start when the reader learned more (`algoMetadataVersion`), so no re-upload is needed.
- A saved version the container does not use yet is also shown on the instance overview tab. The challenge on an account card folds away. Loading states show the radar spinner.
- `pnpm start` and `pnpm dev:server` let `.env` win over variables exported in the shell.
- Clock check with the Docker runtime: the server clock is compared hourly with `CLOCK_CHECK_URL` (default Cloudflare's trace); the header shows a clock icon with a tooltip (green up to 1 s, yellow up to 2 s, red beyond, each with its own shape; a question mark when the check had no usable answer lately, nothing when it is off), and more than 2 s raises an alert (`host_clock`, also as a notification).
- Daily summary to the alert webhook at `DAILY_SUMMARY_TIME` in `DAILY_SUMMARY_TIMEZONE`: per account balance, equity, today's P&L, positions, instances and the challenge rules, and the number of open alerts; sent once a day, also after a restart.
- Page and section heads on phones: the actions go below the heading with their labels (instance and account pages in two columns, algos, accounts and profile at full width) instead of wrapping one by one; the audit log filters take the full width.
- Audit log page for admins (user menu), with a time range filter (today, 7 or 30 days): time, user or "wickwatch" for its own actions, action, target (linked to instance and account pages), result and details; filters by action, action group and target, older entries page by page (`GET /api/v1/audit`).

### Fixed
- Applying a configuration no longer starts an instance that had crashed.
- The loss guard's emergency stop was undone by the automatic restart of stopped instances.
- Trading days of challenge profiles with a reset in the afternoon (e.g. 16:15 America/Chicago) were loaded from the wrong day start.
- cTrader CLI: the emergency stop no longer fails on a fresh session that has no prices yet; positions are counted without them.
- Deleting an instance set up in wickwatch fails (503) when the runtime cannot be asked, instead of removing the record and leaving the container running.
- The loss guard checks accounts in parallel, so a hanging broker session no longer delays the stop of another account.
- Lookups by account number and id (challenge profile, trade attribution, rename, remove, "should run" after a stop) only find accounts of the active broker adapter.
- A container killed for lack of memory counts as an error, not as stopped.
- `CTRADER_IMAGE` on a registry with a port but without a tag (`registry:5000/image`) is refused at start as not pinned.
- A live log closed while it was still opening no longer keeps following the container.
- The overview no longer hands out data of a hanging broker query as current: callers share a running query only within 5 seconds.

### Security
- API paths with percent-encoded characters (e.g. `/%61pi/v1/…`) reached the API without a login (read-only); authentication now goes by the matched route.
- Every state-changing API route outside `/auth/` is for admins only, also one that forgets its own check; destructive actions check the confirmation in one place.
- Instance refs in actions and the live log must be container-name characters.
- Parameter values of instance configurations are returned to admins only (viewers see that there are values, not what they are).
- Parameter values of instance configurations (they may hold licence keys) are stored encrypted with `MASTER_KEY`, like credentials; values stored before are encrypted once at start, so backups no longer contain them in plaintext.
- Switching 2FA off needs a current code besides the password; the code that was just used to log in does not count again.
- Encrypted values with a shortened authentication tag are rejected.
- Failed deploys and deletions of instances set up in wickwatch are audit-logged too, with the error.
