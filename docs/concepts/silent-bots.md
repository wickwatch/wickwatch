# Silent bots: alert and restart

Status: built. The restart is off by default; switch it on per instance after about two weeks without false alerts.

## Problem

After a dropped and restored broker connection a bot can stop working without any sign: the container runs, the log says "connection restored", no error follows, but the bot no longer does anything. Seen once in practice: the bot missed its trade five hours later, and wickwatch had nothing to report. The status, the lost connection and thrown errors are all watched; the absence of life is not.

## What exists

| Need | Already there |
| --- | --- |
| A bot that notices it itself and writes a line | **Log rules**: restart or stop on a matching line, with recovery pattern, cooldown, daily limit, "only without an open position", alert and audit log |
| Per-instance choice | Instances can opt out of the log rules of their algo |
| Market open or closed | `marketState`, weekly sessions without holidays |
| Holidays, weekends | Schedules pause the instance |
| Sending alerts | Alerts of the overview, posted to `ALERT_WEBHOOK_URL` |

So only one thing is missing: **reacting to a line that does not come.** A bot that hangs completely cannot write the line a log rule waits for.

## Sign of life

New optional line in the [bot contract](../BOT-CONTRACT.md), in the form of `WW-SETUP`:

```
WW-ALIVE {"label":"alpha-ger40-a","every":900,"bar":"2026-12-24T07:45:00Z"}
```

- `every` (required): the longest time in seconds between two lines while the market is open. The bot knows its timeframe, so nobody has to configure a time limit.
- `label`, `bar`: for people reading the log; wickwatch does not use them.
- Written once at the start and then **from the event the bot trades on** (a new bar), not from a timer: a timer can go on while bars no longer arrive.

A bot that never wrote the line is not watched. Third-party bots stay as they are.

## When an instance counts as silent

All of these hold:

1. It runs, is not paused and its broker connection does not count as lost (that has its own alert).
2. It wrote `WW-ALIVE` since its start.
3. The market of its symbol is open by the weekly sessions. Without known sessions: never silent.
4. Since the last sign of life, more than **2 × `every` + 5 minutes** passed, counting only time with the market open and the connection up, added up across sessions and reconnects. For `every` = 900 that is 35 minutes. After an opening the market must also have been open for 5 minutes, so the first bar can arrive.

It ends with the next `WW-ALIVE` or a new start, and also while the market is closed or the connection is lost: a bot that stays silent raises the alert again afterwards.

## Reaction, per instance

| Setting | Effect |
| --- | --- |
| Off | nothing |
| **Alert** (default) | new alert `instance_silent`, level error, with the time of the last sign of life |
| Alert and restart | additionally restarts the instance |

The setting sits on the instance's Configuration tab, next to the log rules.

Limits of the restart, with the same meaning as for log rules:

- at most **2 per day** and instance, at least 60 minutes apart; after that only the alert;
- **with an open position only if allowed** (own checkbox, off by default): some bots close their position when they stop, others take it over. If the positions cannot be read, no restart;
- every restart is in the audit log and raises an alert, also when it helped, so the cause does not go unnoticed.

Pending orders: a bot that cancels the opposite order itself (OCO) cannot do so while it restarts. The setting's hint says so; wickwatch does not check it.

## Limits

- Holidays are not in the weekly sessions. Without a schedule for them there are false alerts, and at most two needless restarts a day.
- A restart begins a new log: a bot that hangs again before its first `WW-ALIVE` line is not watched any more. The alert about the restart stays up for a while and is the hint to look.
- A bot stopped during its automatic restart, e.g. by the emergency stop, is stopped again afterwards. If that fails, wickwatch tries again every 15 seconds, but only the server log says so, and a restart of wickwatch ends the attempts.
- A position that belongs to no instance does not count as the bot's, so it does not hold a restart back.
- At most 100 lost connections are kept per sign of life; later ones count as silence.
- It shows that bars arrive and the bot reacts to them, not that it trades correctly.
- If wickwatch itself is down, nothing is reported; that is what `HEARTBEAT_URL` is for.

## Where it goes

- Step 1: `packages/core/src/alive-log.ts` (line, silence rule, alert), `LogTracker` (last sign of life per instance).
- Step 2: `LogRules` restarts silent instances too, with the same cooldown, daily limit, open position check and audit. One service does both, one after the other, and each counts the other's restarts towards its cooldown, so a bot is not restarted twice in a row. A log rule that stops an instance is not held back, and nothing restarts the instance while such a rule waits for the open positions.
- Database: one migration, `on_silence` and `on_silence_with_position` on `instances`.
- Web: the setting.

Tests: silent through a daily break, weekend, lost connection, pause, restart of wickwatch, slow timeframe, limits of the restart.

## Steps

1. Sign of life and alert. Run it for two weeks and look for false alerts.
2. Restart as an option per instance.

## Open

- Are two restarts a day enough?
- Should `instance_silent` have a grace period of its own for the webhook, or is the rule above enough?
