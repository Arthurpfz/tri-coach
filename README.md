# tri-coach

An AI triathlon coach I built for myself. It grades every workout I do, plans my next week every Sunday, keeps the paces on my watch up to date, and talks to me on Telegram. It runs on my own server and has been coaching me towards an Ironman since early 2026.

I'm sharing the source because it shows what n8n, Claude and a few APIs can do for one person.

```
 watch / bike computer / trainer
              │  direct upload
              ▼
       Intervals.icu ─────────┐
                              ▼
 COROS (watch) ◄────►  n8n workflows  ◄────►  tricoach-db (SQLite REST API)
                         │        ▲
                         ▼        │
                       Claude     │
                         │        │
                         ▼        │
                 Telegram bot + Mini App
```

## What it does

**Every evening, 20:10.** Pulls the day's activities from Intervals.icu, checks sleep and recovery, and asks Claude to grade the session. The answer is short enough for one Telegram screen:

```
🚴 Ride · 90min · 38.5km · 152bpm · TSS 78
Grade: A — Clean Z2 with disciplined cadence

• Power 245W avg / 258W NP / VI 1.05 — textbook steady pacing
• Cadence held 90-94rpm with <3% variation across 90min
• Limiter: last 20min saw 8W power drop while HR held — glycogen depletion likely

Tomorrow: Easy spin 45min Z2 or rest
Watch: Late-ride power decay vs fueling
```

**Every Sunday, 20:45.** Writes next week's plan from the time left to the race, last week's sessions, the fitness trend, recovery and my own constraints. Sessions are a pool to pick from, labelled `KEY`, `OPTIONAL (Easy)` or `OPTIONAL (Intensity)`, so I always know what I can skip.

**Before each plan.** Syncs with my COROS watch: reads my current threshold pace and updates the target paces of the saved run workouts. When I run one of them, each rep is compared with its target.

**First Sunday of the month.** A review of the last eight weeks: volume, fitness, grades, and one thing to focus on next.

**Every morning, 07:45.** Picks up sessions that synced late, so nothing goes unanalysed.

**On the side.** [`bikefit/`](bikefit/) measures my aero position from a phone video on the trainer: joint angles per pedal stroke, and what moving the arm pads or saddle would change.

### Telegram commands

| Command | What it does |
|---|---|
| `/training` | This week's plan |
| `/program` | Write next week's plan now |
| `/nextweek <note>` | Plan around something, e.g. "travelling, outdoor runs only" |
| `/progress` | Last 28 days against the 28 before, per sport |
| `/strikes` | Hours so far this week, per sport |
| `/goals`, `/principles` | Race targets and training rules |
| `/refresh` | Catch up on sessions from the last 7 days |
| `!<text>` | Leave feedback on the last session |

Each analysis also has a button that explains the session in plain English and suggests drills.

There is a read-only Mini App too, opened from the bot's menu: goals, calendar, and a page per session with splits, charts and the coach's feedback.

## Stack

| Layer | Tech |
|---|---|
| Orchestration | [n8n](https://n8n.io), self-hosted |
| LLM | Claude via [OpenRouter](https://openrouter.ai): Opus 5.5 for the daily analysis, Sonnet 5.5 for the weekly plan |
| Training data | [Intervals.icu](https://intervals.icu) API |
| Watch | COROS, through its official MCP server |
| Storage | Express + SQLite in Docker (`db/`) |
| Interface | Telegram bot, plus a Mini App on Netlify |

## Repo layout

```
workflow-daily-checkin.json      n8n export: daily analysis
workflow-sunday-planner.json     n8n export: weekly plan
workflow-monthly-review.json     n8n export: monthly review
workflow-backfill.json           n8n export: catch-up for late sessions
workflow-feedback-handler.json   n8n export: Telegram commands
app/                             Telegram Mini App (page + API code)
coros/                           watch sync and rep check (Python)
db/                              SQLite REST API
bikefit/                         aero position from a phone video (Python, runs locally)
```

## Design decisions

- **Grade the session, not the obedience.** The grade is about how well the workout was executed for my fitness. Doing something other than the plan is never a fault.
- **Constraints win.** Rules like "no hard day before a key session" are in the prompt, not left for the model to remember.
- **Compute what can be computed.** Training phase, weekly volume and fitness trend are worked out in code. Claude gets the numbers and does the judging and writing.
- **Safe to run twice.** Sessions that already have an analysis are skipped, so a re-run never sends duplicates.
- **One home for the data.** Profile, plans and sessions live in the database. The workflows keep no state of their own.

**Why Intervals.icu and not Strava?** Intervals.icu works out normalised power, cardiac drift, time in zone and training load from the same files. One catch: its API doesn't return activities that came in through Strava, so devices have to upload to it directly.

**Why SQLite?** One athlete, one writer. It started on Airtable at $30 a month and moved to a small API on a server I already had. The first version is published on its own as [tricoach-db](https://github.com/Arthurpfz/tricoach-db); `db/` here is the current one.

## Running it yourself

This is my own coach, not a packaged product. The workflow files import into any n8n instance, but you need your own Intervals.icu account, OpenRouter key and Telegram bot, and you'd have to adapt the prompts to your fitness and goals.

The story behind it: [The coach that watches the data](https://arthurpfz.com/archive/the-coach-that-watches-the-data/).

## License

MIT.
