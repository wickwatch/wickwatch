# User guide

How to run your bots with wickwatch, from the first login to a running prop challenge. Button and menu names are those of the English UI; the German UI uses the same layout. Settings for the server (adapters, paths, notifications) are in [CONFIGURATION.md](CONFIGURATION.md), deployment in [`deploy/README.md`](../deploy/README.md).

Only an **admin** can change things (start, stop, set up, emergency stop). A **viewer** sees everything except parameter values (they may hold licence keys) but acts on nothing.

## 1. First login

1. Start wickwatch and copy the **setup token** from its log (`No admin yet. Open /setup and enter the setup token: …`).
2. Open wickwatch, enter the token, a user name and a password. This creates the admin.
3. Scan the QR code with an authenticator app and enter the code, or skip two-factor authentication for now.

Your user menu (top right) leads to **Profile**: set up or turn off 2FA (turning it off needs your password and a current code) and change the password there. Changing the password logs you out everywhere else.

At login, **Stay logged in** (on by default) keeps you logged in for 30 days, also after closing the browser. Without it the session ends with the browser, after 12 hours without use, or after 7 days. **Profile → Sessions** lists where you are logged in (browser and system, since when, until when) and logs out a single session, e.g. on a lost phone, or all others.

On a phone, wickwatch can go on the home screen like an app: in Safari **Share → Add to Home Screen**, in Chrome on Android **⋮ → Add to Home screen**. It then opens without the browser bar, with the wickwatch icon.

## 2. Connect a broker account

Under **Accounts**:

1. **Broker logins → add a login:** a label, the user name at the broker (for cTrader: your cTrader ID) and the password. wickwatch stores it encrypted and never shows it again. One login can serve several accounts.
2. **Add account:** choose the login, **Get accounts from the broker**, and pick the account. Give it a name you recognise (e.g. "Challenge US100 - H1").

The account now appears as a card on the **Overview** and has its own page (click its name).

## 3. Upload an algo

Under **Algos → Upload algo**, choose the `.algo` file (e.g. exported from cTrader). wickwatch reads its parameters and stores it per version. The version comes from the form, the bot's `BotVersion` parameter or its build time. Old versions stay, so you can go back. An identical file is refused as a duplicate.

**Account size check:** if the algo calculates its positions from an account size of its own (e.g. a "starting capital" parameter), open **Account size and risk** on its card (folded, its line shows what is set) and pick that parameter. wickwatch then compares the value with the account of each instance: the challenge's start balance, or for an account without a challenge its balance at the start of the trading day (recorded by wickwatch, so no extra broker query). When it is more than 25 % off (one zero too many makes every trade ten times as large), the instance form marks the field and asks before saving, **Apply template…** says so before saving the version, and the Configuration tab shows a warning until the value is fixed. The setting holds for all versions of the algo; a value of 0 is not checked, as bots often take the balance then.

**Risk per trade:** if the algo risks a percentage of its capital per trade, pick that parameter under **Account size and risk** too. The instance form and the Configuration tab then show the risk per trade in money: the percentage of the account size parameter's value (or, without one or at 0, of the account's size as above), next to the share of the challenge's daily and max loss limits it uses. From half a limit per losing trade the note turns into a warning; when one losing trade would use up a limit, the form asks before saving. It is an estimate: what a trade really risks depends on its stop loss and how the bot rounds volumes; the Trades tab shows the real risk of closed trades.

### New versions of an algo

Upload the new file like the first one. While instances still run another version, the newest version on the Algos page offers **Update N instances**. The dialog shows for each instance what happens to its parameters: values you set stay, values still at the old default take the new one, new parameters take their default, and values that no longer fit take the default too. An instance that needs a manual edit first cannot be chosen. Saving gives each chosen instance a new configuration version. With **Deploy them afterwards** they are also applied, one after the other in the background: running bots restart, stopped ones stay stopped, and instances with an open position are left alone (apply their new version later on their Configuration tab).

Some bots carry the version in their name (`Sample-Bot-v4.1`, `Sample-Bot-v4.2`), so each release would be a new algo. File them under one name to keep templates, settings and log rules: choose the existing algo when you upload (preselected when the file name matches but for the version), or use **File under…** on a version that is already there. The configurations that use it follow.

### Log rules

A log rule restarts or stops a bot when its log shows a line you name, e.g. an error after which the bot no longer trades. Admins set the rules under **Log rules** on the algo's card; they apply to all instances of the algo that were set up in wickwatch.

- **Line contains:** text anywhere in the line, in any case, or a **Regular expression**.
- **Unless followed by (optional):** a line that says the bot is fine again. wickwatch then waits as long as you set (10 seconds to an hour) and acts only if that line does not come.
- **Action:** **Restart** or **Stop**. A bot stopped by a rule stays stopped until you start it.
- **Not again within (minutes)** and **At most per day** (UTC, per instance and rule) keep a bot that goes on writing the line from being restarted over and over. Once the daily limit is reached, an alert says so.
- **Also with an open position** is ticked for a new rule. Without it, wickwatch asks the broker for the open positions first. It leaves an instance with one alone and says so in an alert. While the broker does not answer, the rule waits, for up to ten minutes; after that it does nothing, and only the server log says so.

wickwatch reads the logs every 15 seconds; lines from before it started do not count. A rule that stops the bot goes before one that restarts it. A bot you stopped, or a schedule paused, in the meantime is not restarted. What a rule did shows as an alert and in the audit log. To leave one instance out, untick **Apply the log rules of …** on its **Configuration** tab.

## 4. Set up an instance

An instance is one bot on one account, symbol and timeframe. **Overview → New instance**:

- **Basics:** the instance name (lower-case letters, digits and dashes; it is also the container name and the default order label), the account, the algo version, symbol and timeframe (both from the broker).
- **Parameters:** the form comes from the algo. Groups are folded; **Search parameters** and **Only changed** help with long lists. A changed value is marked, and the reset button next to it restores the default.
- **Load parameters from a file:** drop a `.cbotset` (e.g. exported from cTrader) to fill the form, including symbol and timeframe. wickwatch lists what it did not take and why. Nothing is saved until you press **Save**.
- **Load parameters from a template:** pick one of the algo's parameter templates (see [Parameter templates](#parameter-templates)) to fill the form the same way. Symbol and timeframe stay as they are.
- **Text parameters need a value (cTrader):** the cTrader CLI cannot start a bot while a text parameter is empty. Such fields are marked, and a loaded file lists them. Enter a value your bot reads as "not set" (e.g. `-`, or a value outside the valid range); the bot's documentation says which.
- **Trade attribution:** how wickwatch knows which trades belong to this bot. **Automatic** is right almost always; see [BOT-CONTRACT.md](BOT-CONTRACT.md) for the other modes.
- **Comment:** optional; it shows in the version history.

**Save** creates configuration version 1. Saving never starts or restarts anything.

## 5. Create and start the container

Open the instance, tab **Configuration**:

- **Create container** creates the bot's container from the current version and leaves it stopped; **Create and start** also starts it. Both ask for confirmation, because a started bot trades on the account.
- After you **Edit** and save again, the new version is not in effect yet. A banner says "Version N is saved, the container still uses version M" (also on the Overview tab) with **Apply version N**. On a running bot that is a restart. A stopped or crashed bot stays stopped until you start it.
- The same banner appears when the container runs with other runtime settings than it would get now, e.g. without the memory limit (`INSTANCE_MEMORY_LIMIT`) or with another restart policy (`INSTANCE_RESTART_POLICY`). **Apply version N** builds it again with them; **Apply to all** on the Algos page does so for every instance that differs only in these settings, leaving those with an open position alone. wickwatch never does so on its own.
- **Start, Stop, Restart** are in the page head, and in every row of the instance table on the Overview.
- The history lists every version with author, comment and what changed. **Restore…** takes an old version back as a new one. **Download .cbotset** gives the parameters of a version as a file.
- **Duplicate** (menu in the page head) starts a new instance with the same settings. **Delete** removes the instance with its history and its container; nothing changes at the broker. Its trades stay in the [statistics](#statistics), where admins can hide them.

If a version cannot start, e.g. because of empty text parameters, the Configuration tab says so and applying is blocked until you fix it with **Edit**.

### Parameter templates

A template is a named set of parameter values of an algo, e.g. "Conservative" and "Aggressive", or the settings for a news day. It belongs to the algo, not to an instance, so the same template works for every instance of that algo, on any account and timeframe. It holds parameter values only, not symbol or timeframe.

- **Save as template…** on any version in the history saves its values under a name. Using the name of an existing template of the algo replaces that template's values.
- **Apply template…** (Configuration tab, next to the current configuration) shows every value the template changes, as "current → template". Untick a value to keep the current one, e.g. a licence key that belongs to this account. Values that do not fit the current algo version (out of range, an unknown option) or that the algo does not know are listed and left out; parameters the template does not set keep their current value. **Save as version N** saves a new version with the comment "From template …"; apply it as usual (see above) to use it in the bot.
- **Algos page:** each algo lists its templates with the number of values, where they came from and when they were changed. **Template from file…** makes one from a `.cbotset`. **Edit** opens a template's name and values in the same parameter list as the instance form, with the parameters of the algo's newest version; a parameter the template does not set shows its default and is only added if you change it, and values that version no longer knows are kept. Templates are deleted there as well. Deleting a template changes no configuration saved from it.

Like configurations, template values are encrypted on the server and visible to admins only, since they may hold licence keys. Saving, changing, deleting and applying a template is in the audit log.

## 6. Watch an instance

The instance tables (overview, account page) have a **Market** column: **Open**, **Closing soon** (the last 30 minutes) or **Closed** for the symbol of each instance; on the instance page the same badge stands next to the status ("Market open"). Hovering the badge, or tapping it, lists the trading hours in your local time and when the market opens or closes next, e.g. "Mon–Fri 00:05–22:50", or for markets that trade over midnight the trading week and its daily break ("Sun 23:00 – Fri 22:29", "Daily break 22:29–23:00"). The hours are the broker's weekly schedule, fetched once a day; holidays are not in it. So "Running" with "Closed" explains a bot that does not trade.

The **Overview** tab of an instance shows:

- key figures and the realised P&L curve of closed trades (7, 30 or 90 days, or all since the first trade);
- the **live log**, with the filters **Warnings & errors** and **Setups**. **Show larger** opens it almost full screen with a search; the search looks at the last 1000 lines, and **Search the whole log** (next to it once there is a search text) searches the last 24 hours, 7 days or everything on the server instead, with the filter that is set; the download button saves the log of the last 24 hours, the last 7 days or everything the container still has as a text file (one line per log line: UTC time, then the text as the bot wrote it). Applying a configuration replaces the container; its log is kept for `LOG_ARCHIVE_DAYS` (default 7) and shown before the new container's lines, in the live log and the download;
- **Open positions**, **Pending orders** and the **History** of closed trades, with risk in % of the balance and the result in R when the stop the position opened with is known. Open positions show their P&L before costs, the commission and swap booked so far, and their current result in R: the P&L after those costs in multiples of what the position stood to lose at its initial stop. A stop moved to break even or trailed does not change that base. Where the broker does not tell the initial stop, wickwatch takes the first stop it saw on the position, but only if it saw the position within 5 minutes of its opening: a position opened while wickwatch was not running may have had its stop moved already, so it shows no R, nor does one without a stop. Costs the broker does not report show as "–", not as 0;
- a click on a row (or its info button) opens the **details panel** at the right: entry and exit, initial stop, opening and closing time with the holding time, gross result, commission, swap, net, risk and R, label and IDs. The table stays usable next to it: a click on another row shows that one, a click anywhere else or Escape closes the panel.
- above the facts the panel shows a **chart** of the trade (when the broker adapter has candles): the candles around it in its instance's period, its entry, and its stop loss and take profit as steps over its life, so a stop moved to break even shows where it happened (marked **BE**); arrows and labels mark the opening and, for a closed trade, the exit. A trade too long for its period is shown in a longer one, and the line under the chart says so. Drag and scroll to move and zoom; **Show larger** (the arrows under the chart) opens it in a larger window (up to 1200 × 820 px), Escape closes it. The levels are the ones wickwatch noticed (see Changes below); for a trade it never saw open only the initial stop is known.
- for an open position the panel shows the current price, the initial stop, the P&L split into gross, commission, swap and net, and the current R; it also lists its **Changes**: when the stop loss, the take profit, the lots (a partial close, or more added) or the entry price changed and from which value to which, whoever did it (the bot, a trailing stop, you in the broker's platform). A closed trade shows the list when there were changes. wickwatch notices a change by comparing the values it loads about once a minute, so the time is when it noticed, and several changes within a minute show as one.
- in the panel's **Journal** admins write a **note** and **tags** on a trade, e.g. why it went wrong, or "News". It belongs to the position: written while it is open, it stays with the closed trade, and partial closes share it. Enter or a comma adds a tag; "News" and "news" are the same tag, and tags in use are suggested. At most 5000 characters and 20 tags. Nothing is saved until you press **Save**; wickwatch asks before another trade, closing the panel or leaving the page loses what you typed. If the position closes while you write, the panel stays. If someone else changed the entry meanwhile, your text stays in the form until you load the saved version. Viewers read notes and tags. They are part of the backups and are deleted with the account.

Admins can **Close position** and **Cancel order** from the rows (with confirmation). **Not from this bot** removes a trade from this instance, e.g. a manual one; it is listed under "Excluded trades" and can be restored.

The account page lists all open positions, pending orders and the **closed trades** of the last 30 days of the account, each with its instance, also the trades of no instance (e.g. one you opened by hand in the broker's platform while two bots trade the same symbol, which the rules cannot place). There admins can **Assign instance** on a position or closed trade: choose one of the account's instances, **No instance**, or **Automatic** to let the rules decide again. The trade then counts for that instance's figures, chart and history; a trade attributed by hand is marked "by hand". The change is written to the audit log.

The **status** badge says whether the bot runs, is stopped, could not be stopped (**Stop failed**: it still runs, see [Emergency stop and protection](#8-emergency-stop-and-protection)), has no container yet, has lost its broker connection (the container keeps running meanwhile), or gives **No sign of life** (it runs, but the bot stopped logging the line it should; only for bots that log one, see [Sign of life](#sign-of-life)). Errors the bot throws while it keeps running are counted and shown with the latest message.

### Open risk

While there are open positions, or an account whose positions are not known because the broker did not answer or everything is paused, the overview has a section **Open risk**: what is lost from the current prices if every stop loss is hit now. It uses the current stop, not the initial one, so moving a stop up lowers the risk, and profit that would be given back counts.

- **By account:** the risk in money and in % of the equity, and for a challenge what is left until the daily and the max loss limit. "Less than the open risk" at a limit means the account can fail although every stop works. That is also an alert, sent once until it is over, unless a rule of the challenge is breached already; wickwatch closes nothing because of it. Positions with an unknown risk are not in its sum; it says how many there are. "≈" marks an estimate: wickwatch was not running at the daily reset and does not know the value the limit is measured from. A trailing max loss limit is measured from the highest equity wickwatch recorded: if the account was higher while wickwatch was not running or not set up yet, less is left than shown, without a mark.
- **By market:** the risk of all accounts, buys and sells apart, per currency. They are not offset, as both stops can be hit. A click on the market lists its positions.

Brokers name the same market differently, e.g. `US30` and `US30.cash`. wickwatch does not guess which belong together: admins set it under **Accounts → Markets → Edit markets**, by giving those symbols the same market. A market can also hold what moves together, e.g. several US indices. A symbol without a market stands for itself. The list has the symbols of closed trades and of the instances set up in wickwatch.

The risk is unknown for a position without a stop loss at the broker, also when the bot keeps its stop to itself, and for one whose price is at or very close to its entry (just opened, or back there later), unless another position in the same symbol on the account gives the value of a price move. Such positions are counted next to the sum and not part of it. Pending orders are counted, but not included either. Gaps and slippage can cost more than the figures say.

### Statistics

The **Statistics** page compares closed trades by **bot** (all versions of an algo together, on all its instances), **instance**, **symbol**, **account**, **direction**, **month**, **weekday**, **time of day** or **tag** (from the [journal](#journal)), for a time range. Click a column to sort by it.

The same things are **filters**: choose one or more values each, e.g. two symbols that are the same market at different brokers. Several values of one filter add up, different filters narrow each other down. A click on a row (or its filter button) shows only its trades, which you can then compare by something else: click Tuesday, then compare by symbol. A second click brings back what was chosen before, as long as the page stays open. What is chosen is shown above the table and kept in the address, so it can be bookmarked; months, weekdays and hours are then read in the time zone of the browser that opens it.

- **Net** includes commission and swap. Amounts in different currencies are never added up: a bot on accounts in USD and EUR has one line for each. To compare across accounts of different size or currency, use **Avg R** and **Total R**; they need trades with a known initial stop loss, and the table says how many have one.
- **Max. drawdown** is the largest fall of the realised result from a high. It counts closed trades only, so the loss of open positions in between is not in it.
- **few trades** marks fewer than 30 trades: a good or bad result can then be chance.
- **Month** is the one a trade was closed in, so its net matches what the account gained or lost by closed trades. Within a limited time range the first month may be cut off; choose “All” to compare whole months.
- **Weekday** and **time of day** are those a trade was opened in, in your browser's time zone (UTC if the server does not know it; the page names the one used). Filter by a bot or symbol to see when it does well. Such groups get small quickly, so a pattern in a few trades is likely chance.
- **Weekday × time** shows both at once: a cell per weekday and hour with the net result (per currency) or average R, and the number of trades that is from (“2/40” when only 2 of the 40 trades have an R or are in that currency). The colour shows how large the result is; results from at least 30 trades are bold, others may be chance. A click on a cell shows only its trades, a second one brings back what was chosen before, as long as the page stays open. Trades without a known opening time are not in it; the page says how many.
- **Wins in a row** and **Losses in a row** are the longest series, in the order the trades closed. A bot that trades the same signal on several accounts has each of these trades in its series.
- **Export CSV** saves the trades of the chosen range and filters, one line each, with times in the same time zone. Trades closed exactly at their entry price are in it with their costs, though the page does not count them as trades (nor in a series). When trades are missing, the file name ends in `-incomplete`. In German the file has decimal commas and semicolons, as spreadsheets expect there.
- A position closed in parts counts once per part, as on the instance page.
- Trades belong to instances by the same rules as everywhere else, manual corrections included; those of no instance have their own row. A bot counts with the algo its instance ran when the trade opened, also after the instance was deleted. Trades from before wickwatch set the instance up count by the instance name, as do those of bots set up elsewhere.
- **Hide deleted bots:** the trades of a deleted bot stay in the statistics, as they happened. If you do not want to see them, e.g. of a test bot, admins hide it with the button behind its name, by **instance** or by **bot** (all instances it ran on). The button is only there for deleted instances and for bots no instance runs any more. Hidden trades are in no figure, filter or CSV export of this page; accounts, challenges and the journal still have them. Below the table the page says how many are hidden, and brings them back; a trade stays out as long as its bot or its instance is hidden. A bot takes its trades along from all instances, also from one that still exists and runs another bot now. Only trades opened until then are hidden: a new instance of the same name counts again. While there is one, bringing back the old trades asks first, as they could not be hidden again. If you file an algo under another name (see Algos), its hidden trades stay hidden, and shown ones stay shown.

The trades come from wickwatch's own database, so paused accounts are included. After the update that added this, the older trades of each account are loaded in the background. The page names the accounts that miss older trades, or newer ones because wickwatch did not ask the broker for more than three days, as it was paused or got no answer.

By **tag**, a trade with several tags counts in the group of each, so the groups do not add up to the total; trades without one have a group of their own. The CSV export has tags and notes as its last columns.

**Show trades** opens the [Journal](#journal) with the same time range and filters: the trades behind the figures, and those of hidden bots and instances.

### Journal

The **Journal** page lists the closed trades of all accounts, newest first, one line per closed deal as the statistics count them: closing time, account, instance, symbol, direction, net result with commission and swap, R, tags and the beginning of the note. Above the table are the number of trades, win rate, average R and net result of the whole selection, not only of the lines shown; **Show more** adds the next 50.

The filters are those of the statistics, plus **Note** (with or without one), and like there the choice is kept in the address. **Tag** offers the tags of the trades in the chosen time range and accounts; widen the range to find older ones. A click on a trade opens the details panel with the chart and, for admins, the form for note and tags (see [Watch an instance](#6-watch-an-instance)). A saved note shows in the table at once, on every partial close of the position; a trade that no longer matches the filters stays until the list is loaded again.

**Calendar** shows a month instead: for each day the net result per currency, the number of trades and a pencil when one of them has a note. Days are those the trades closed on, in the time zone of your browser. A day on which positions were only opened shows their costs with 0 trades. A click on a day lists its trades below, a second click those of the whole month. The other filters apply here, too; time range and month do not, as the calendar has its own month.

## 7. Prop challenges

On the account page: **Add challenge profile**.

1. **Template:** pick your firm and program (FTMO, The Trading Pit). It fills the rules; check them against the firm's rules page linked below the field, since rules change. Or enter the rules yourself.
2. **Start date and start balance** of the challenge.
3. **Rules:** profit target, daily loss (measured from the balance, the equity or the higher of both at the day start; the reset time and time zone come from the firm), max drawdown (static, trailing on the highest equity, or trailing on the end-of-day balance), minimum trading days, duration, and the days without a trade after which the firm closes the account. Leave a field empty if the rule does not apply.
4. **Protection (optional):** stop the account automatically when the daily or max loss limit is used up to a share you choose, e.g. 80 %. See below.

The account card and page then show each rule with a bar and its state: in words, not only in colour ("50 % of the limit used", "Reached", "Limit breached"). On the card the rules fold away behind the challenge's head; a limit that needs attention shows as a badge there ("Near limit", "Breached").

**Trading days** count the days on which a position was opened, as prop firms do. After you save a profile, wickwatch loads the days since the start date; until then the count says "loading …".

**Days without a trade** count from the last day a position was opened, or from the start date while there was none. Firms close accounts that stay inactive (The Trading Pit after 21 days, for example), and only an executed trade counts: a pending order that did not fill and a position that is merely held do not. This rule has no bar on the account and no line in the daily summary: wickwatch raises an alert from half of the allowed days on ("no trade for 11 days"), clears it when the account trades again, and reports the rule as breached on the last day. The firm's own count decides; open a trade in time rather than on the last day.

wickwatch watches the account every minute. The hard daily stop still belongs into the bot ([BOT-CONTRACT.md](BOT-CONTRACT.md)).

## 8. Emergency stop and protection

**Emergency stop** (on the account card and page, when there is something to stop) stops all instances of the account, cancels all its orders and closes all its positions, manual ones too. It asks for confirmation and is written to the audit log.

If a bot could not be stopped (by you, an emergency stop, the protection or a schedule), wickwatch tries again every 15 seconds until it is down or you start it on purpose, also after a restart of wickwatch. While it still runs a minute later, the alert "was to be stopped … but still runs" says so. If that does not go away, stop the container on the server. A position the bot opened after the emergency stop stays open: run the emergency stop again then. Stops by a log rule or by **Pause everything** are tried only once, and so are those of bots from your own compose file.

With **Protection** switched on in the challenge profile, wickwatch runs the same emergency stop by itself when a loss limit reaches the chosen share, at most once per trading day. An alert says when and why. The instances stay stopped until you start them again, also after a restart of the server or Docker.

### Schedules

**Schedules** (main menu) pause bots on weekends, on holidays and around economic news. A schedule has a time zone and any of:

- a weekly pause, e.g. Friday 21:00 to Sunday 23:00;
- **holiday calendars** of exchanges, to tick; if you like also the days the exchange closes early (e.g. Christmas Eve in the US);
- your own holidays as whole days (a range or a single day, with an optional name);
- one-off pauses from a day and time to another, e.g. for a broker's maintenance;
- news pauses, once an economic calendar is set (`NEWS_CALENDAR_URL`, e.g. Forex Factory's; without it the form does not offer them): currencies (e.g. USD, EUR), high or medium-and-high impact, and the minutes before and after. The calendar is fetched hourly while a schedule uses news; it covers the current week.

Calendars for NYSE/Nasdaq, Xetra/Frankfurt, London, Euronext, Tokyo and Hong Kong come with wickwatch; updates bring new years. **Holiday calendars** on the Schedules page shows their days and lets admins change them, e.g. for a broker that keeps other hours; your changes stay when an update brings new days. There you also create calendars of your own, by hand or from an `.ics` file (events that repeat count only once, on the day the file gives). When a calendar in use has no days for the coming year, an alert says so a month ahead. Each day pauses as a whole in the schedule's time zone, also one with an early close: a pause does not close positions, so a bot that closes its trades at the end of the day should not open any on a shortened day. CFDs on gold and US indices trade for part of most US holidays: use **US CFDs (gold, indices)** for them instead of NYSE / Nasdaq, without early closes if the bot should trade on those days. Markets with different holidays need a schedule each.

The form shows the pauses of the next 14 days the rules make, and lets you tick the instances it pauses. An instance can have several schedules (also chosen on its **Configuration** tab) and is paused while any of them pauses. When a pause begins, wickwatch stops the running instances of the schedule (status **Paused**, no alert) and starts them again when it ends; overlapping pauses run on as one. Open positions and orders stay open, with their stop loss and take profit at the broker; the bots take them over when they start (see [BOT-CONTRACT.md](BOT-CONTRACT.md)). What you do by hand wins: an instance you start during a pause keeps running, one you stop stays stopped, and a new configuration applied without starting it starts when the pause ends. The emergency stop and the loss guard end a pause too: their instances stay stopped. Every pause and start is in the audit log.

While all instances of an account are paused (by a schedule or by **Pause everything**), wickwatch does not ask the broker about that account either: with the cTrader CLI every query after an idle session is another login, and brokers send a mail per login. The account then shows as paused; its numbers come back when one of its bots runs again. Positions left open during such a pause are not watched, also not by the loss guard.

**Pause account** (admins, on the account's page) does the same for a single account while its bots stay stopped for longer, e.g. while a strategy is on hold: wickwatch no longer asks the broker about it, so it does not log in either (with the cTrader CLI that is otherwise a login, and a login mail, every `IDLE_ACCOUNT_POLL_SECONDS`). It needs an account without a running bot and without open positions or pending orders. Meanwhile the account shows as **Paused** with its balance and equity from when you paused it, and its challenge is still evaluated, so the inactivity warning still comes in time. **Resume account** ends the pause; so does any bot that runs on the account (started by hand, by the instance keeper or by a schedule). Pause and resume are in the audit log (API: `POST`/`DELETE /accounts/{number}/pause`).

**Pause everything** (admins, above the accounts on the overview) stops every bot that runs (also bots wickwatch only finds by their labels) and stops asking the broker altogether, e.g. during the broker's weekend maintenance. Optionally it ends by itself at a time you set; otherwise **Resume** in the banner ends it. Resuming starts exactly the bots the pause stopped, unless their schedule pauses them at that moment (then they start when that pause ends), or you started or stopped one by hand or emergency-stopped its account meanwhile. A bot whose earlier stop had failed is stopped by the pause, too, but stays stopped. Bots that could not be started are named in the message after resuming, as are bots wickwatch only finds by their labels that were not running properly when you paused (unhealthy or in an unknown state): the pause stops them, but resuming leaves them stopped. A bot that was meant to run but was down when you paused is handled as before by the instance keeper. The emergency stop still works during the pause; single positions and orders are not listed then (that would ask the broker), so closing one needs the account's emergency stop or the broker's own platform. Bots that could not be stopped are named in the message after pausing. Pause and resume are in the audit log (API: `POST`/`GET`/`DELETE /pause`).

### Sign of life

A bot can keep running and stop working, e.g. when no prices reach it any more after a dropped connection. For bots that log a sign of life ([BOT-CONTRACT.md](BOT-CONTRACT.md#recommendations-for-bots-you-write)), choose under **Sign of life** on the instance's **Configuration** tab what happens when it stays away although the market is open:

- **Do nothing**: the instance is not watched, so it shows no **No sign of life** either;
- **Alert** (default);
- **Alert and restart**: at most twice a day (UTC) and at least an hour apart, after that only the alert. With an open position only if you tick **Restart also with an open position**; if wickwatch cannot read the positions, it does not restart. A position it cannot assign to any bot (**No instance** on the account page) does not hold a restart back. Every restart is in the audit log and raises an alert of its own. Before you switch it on, check what your bot does when it stops: some close their position, others take it over at the next start. A bot with two opposite pending orders cannot cancel one while it restarts if the other one fills.

A restart begins a new log: a bot that hangs again before its first sign of life is not watched any more, so there is no second restart and no lasting alert. The alert about the restart, up for an hour, is the hint to look. So a bot should log its first line right at the start.

Restarts by log rules and by a missing sign of life count towards each other's waiting time, so a bot is not restarted twice in a row. A log rule that stops the bot goes first: while it waits for the open positions, nothing restarts the bot. A public holiday looks like silence: give the instance a schedule that pauses it.

## 9. After a restart

When the host or Docker restarts, wickwatch starts the instances it set up again if they were running before. A bot that stopped itself (e.g. after its own daily limit), or one that was stopped by you, the emergency stop or the protection, stays stopped. Details: [CONFIGURATION.md](CONFIGURATION.md#bots-after-a-restart).

### Platform version

The Algos page shows the version of the platform new instances run on (for the cTrader CLI, the `ctrader-console` image), whether a newer stable one is available, and which instances still run on another version. An info alert tells about a new version (and about a new wickwatch).

A new version of the platform can change how bots behave, so try it on one bot first:

1. Pick the new version on the Algos page (admins). New instances and wickwatch's own queries use it from now on; running instances keep their version.
2. On the configuration tab of one instance, choose **Update to …**. The bot restarts on the new version with its configuration.
3. Watch it for a while. To go on, choose **Update all to …** on the Algos page; instances with an open position are left alone and can be updated later. To go back, pick the old version again and update the instance to it.

Applying a new configuration keeps an instance on its version; only an update changes it.

## 10. Audit log

Admins find the **Audit log** in the user menu: every login, change and trading action with time, user (and the API token, when it came through one), target and result, and what wickwatch did by itself (the protection, automatic restarts, stops it had to repeat). Filter by action (or a whole group, e.g. all instance actions) and by target; instance and account targets link to their pages. Entries are kept for `AUDIT_RETENTION_DAYS` (default one year).

## 11. Alerts and notifications

Alerts show at the top of the Overview: stopped or crashed bots (a bot you stopped yourself, by emergency stop or the protection is no alert; one that stopped itself is), a lost broker connection, a bot that gives no sign of life although its market is open (only for bots that log one, see [Sign of life](#sign-of-life), where you can also switch it off per instance), a bot that still runs although it was stopped, what log rules and the restart of silent bots did or left alone, accounts that cannot be reached, challenge limits, an open risk higher than what is left until a loss limit (see [Open risk](#open-risk)), an account without a trade for too long, a breached or passed challenge, the protection having acted, attribution problems, a holiday calendar in use without days for the coming year, and a server clock that is off. The clock icon in the header shows whether the server time is right: green up to 1 s off, yellow up to 2 s, red beyond (then also an alert), a question mark when it could not be checked lately; the tooltip says how far off it is. With `ALERT_WEBHOOK_URL` and `DAILY_SUMMARY_TIME` you also get one summary a day, a block per account (balance and equity, today's P&L, positions and instances, the challenge with one rule per line). With `ALERT_WEBHOOK_URL` and `HEARTBEAT_URL` they also reach you without the dashboard open, e.g. on Telegram ([CONFIGURATION.md](CONFIGURATION.md#notifications)). A lost broker connection or an account the broker does not answer for (a failed login comes at once) reaches you only once it lasted 3 minutes, or 30 minutes while the market is closed (brokers do their maintenance then); short drops stay on the dashboard. "Resolved" follows once an alert stayed away 2 minutes.

## 12. API tokens and MCP

Admins find **API tokens** in the user menu. A token lets a script or an AI client use wickwatch without a login: send it as `Authorization: Bearer <token>`. Give it a name (what uses it), a role and a lifetime (1, 7, 30, 90 or 365 days, or never), and confirm with your password and, with 2FA on, a code. With `API_TOKENS_REQUIRE_2FA=on` only users with 2FA can create tokens. The token is shown once, right after it was created; copy it then. The list keeps only its first characters, who created it, when it expires and when it was last used. Delete a token to cut off whatever uses it.

A request with a token acts as the user who created it (the audit log shows that user and the token), with at most the token's role: a **viewer** token only reads, whatever its user may do. If the user is no admin any more, an admin token only reads too. A token cannot change passwords or 2FA, and cannot list, create or delete tokens. It needs no 2FA code and stays valid when you change your password; when you change it because it may have leaked, tick **Also delete my API tokens** in the dialog. With `ALERT_WEBHOOK_URL` set, every new token is reported there ([CONFIGURATION.md](CONFIGURATION.md#notifications)).

The same page shows the address of the **MCP endpoint** (`<your wickwatch>/mcp`): AI clients that speak the Model Context Protocol read accounts, instances, statistics, trades with their notes and tags, logs and alerts there, read-only, and a viewer token is enough. Setup, the tools and troubleshooting: [MCP.md](MCP.md).
