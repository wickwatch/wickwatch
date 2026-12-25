# Holiday calendars

One JSON file per exchange. At every start wickwatch takes them over into its database, where schedules use them and users can change them; what a user changed, added or removed stays when a file brings new days. Your own files work too: set `HOLIDAY_CALENDARS_DIR` to a directory with them and copies of the included ones (it replaces this directory). For a single calendar, creating it on the **Holiday calendars** page (or importing an `.ics` file there) is easier.

| Field | Meaning |
| --- | --- |
| `id` | Unique, lowercase letters, digits and `-`; never change it, it ties the file to the calendar in the database |
| `name` | Shown in the dashboard, the same in every language |
| `source`, `asOf` | Link to the exchange's official calendar and the date it was checked |
| `days[].day` | `YYYY-MM-DD`, weekdays only, each day once |
| `days[].name` | Name per language: `{ "en": "…", "de": "…" }` |
| `days[].early` | `true` when the exchange opens but closes early; omit when it stays closed |

Days come from the exchange's **official calendar**, only for years it has published. Before a year begins without days in a calendar that is in use, the dashboard shows an alert: add the new year here (and raise `asOf`). CFD brokers keep their own hours, which often differ from the exchange's.

`us-cfd.json` is the exception: it is for CFDs on gold and US indices, which follow the futures market. Its days are those of the NYSE's published calendar. On most of them these CFDs trade until around midday New York time, so these days are marked `early`; only New Year's Day, Good Friday and Christmas Day count as closed. Brokers differ in details (some trade indices for a few hours on Good Friday).
