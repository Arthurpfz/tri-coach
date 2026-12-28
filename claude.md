# Tri Coach - AI-Powered Triathlon Coaching System

## Project Overview

This is an **automated triathlon coaching system** that creates personalized weekly training plans and provides daily performance feedback by analyzing Strava activities against planned workouts.

**Status:** Production (Active)
**Author:** Arthur Pfalzgraf
**Primary Athlete:** Arthur Pfalzgraf

---

## System Architecture

### Tech Stack

- **N8N Cloud**: Workflow automation platform (https://n8n.arthurpfz.com)
- **Tricoach DB**: Self-hosted SQLite REST API at https://coach-db.arthurpfz.com
  - Code: `./db/` — Node 20 + Express + `better-sqlite3`
  - Deployed: `/data/tricoach-db/` on Hostinger VPS (IP in `.env` as `VPS_IP`)
  - Auth: `X-API-Key` header (n8n credential ID `6GNzKYNE1JAz77RL`)
- **Intervals.icu**: Primary training data source (full FIT metrics)
- **Strava API**: Legacy fallback, OAuth tokens still stored for compatibility
- **Claude AI**: Coaching intelligence (via OpenRouter)
  - Models: Claude Opus 5.5 (daily check-in), Claude Sonnet 5.5 (Sunday Planner), Claude Sonnet 5 (Backfill, Feedback), Claude Opus 4.8 (Monthly Review)
- **Telegram**: Communication channel (Chat ID stored in `.env` as `TELEGRAM_CHAT_ID`)

### Data Flow

```
Sunday 8:45 PM → Generate Weekly Plan → POST /weekly-plans → Send to Telegram (after daily recap + stats)
Daily 8:10 PM → GET /athletes → GET /weekly-plans → Intervals.icu → AI Analysis
              → PUT /athletes/:id (last_coaching_date) → Telegram feedback
```

---

## Active Workflows

### 0. Coach Tri - Error Handler
- **ID:** psyVgPiGJoO5QOa4
- **Type:** Error Trigger workflow
- **Status:** ✅ Active
- **Purpose:** Catches failures from all Coach Tri workflows, sends Telegram alert with workflow name, failing node, and error message
- **Wired to:** All Coach Tri workflows via `settings.errorWorkflow` (Daily Checkin ICU, Sunday Planner, Weekly Stats, Backfill, Feedback Handler)
- **Note:** Only fires on automated (scheduled) runs, NOT manual executions — by n8n design

### 1. ~~Coach Tri - Daily Checkin (Strava - LEGACY)~~ — DELETED 2026-06-06
- Workflow `Q2KE0XGsc8NWLY8V` deleted. Intervals.icu (1b) is the sole daily check-in.
- Reason: Strava's new Developer Program (effective 2026-06-30) requires a Strava subscription for Standard Tier API access, and the workflow hadn't been the analysis source since Jan 2026. See [feedback_strava_deprecation.md](../../../.claude/projects/-Users-arthurpfalzgraf-Desktop-Projects-TRI-COACH/memory/feedback_strava_deprecation.md).
- DB columns (`strava_access_token`, `strava_refresh_token`, `strava_id`, `sessions.source='strava'`) left in place — dormant, no migration needed.

### 1b. Coach Tri - Daily Checkin (Intervals.icu) ⭐
- **ID:** hrSGUqoAwkWQ4gKl
- **URL:** https://n8n.arthurpfz.com/workflow/hrSGUqoAwkWQ4gKl
- **Schedule:** Daily at 20:10 (Europe/Berlin)
- **Purpose:** Advanced technical analysis with full FIT file data
- **Status:** ✅ Active and Tested (2026-01-25)
- **AI Model:** Claude Opus 5.5 (OpenRouter `anthropic/claude-opus-5.5`, since 2026-11-07; node renamed `Claude Opus 5.5`)

**Idempotency & error handling (added 2026-04-18):**
- `Already Coached Today?` gate short-circuits if `Last Coaching Date` == today
- `Update Coaching Date` writes today's date immediately after gate passes (before `Get Activities`) — covers rest days and survives downstream failures
- `errorWorkflow` → `psyVgPiGJoO5QOa4` for Telegram alerts on failure
- `Get Activities` URL uses `$('Loop Over Users').item.json['Intervals.icu Athlete ID']` (survives node reordering)

**Session persistence + analysis store (added 2026-04-25):**
- `Filter Activities` (drops `source == 'ZEPP'`) sits between `Get Activities` and the loop — armband recordings are excluded entirely (they overlap with COROS/WAHOO recordings of the same effort, producing duplicate analyses)
- `Save Session` (POST `/sessions`) upserts the activity into the `sessions` table on `(athlete_id, intervals_id)` — full FIT payload across ~45 columns + `raw_json`
- `Save Analysis` (PATCH `/sessions/:id`) writes Claude's coaching output into `analysis` + `analyzed_at` after the LLM runs, before Telegram
- Rest-day branch: `Check Activities Exist → false → Send Rest-Day Telegram` ("🛌 No activity logged today...")
- Telegram output rewritten as plain-text bulleted format (sport emoji header · Grade · 3 bullets · Tomorrow · Watch) — no markdown, ~6 lines, fits one Telegram screen

**Readiness + auto test detection (added 2026-07-12, in Daily Checkin AND Backfill — nodes byte-identical):**
- `Get Wellness` (ICU `/wellness`, 7-day window ending on the session date, `fullResponse+neverError` so the array response stays one item) → `Build Readiness` (Code, per-item) builds `readinessLine` — `Sleep 6h48 (score 68) · HRV 55 (7d avg 88) · RHR 58 (7d avg 63)` — consumed by the prompt's `=== READINESS ===` block. Rule: readiness colors tone + the Tomorrow line ONLY, never the grade.
- `=== TEST DETECTION ===` prompt section: unambiguous fitness tests (400m swim TT → CSS = time/4; 20min max bike → FTP = 0.95×power; all-out 5K → run threshold) emit `detected_test` in the output JSON (`{"kind","value","evidence"}`, null when in doubt). `Parse Grade` extracts it → `Has Test? → Apply Test Update (Code) → Update Athlete Profile (PUT /athletes/:id) → Send Test Update` Telegram (`📈 FTP updated 261 → 268W (…)`). Apply Test Update regex-replaces the value everywhere it appears across the four free-text athlete fields (`fitness_profile`, `goal`, `constraints`, `health_status`) — patterns tested against live field text; percentages ("88-94% FTP") and race targets ("1:58/100m") are not touched.
- **Data Source:** Intervals.icu API (full FIT file metrics + time-series streams)
- **Credential ID:** ms91wbaCvecB3tqQ (HTTP Basic Auth)

**IMPORTANT - Data Source Requirements:**
- Activities must come from **direct device uploads** to Intervals.icu
- Supported: COROS, Wahoo, Garmin (direct), Zwift (direct connection), Croissant Ride (API upload, `VirtualRide`, see `../croissant-ride/CLAUDE.md`)
- **Strava must be disconnected** from Intervals.icu
- Reason: Intervals.icu API blocks access to Strava-sourced activities
- Activities uploaded via Strava will not be analyzed by this workflow

**Workflow Flow:**
1. Fetch all users from Tricoach DB (`GET /athletes`)
2. Loop through each user
3. Fetch today's activities from Intervals.icu API using athlete ID
4. Check if activities exist (type validation enabled)
5. Loop through activities
6. Fetch detailed activity data with full FIT metrics:
   - Power (avg, normalized, VI, max)
   - Heart rate (avg, max, LTHR, zone distribution)
   - Cadence (consistency analysis)
   - Pace/speed metrics
   - Training load (TSS, IF, TRIMP)
   - Interval structure (auto-detected)
   - Available streams (time-series data)
7. Calculate current week's Monday date
8. Fetch weekly plan from Tricoach DB (`GET /weekly-plans?athlete_id=&week_start_date=`)
9. Send comprehensive data to Claude Sonnet 4.6 with rigorous analysis framework
10. Claude performs technical analysis (post-2026-05-10):
    - **Session quality grading** (A/B/C/F vs fitness profile — NOT plan adherence)
    - Power analysis (VI, decoupling, pacing strategy)
    - Cardiovascular analysis (cardiac drift, efficiency factor, HR zones)
    - Cadence assessment (consistency, sport-specific appropriateness)
    - Interval quality (structure, consistency across reps)
    - Training phase context and progression
    - Specific coaching points with exact metrics
    - Plan-matching (`plan_session_id`) for tracking only — does NOT influence grade or wording
11. Send Telegram-native bulleted message via Telegram

**Output Style (post-2026-05-10):**
- Format: sport emoji header · Grade line · 3 bullets · Tomorrow · Watch (~6-8 lines)
- Plain text, no markdown, literal • bullets
- **Grade = session quality vs fitness profile, NOT plan adherence** (see [feedback_no_plan_grading.md](../../../../.claude/projects/-Users-arthurpfalzgraf-Desktop-Projects-TRI-COACH/memory/feedback_no_plan_grading.md))
- Plan is indicative — never use "⚠️ Off-plan" prefix; never scold deviation
- Mention plan only if it adds genuine context (e.g. "swapped today's swim for a ride — fine"); default to silence about it
- Rigorous, descriptive, data-driven; no fluff, no moralizing, no generic praise

**Grade rubric:**
- A — Clean execution: zones held, pacing controlled, cadence in target, no major flags
- B — Solid with one notable flag (mild drift, minor zone leak, slightly off cadence)
- C — Significant issues (poor pacing, big zone leaks, mechanical inefficiency)
- F — Broken session (abandoned, injury risk, severe overreach, data corruption)

**Example Feedback:**
```
🚴 Ride · 90min · 38.5km · 152bpm · TSS 78
Grade: A — Clean Z2 with disciplined cadence

• Power 245W avg / 258W NP / VI 1.05 — textbook steady pacing
• Cadence held 90-94rpm with <3% variation across 90min
• Limiter: last 20min saw 8W power drop while HR held — glycogen depletion likely

Tomorrow: Easy spin 45min Z2 or rest
Watch: Late-ride power decay vs fueling
```

### 1d. Coach Tri - Weekly Stats
- **ID:** 2W0SIHwzyAWJW62Q
- **URL:** https://n8n.arthurpfz.com/workflow/2W0SIHwzyAWJW62Q
- **Schedule:** Daily at 20:30 (Europe/Berlin)
- **Purpose:** Send a single Telegram with cumulative weekly volume — total hours (one 🔥 per hour) + per-sport breakdown
- **Status:** ✅ Active (deployed 2026-04-25)
- **Flow:** Schedule Trigger → Calculate Monday → GET `/sessions?athlete_id=1&date_from=<monday>` → Code (aggregate by sport) → Send Telegram
- **Output format:**
  ```
  📊 Week to date
  🔥🔥🔥🔥 4:26h total

  🏃 Run · 1:08
  🏊 Swim · 1:20
  🚴 Ride · 0:00
  💪 Workout · 1:58
  ```
- **Volume nudge (added 2026-06-06):** `Format Stats` appends a day-aware nudge toward the 6–8h goal. From midweek on (dow ≥ 3), if logged hours are <70% of the prorated pace to the 6h floor, it adds `⚡ Xh to go for your 6h floor — N days left.`; once ≥6h it switches to `✅ 6h goal hit — push toward 8h…`. Mon/Tue or on-pace → no nudge. Uses the fixed 6–8h band (not the planner's ramped target).
- **Run cadence trend — REMOVED 2026-07-16** (added 2026-07-12): the `🦵 Run cadence` line was redundant once `/progress` (2026-07-14) reported cadence with proper 28d-vs-28d context; per-run cadence coaching happens in the daily analysis. Session fetch reverted from 56d back to the running week (`date_from = startOf('week')`). Cadence trend now lives in `/progress` + Monthly Review only. Same removal in `/strikes` (`Format Strikes`). Reminder for those consumers: **`avg_cadence` is stored as half-spm for runs — always ×2** (bike rpm is true as-is).
- **Wired to** `errorWorkflow` (`psyVgPiGJoO5QOa4`)

### 1e. Coach Tri - Backfill (/refresh) ⭐
- **ID:** rHIyZMIJNAOqZvM2
- **Trigger:** Execute Workflow Trigger — invoked from Feedback Handler when user sends `/refresh` on CroissantTri bot
- **Purpose:** Manual catch-up for late-uploaded activities (e.g. bike computer didn't sync to Intervals.icu in time)
- **Status:** ✅ Active (deployed 2026-05-01)
- **AI Model:** Claude Sonnet 5 (same prompt as Daily Checkin)

**Flow:**
1. Send "🔄 Catching up last 7 days…" ack to chat
2. Fetch athletes → loop over users (splitInBatches v3, outer only)
3. `GET /athlete/:id/activities?oldest=today-7&newest=today` from Intervals.icu
4. Filter `source == 'ZEPP'` (drops armband duplicates)
5. **Per-item natural cascade** (no inner splitInBatches — see "Triplet bug" below):
   - Get Activity Details (per item)
   - Save Session — `POST /sessions` returns `{id, analyzed_at}`
   - **Already Analyzed?** IF gate on `analyzed_at` is empty → run analysis; else skip silently
6. Calculate Monday (of activity's start_date_local, not today — gets the right week's plan)
7. Search Plan → … → Get Wellness → Build Readiness → Hardcore Analysis → Parse Grade → Save Analysis (PATCH) → Send Telegram (with 📅 date prefix); `Has Test?` branch off Parse Grade for auto profile updates (see 1b)
8. After Backfill returns to Feedback Handler → "✅ Refresh complete." sent reliably whether 0 or N analyses ran

**Idempotency guarantee:** spamming `/refresh` is safe. Already-analyzed sessions short-circuit at the `analyzed_at` gate. The only side effect of a re-run is a fresh Save Session upsert that preserves `analysis`/`analyzed_at`/`grade`/`rpe`/`notes`/`user_feedback*` (see `PRESERVE_ON_UPSERT` in `db/server.js`).

**Triplet bug (avoided):** initial design used a nested splitInBatches v3 for activities. With >1 activity, the loop-back wiring (`out1 → Get Activities`) accumulated items across cycles and dumped all duplicates at once, producing N×N analyses. Fixed by removing the inner loop entirely and relying on n8n's natural per-item cascade. Daily Checkin doesn't hit this because it almost always has 1 activity per day.

**Wired to:** Feedback Handler (`gAnJ0r3x0sFxqWxY`) routes `/refresh` here via Execute Workflow node. Error workflow `psyVgPiGJoO5QOa4`. Also invoked nightly by 1g (Nightly Reconciliation) with `{silent: true}`.

**Silent mode (added 2026-07-12):** `Silent Mode?` IF gate between `When Called` and `Send Ack` — when the caller passes `silent: true`, the "🔄 Catching up…" ack is skipped and flow goes straight to `Search Users`. Per-session analysis Telegrams still send (chat IDs fall back to Arthur's chat). `/refresh` via Feedback Handler passes no `silent` flag → ack behaves as before.

### 1g. Coach Tri - Nightly Reconciliation ⭐
- **ID:** Lo3H8B1TRbkSE2ZM
- **Schedule:** Daily at 07:45 (Europe/Berlin)
- **Purpose:** Automates `/refresh` — catches late device syncs and multi-session days that the 20:10 Daily Checkin misses (root cause of the recurring "you didn't record my swim / open water" reports; see vault `wiki/outputs/skill-audit-2026-07.md`)
- **Flow:** Schedule Trigger → Set Silent (`{silent: true}`) → Execute Workflow → Backfill (1e). Nothing missed = zero messages; missed sessions arrive as normal 📅-prefixed analyses next morning.
- **Status:** ✅ Active (deployed 2026-07-12)
- Error workflow `psyVgPiGJoO5QOa4`.

### 1f. Coach Tri - Feedback Handler (command router)
- **ID:** gAnJ0r3x0sFxqWxY
- **Trigger:** Telegram Trigger on CroissantTri bot (cred `9IpAp35yJmIQJpeA`) — listens to all messages
- **Purpose:** Single Telegram webhook acting as a command router. Inline branches for stateless commands; sub-workflow call for the heavy `/refresh` flow.
- **Status:** ✅ Active
- **Routing chain:** Is Callback? (🎓 explain button taps — auth built into the gate) → Check Auth (chat_id allowlist) → Is /program? → Is /refresh? → Is /strikes? → Is /training? → Is /progress? → Is Feedback? → drop
- **Trigger updates:** `["message", "callback_query"]` (since 2026-07-16 — changing this list requires a deactivate/activate cycle so n8n re-registers the Telegram webhook with the new `allowed_updates`)

**Commands:**
| Command | Branch | What it does |
|---|---|---|
| `/program` | Ack Program → Call Planner (sub-workflow `lUcAtn2oxCPkNkJ1`) → Program Done | On-demand Sunday Planner run. Acks immediately, fires Sunday Planner via its `When Called` Execute Workflow Trigger; planner sends the plan itself, then "✅ Plan delivered." |
| `/nextweek <note>` | Is /nextweek? → Prep Week Note → Save Week Note (SSH) → Get Week Plan → Week Note Reply → Send Week Note → Replan? → Call Planner | One-off note for the week starting next Monday (travel, kit, time: "in NY all week, outdoor runs only"), saved to `/opt/workbench/tricoach/week-notes/<monday>.txt` (base64 into the SSH command, so no shell injection). The Sunday Planner reads it and it wins over every rule. If that week is already planned (Sunday after 20:45), it re-plans right away. `/nextweek` alone shows the note, `/nextweek clear` removes it. Added 2026-12-01 |
| `/refresh` | Call Backfill (sub-workflow `rHIyZMIJNAOqZvM2`) → Refresh Done | Last 7 days, idempotent re-analysis of unanalyzed sessions |
| `/strikes` | Get Strikes Sessions → Format Strikes → Send Strikes | Same Code aggregation as Weekly Stats workflow (`2W0SIHwzyAWJW62Q`) — 🔥 per hour + per-sport breakdown for the running week (🦵 cadence line removed 2026-07-16 — lives in `/progress`) |
| `/training` | Get Training Plan → Format Training → Send Training | `GET /weekly-plans?athlete_id=1&week_start_date=<this Monday>` then formats sessions JSON as Telegram message |
| `/progress` | Get Progress Wellness (ICU) → Get Progress Sessions → Format Progress → Progress Verdict (Sonnet 4.6) → Send Progress | 56d fetch → per-discipline scoreboard, last 28d vs prior 28d (duration-weighted): 🚴 EF **Z2-only** (IF≤70, non-Wed — Rapha excluded) + decoupling on **long steady** rides (≥90min non-Wed); 🏃 pace (all) + Speed@HR **Z2-only** (avg_hr≤150) + cadence; 🏊/🌊 Pool + OW split — pace, DPS (m/cycle), SWOLF (pool, lengths derived from `pool_length_m`); 🏁 Durability (longest ride/run vs **current target race** demand — Lion L 86km/19.5km since 2026-09-26; swap back to 90km/21km at the May 2027 Erkner handoff); 💤 Sleep/HRV/RHR (ICU wellness 28d avgs); 💪 CTL. Subset filters show own counts (`1v2`); zero-match → "none this block". One-line 🧠 LLM verdict. Added 2026-07-14, v2 same day |
| `/goals`, `/principles` | Is /goals or /principles? → Read Principles Page (SSH `cat` of `vault/wiki/triathlon-principles.md`) → Format Page → Send Page | Plain-text render of the athlete's principles page: `/goals` = sections 1–2 (per-race split budgets + checkpoints), `/principles` = sections 3–6 (constraints, training, fuel/recovery, race day). Tables flattened to bullets, chunked under Telegram's 4096-char cap. No LLM. Added 2026-11-28 |
| `!<text>` | Save Feedback flow | Saves user feedback against the latest session (existing flow) |
| 🎓 button tap | Is Callback? → Answer Callback → Get Explain Session (`GET /sessions/:id`) → Get Explain Athlete → Build Explain Prompt → Session Found? → Explain Coach (Sonnet 4.6) → Send Explanation | Every analysis Telegram (Daily Checkin + Backfill) carries an inline `🎓 Explain & drills` button (`callback_data: explain:<session_id>`). Tap → plain-English explanation of that session + 3-5 targeted drills, replied to the tapped message. English only. Added 2026-07-16 |

- **Note:** This bot has the only active Telegram webhook on CroissantTri — adding more triggers on the same bot would conflict (Telegram allows 1 webhook per bot). Add new commands by extending this workflow's IF chain, not by creating new trigger workflows.
- **Command menu (added 2026-07-12):** the 5 slash commands are registered with Telegram via BotFather `/setcommands` (done manually — the bot token lives only in the n8n cloud credential, so it can't be automated from here). When adding/renaming a command, update BotFather too or the menu goes stale. `!feedback` is not a slash command and can't be listed.
- **Lessons baked into this design (from /refresh build, 2026-05-01):**
  - Avoid nested `splitInBatches` v3 — its loop-back wiring accumulates items across cycles when there are >1 inputs (the "triplet bug"). Use n8n's natural per-item cascade for inner iteration.
  - When using Execute Workflow + a follow-up Telegram message, set `alwaysOutputData: true` on the call node so the follow-up fires reliably even when the sub-workflow processed 0 items.
  - All Telegram replies should reference `$('Telegram Trigger').item.json.message.chat.id.toString()` for chat_id (not `$json.chat_id`), so they fire to the user who sent the command.

### 2. Coach Tri - Sunday Planner
- **ID:** lUcAtn2oxCPkNkJ1
- **Schedule:** Weekly on Sunday at 20:45 (Europe/Berlin) — intentionally after the 20:10 daily recap + 20:30 stats so the plan lands last; also on-demand via `/program` (Feedback Handler → `When Called` Execute Workflow Trigger)
- **Purpose:** Generate personalized weekly training plan for next week
- **Status:** ✅ Active
- **AI Model:** Claude Sonnet 5.5 (OpenRouter `anthropic/claude-sonnet-5.5`, since 2026-11-07). `Parse Json` strips trailing commas before `JSON.parse`.

**Flow (live — Tricoach DB HTTP nodes, NOT the old Airtable export):**
1. `Search records` — `GET /athletes/1`
2. `Get Last Week Sessions` — `GET /sessions` for the last 4 weeks (`has_analysis=1`; CTL trend window — the running-week subset is the "last week" summary)
3. `Get Last Week Plan` — `GET /weekly-plans` for the running week (adherence comparison; `alwaysOutputData` so a missing plan doesn't kill the run)
4. `Get Wellness Week` (added 2026-07-12) — ICU `/wellness`, last 14 days (`alwaysOutputData`; array splits into ~14 items, fine since the next node runs once for all items)
5. `Build Prompt Context` (Code) — merges athlete + builds `lastWeekSummary`, `adherenceSummary` (planned blocks vs done — matched by `plan_session_id`, sport fallback for unmatched), `ctlLine` (CTL now vs ~4wk ago with direction), `wellnessLine` (avg sleep + HRV last 7d vs prior 7d + RHR), `racePrep` (empty until W≤2 — see race-week module below), AND computes **live periodization**: `weeks_to_race` from `Race Date`, derived `phase` (Base/Build/Peak/Taper/Race Week) and `weekly_hours_target` (ramps 6→8h, holds, then tapers). Overrides the stale static `Training Phase`.
6. `Basic LLM Chain` — Claude generates the plan from the athlete's DB `Goal`/`Training Principles`/`Constraints` + computed phase/volume + adherence + fitness trend + recovery
7. `Parse Json` (Set) → `Build Plan Telegram` (Code, appends `📈 CTL …` trend line + `🏁 Race plan` section when present) + `Create a record` (`POST /weekly-plans`)
8. `Send a text message` — Telegram

**Wired to** `errorWorkflow` (`psyVgPiGJoO5QOa4`) since 2026-07-12 (was the only Coach Tri workflow without it).

**Session schema (flex-pool, post-2026-06-06):** plan is a `sessions[]` array, each `{id, label, sport, duration_min, pinned_day, description}`. `pinned_day` is set ONLY when a constraint requires that day — currently **only the Wednesday Rapha ride**; everything else is `pinned_day: null`, a pickable pool. Telegram renders "📌 Pinned" + "🟦 Flex pool". No REST entries — rest = unused blocks.
**Labels:** KEY, OPTIONAL (Easy), OPTIONAL (Intensity).

**Planning intelligence (where each fact lives — "one home per fact"):**
- **Volume target** — computed in `Build Prompt Context`, enforced as a HARD rule in the prompt (sum of `duration_min` ≈ `weekly_hours_target` ±30min). Ramp 6→8h: Base weeks 6.0–7.5h, Build/Peak 8h, Taper 6.5→5h, Race Week 3.5h.
- **Periodization** — auto from `weeks_to_race` (no manual phase bumping); the DB `Training Phase` field is now vestigial/overridden.
- **Coaching rules** — live in the **DB athlete fields**, not the prompt: polarized 80/20, weekly bricks from Build, run cadence 175–180 spm, swim-as-priority, CSS descent (`Training Principles`); race targets + course implications (`Goal`); flex-pool scheduling + resource caps (`Constraints`).
- **Last-week adaptation** — Rule 7: C/F or low volume → trim; all A/B → hold/marginal increase; nothing logged → conservative. (One-week memory only, by design.)
- **Plan adherence (added 2026-06-10)** — Daily Checkin/Backfill persist `plan_session_id` on sessions (column + PATCH support added same day; the workflows had been sending it for weeks but the API silently dropped it). The planner compares the running week's plan blocks vs done sessions and feeds `adherenceSummary` to the prompt — Rule 7 extension: skipped KEY sessions (especially swim) carry over and are named in the focus line; repeated sport substitution → rebalance, not scold.
- **Fitness trend (added 2026-06-10)** — `ctlLine` from session `ctl` values (now vs ~4wk ago) goes to both the prompt (declining CTL → bias to consistency over intensity) and the Telegram message (`📈 CTL 18 (+0 vs 2wk ago — holding steady)`).
- **Recovery (added 2026-07-12)** — `wellnessLine` (Zepp sleep/HRV/RHR via ICU wellness) in the prompt; Rule 7 extension: avg sleep <6h or HRV declining week-over-week → cap intensity at max 1 intensity block, bias completable Z2.
- **Race-week module (added 2026-07-12)** — `racePrep` activates at `weeks_to_race ≤ 2`: W=2 → taper instructions (cut volume, race-pace touches, OW swims); W≤1 → race-week openers + a required extra output field `race_plan` (pacing from Goal targets + current FTP/CSS, transitions, nutrition, race-morning checklist) rendered as a `🏁 Race plan` Telegram section. Empty (verified) at W>2; W≤2 branch is logic-reviewed only — first real fire ~2026-08-30.

### 3. Coach Tri - Monthly Review
- **ID:** AA2oAY6ZPu5i1c7I
- **Schedule:** Sundays 19:30 (Europe/Berlin) with a `First Sunday?` gate (`$now.day <= 7`) — effectively first Sunday of each month; also on-demand via its `When Called` Execute Workflow Trigger (bypasses the gate)
- **Purpose:** Monthly zoom-out the daily/weekly messages don't give: 8-week volume table, CTL trajectory, run-cadence trend, grade distribution, swim frequency vs 2/wk, sleep/HRV month-over-month, per-discipline trajectory vs Erkner race targets, one focus for the next 4 weeks
- **Status:** ✅ Active (created 2026-07-12, verified live same day)
- **AI Model:** Claude Opus 4.8 (OpenRouter `anthropic/claude-opus-4.8`)
- **Flow:** Schedule Trigger → First Sunday? → `GET /athletes/1` → `GET /sessions` (56d, wrap=1) → `Get Wellness 8wk` (ICU, fullResponse) → `Build Review Context` (Code — aggregates everything into `reviewContext`) → LLM → Telegram (`📆 Monthly Review — <Month>`, plain text, ~12-16 lines)
- **Wired to** `errorWorkflow` (`psyVgPiGJoO5QOa4`)

---

## SQLite Schema (Tricoach DB)

See `./db/schema.sql` for the authoritative schema.

**Tables:** `athletes`, `weekly_plans`, `sessions` (reserved).

Columns are snake_case internally but the REST API response maps them to **Airtable-compatible field names** (e.g. `Name`, `Race Name`, `Training Phase`, `Monday`–`Sunday`). This lets existing n8n expressions (`$json['Training Phase']`, `$json['Monday']`, etc.) continue to work unchanged.

### API Endpoints

Base URL: `https://coach-db.arthurpfz.com`
Auth: `X-API-Key` header (stored in VPS `.env` and n8n credential `6GNzKYNE1JAz77RL`).

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | ping |
| GET | `/athletes` | list all (used by Daily Checkin loop) |
| GET | `/athletes/:id` | one athlete (used by Sunday Planner) |
| PUT | `/athletes/:id` | update fields (last_coaching_date, Strava tokens) |
| GET | `/weekly-plans?athlete_id=&week_start_date=` | Search Plan for a specific week |
| GET | `/weekly-plans/latest?athlete_id=` | most recent plan |
| POST | `/weekly-plans` | upsert plan (Sunday Planner create) |
| DELETE | `/weekly-plans/:id` | delete a plan row (added 2026-06-10) |
| GET | `/sessions?athlete_id=&limit=&date_from=&date_to=` | list sessions (`date_to` supported since 2026-06-10; `limit` clamped 1–1000) |
| GET | `/sessions/:id` | single session (added 2026-07-16 — used by the 🎓 Explain callback branch) |
| GET | `/races?athlete_id=&limit=` | list race results, newest first (added 2026-09-26) |
| GET | `/races/:id` | one race result |
| POST | `/races` | upsert race result on `(athlete_id, race_name, race_date)` |
| POST | `/sessions` | upsert session on `(athlete_id, intervals_id)`, returns `{id, analyzed_at}`, preserves LLM/user fields on re-upsert |
| PATCH | `/sessions/:id` | attach `analysis`, `analyzed_at`, `grade`, `plan_session_id`, `rpe`, `notes` (Daily Checkin Save Analysis) |

**`POST /sessions` upsert semantics (since 2026-05-01):**
The `PRESERVE_ON_UPSERT` set in `server.js` excludes `analysis`, `analyzed_at`, `grade`, `rpe`, `notes`, `user_feedback`, `user_feedback_at` from the `ON CONFLICT DO UPDATE` clause. Re-saving an existing activity refreshes the raw FIT metrics but does NOT clobber LLM analysis or user feedback. This is what makes `/refresh` idempotent — Backfill calls Save Session every time, but already-analyzed sessions retain `analyzed_at` and short-circuit downstream.

**Current athlete (id=1):** Arthur Pfalzgraf
- Intervals.icu Athlete ID: `i492254`
- Intervals.icu API Key: stored in `.env` as `INTERVALS_API_KEY` (and in n8n credential `ms91wbaCvecB3tqQ`)

### Migration

One-time migration from Airtable base `appw0Xd3T54okfaXa` lives at `./db/migrate.js`. Run on VPS with:

```bash
cd /data/tricoach-db
docker compose exec -e AIRTABLE_PAT=... tricoach-db node migrate.js
```

Initial migration (2026-04-22): 1 athlete + 16 weekly plans migrated cleanly.

### Relay Operations

Via CroissantRelayBot on Telegram or the webhook:
- `tricoach-db-status` — container state + last 20 log lines
- `tricoach-db-logs` — last 50 log lines
- `tricoach-db-restart` — `docker compose restart`

---

## Intervals.icu Integration

### API Configuration
- **Base URL:** https://intervals.icu/api/v1
- **Authentication:** HTTP Basic Auth
  - Username: `API_KEY` (literal string)
  - Password: User's personal API key
- **Credential ID:** ms91wbaCvecB3tqQ
- **API Endpoint Examples:**
  - Get Activities: `/athlete/{athleteId}/activities`
  - Get Activity Details: `/activity/{activityId}`

### Activity Fetching
- **Endpoint:** `/athlete/{athleteId}/activities`
- **Parameters:**
  - `oldest`: Today's date (yyyy-MM-dd format)
  - `newest`: Today's date (yyyy-MM-dd format)
- **Returns:** Array of activities uploaded today
- **Important:** Only returns activities from direct device uploads (not Strava-sourced)

### Data Available
Full FIT file metrics including:
- Power metrics (avg, normalized, max, VI)
- Heart rate (avg, max, LTHR, zone distribution, time in zones)
- Cadence (run and bike)
- Pace and speed
- Training load (TSS, intensity factor, TRIMP)
- Interval structure (auto-detected from activity)
- Stream types available (watts, heartrate, cadence, etc.)
- Device information

### Known Limitations
- **Strava-sourced activities are blocked** via API
- Activities must come from direct uploads (Zwift, COROS, Wahoo, Garmin)
- If Strava is connected to Intervals.icu, those activities won't be accessible via API
- Solution: Disconnect Strava, use direct device connections

---

## Strava Integration — DEPRECATED 2026-06-06

Workflow `Q2KE0XGsc8NWLY8V` deleted. OAuth tokens and DB columns retained but unused.

**Future option (not built):** Strava's official MCP launches 2026-06-01 (included with subscription). Could plug in as an interactive Telegram layer for ad-hoc questions about historical Strava activities — Intervals.icu remains the source of truth for the automated daily/weekly pipeline.

---

## Session Structure

### Session Labels

**KEY:**
- Priority session - do not skip
- Contains structured workout
- Includes warm-up, main set, cool-down
- Specific targets (HR/pace/power)

**OPTIONAL (Easy):**
- Can skip freely
- Zone 2 only, no exceptions
- 30-50 minutes
- Conversational pace

**OPTIONAL (Intensity):**
- Can skip if needed
- Short intervals allowed
- 30-40 minutes max
- Max 1 per week
- Never scheduled day before KEY session

**REST:**
- No training

### Example Session Formats

```
KEY: Swim: 55min. WU: 10min easy. MS: 6x200m @ CSS (2:05/100m) w/ 30s rest. CD: 5min easy.

KEY: Bike: 60min Zwift. WU: 15min Z2. MS: 4x8min sweet spot (235-248W) w/ 3min recovery. CD: 10min easy.

OPTIONAL (Easy): Run: 40min Zone 2 (114-149bpm) treadmill. Relaxed form, conversational pace.

OPTIONAL (Intensity): Run: 35min. WU: 15min Z2. MS: 6x30s strides w/ 90s recovery. CD: 10min easy.

REST
```

---

## AI Coaching Logic

### Daily Check-In Analysis (Claude Sonnet 4.6, post-2026-05-10)

**Context Provided:**
- Athlete profile (phase + fitness profile: HR zones, FTP, CSS, cadence targets)
- This week's plan (indicative, not graded against)
- Already-matched sessions this week (for plan_session_id deduplication only)
- Today's activity with full FIT metrics from Intervals.icu (power, HR + zones, cadence, pace, TSS, IF, intervals)

**Analysis Logic:**

The session is judged purely on **execution quality vs the athlete's fitness profile**. The weekly plan is shown to the LLM as soft context but is NOT used as a benchmark. See [feedback_no_plan_grading.md](../../../../.claude/projects/-Users-arthurpfalzgraf-Desktop-Projects-TRI-COACH/memory/feedback_no_plan_grading.md).

1. **Session quality grade (A/B/C/F)** — clean zone work, pacing, cadence, decoupling, drift
2. **Two technical insights** — specific numbers from the FIT data
3. **Limiter** — the one thing holding back progress (mechanical, aerobic, fueling, etc.)
4. **Tomorrow** — forward guidance, ≤12 words
5. **Watch** — one metric to track next time, ≤8 words
6. **Plan matching for tracking only** — `plan_session_id` is set when today corresponds to an unmatched session of the same sport. Otherwise null. This affects the DB record, NOT the message tone or grade.

**Off-plan handling:** there isn't any. An unplanned long Z2 ride that holds zones cleanly is an A. Don't prefix messages with "⚠️ Off-plan", don't moralize about deviation, don't scold. The plan is indicative.

**Output Requirements:**
- Telegram-native bullets, plain text, ~6-8 lines (see Output Style above)
- JSON wrapper: `{"plan_session_id":"...","grade":"A|B|C|F","message":"..."}`
- Parse Grade node extracts `grade` and `message` from the JSON before Save Analysis + Send Telegram

### Weekly Planning (Claude Opus 4.7)

**Context Provided:**
- Athlete profile (name, race, race date)
- Current training phase
- Fitness profile (exact HR zones, paces, power, CSS)
- Personal constraints

**Planning Rules:**

1. **Constraints are non-negotiable** - if constraints conflict with best practices, constraints win
2. **Label every session** with exactly one of: KEY, OPTIONAL (Easy), OPTIONAL (Intensity), REST
3. **Optional session rules:**
   - Max 1x OPTIONAL (Intensity) per week
   - OPTIONAL (Intensity) never day before KEY session
   - OPTIONAL (Easy) is always Zone 2, no exceptions
4. **Phase-appropriate focus:**
   - Base 1-2: Aerobic endurance, consistency, technique (80-90% Zone 2)
   - Build 1-2: Introduce intensity, sport-specific work (70-80% Zone 2)
   - Peak: Race simulation, sharpening
   - Taper: Reduce volume, maintain some intensity
5. **Use exact values from Fitness Profile** - HR zones, paces, power, CSS
6. **Session structure:**
   - KEY: Warm-up + main set with specific targets + cool-down
   - OPTIONAL: Simple structure, clear intensity guidance
   - Always specify: duration, intensity, focus

**Output Format:** JSON only, no markdown

---

## Current Configuration

### Schedule Times (Europe/Berlin)
- **Daily Check-in:** 20:10 (8:10 PM)
- **Weekly Stats:** 20:30 (8:30 PM)
- **Weekly Planning:** Sunday 20:45 (8:45 PM)
- **Monthly Review:** first Sunday of month 19:30 (7:30 PM)

### Credentials Used
- Tricoach DB (ID: 6GNzKYNE1JAz77RL, httpHeaderAuth with `X-API-Key`)
- ~~Airtable Personal Access Token (ID: JMbdFoTWoGU3avK9)~~ — deprecated 2026-04-22
- OpenRouter API (ID: nhbNqmgyP4cAeQ6B)
- Telegram API (ID: 9IpAp35yJmIQJpeA)
- Intervals.icu HTTP Basic Auth (ID: ms91wbaCvecB3tqQ)

### Active User
- **Name:** Arthur Pfalzgraf
- **Telegram Chat ID:** see `.env` (`TELEGRAM_CHAT_ID`)

---

## Known Limitations & Future Improvements

### Multi-User Support
- Daily Check-in: ✅ Loops through all users
- Sunday Planner: ❌ Hardcoded to "Arthur Pfalzgraf"
- **Action:** Remove filter or loop through all users for scalability

### Error Handling
- No error notifications if APIs fail
- **Action:** Add error handling nodes with Telegram alerts

### Activity Sync Optimization
- "Last Activity Sync" field is set but never read
- **Action:** Use timestamp to avoid re-fetching same activities

### Intelligent Planning Evolution
- Currently doesn't consider last week's execution
- **Action:** Factor in adherence rate, fatigue indicators (HRV, TSS), progressive overload

### Two-Way Communication
- Currently one-way (system → athlete)
- **Action:** Allow athlete to respond via Telegram, adjust plan based on feedback

### Workout Library
- Regenerates workouts each week
- **Action:** Create reusable workout templates in Airtable, reference by ID

### Security
- Strava client secret exposed in workflow definition
- **Action:** Move to N8N credentials vault

---

## Local Development Setup

### N8N API Client (Node.js)
- **Location:** `/Users/arthurpfalzgraf/Documents/TRI COACH/`
- **Files:**
  - `n8n-client.js` - Main API client class
  - `test-connection.js` - Connection test script
  - `examples.js` - Usage examples
  - `.env` - Environment configuration (API key stored here)

### Available Methods
```javascript
const client = new N8NClient();

await client.getWorkflows()                    // List all workflows
await client.getWorkflow(workflowId)            // Get specific workflow
await client.createWorkflow(workflowData)       // Create new workflow
await client.updateWorkflow(id, data)           // Update workflow
await client.deleteWorkflow(workflowId)         // Delete workflow
await client.activateWorkflow(workflowId)       // Activate workflow
await client.deactivateWorkflow(workflowId)     // Deactivate workflow
await client.executeWorkflow(id, data)          // Execute workflow
await client.getExecutions(workflowId, limit)   // Get executions
```

### Running Tests
```bash
npm test             # Test N8N connection
npm run examples     # Run example operations
```

### Diagnostic Scripts
```bash
# Check recent workflow executions
node check-executions.js

# Get detailed execution debug info
node debug-execution.js

# Compare draft vs active workflow versions
node check-versions.js

# Analyze workflow structure
node analyze-workflows.js
```

---

## Project Philosophy

### Coaching Principles
1. **Flexibility Over Rigidity:** Life happens - KEY vs OPTIONAL framework allows adaptation
2. **Constraints First:** Respect personal limitations (work, family, recovery needs)
3. **Phase-Based Training:** Progressive periodization from Base → Build → Peak → Taper
4. **Data-Driven Feedback:** Use actual metrics (HR, pace, power) not just "felt good"
5. **Supportive Accountability:** Daily check-ins without guilt or pressure

### System Design Principles
1. **Automation First:** Minimize manual intervention
2. **Single Source of Truth:** Tricoach DB (self-hosted SQLite) as central database
3. **AI as Coach:** Claude handles reasoning and communication nuance
4. **Clean Separation:** Planning (Sunday) vs Execution Tracking (Daily)
5. **Fail Gracefully:** Always output data even if APIs fail

---

## Troubleshooting

### Common Issues

#### 1. Daily Check-in Failing with 401 Strava Authorization Error

**Symptoms:**
- Workflow executions show "Authorization failed - please check your credentials"
- Error occurs at "Get Activities" node
- Error message: `{"message":"Authorization Error","errors":[{"resource":"Athlete","field":"access_token","code":"invalid"}]}`

**Root Cause:**
The "Get Activities" node was using an expired/invalid Strava access token from Airtable instead of the freshly refreshed token.

**Diagnosis:**
```bash
# Check recent executions
node check-executions.js

# Get detailed execution error
node debug-execution.js

# Check workflow versions
node check-versions.js
```

**The Problem:**
- Workflow refreshes Strava token via "HTTP Request" node
- New token is saved to Airtable via "Update record" node
- BUT "Get Activities" node was referencing the OLD token from "Loop Over Items"
- This caused 401 errors because the token was expired

**The Fix:**
Change the "Get Activities" node Authorization header from:
```
Bearer {{ $('Loop Over Items').item.json['Strava Access Token'] }}  // ❌ Expired
```

To:
```
Bearer {{ $('HTTP Request').item.json.access_token }}  // ✅ Fresh
```

**How to Apply:**
1. Open workflow in N8N UI
2. Click on "Get Activities" node
3. Go to Headers section
4. Update Authorization header value
5. Click Save to publish the draft

**Important:** N8N has **draft** and **active** versions. Changes must be saved/published to take effect in production.

#### 2. Workflow Versioning in N8N

N8N Cloud workflows have two versions:
- **Draft Version:** Your current working copy (can be edited)
- **Active Version:** The version currently executing on schedule

**Key Points:**
- Changes to workflow only affect the draft
- Draft must be **saved/published** to become active
- N8N API does not allow programmatic PATCH/POST updates (methods return 405)
- All workflow updates must be done through the N8N web UI

**Checking Version Status:**
```bash
node check-versions.js
```

This will show:
- Current draft version ID
- Active version ID
- Whether they match (✅ or ❌)
- Authorization headers in both versions

**If versions don't match:**
1. Go to workflow in N8N UI
2. Click "Save" button
3. This publishes the draft as the new active version

---

## Changelog

### 2026-12-01 — `/nextweek`: tell the coach what changes next week
- Arthur: "I'm in NY next week, outdoor runs only" had no way into the plan.
- **Feedback Handler:** new first command branch (see Commands table). Bot menu updated via `setMyCommands`.
- **Sunday Planner:** new SSH node `Read Week Note` (after `COROS Watch Sync`, `onError: continue`) cats next Monday's note; `Build Prompt Context` passes `weekNote`; the prompt gets a `THIS WEEK'S NOTE FROM THE ATHLETE` section (only when a note exists) that overrides Outdoor/Treadmill lines, indoor rides, pinned days and the volume target, caps running at ~15% over a normal week when a sport is impossible (rest → bodyweight strength/mobility or rest), and asks the focus line to say how the note shaped the week. `Build Plan Telegram` shows "📝 Built around your note: …" in the plan.
- **Verified:** temp copy of the branch (save / show / clear / re-plan path with a planned week, chat id pairs through to Call Planner); temp no-LLM planner copy rendered the prompt with the note and no unresolved expressions; live `/nextweek` update through the real Telegram webhook → reply sent. Both workflows active with `errorWorkflow`. No LLM test run (paid): first real use is the next note or Sunday 20:45.

### 2026-11-29 — FTP tests scored right and pushed to Intervals.icu
- **Why:** the check-in scored every FTP test as 95 % of the 20-min average, which would have under-scored a ramp test, and it only updated the coach profile.
- **How (Daily Checkin + Backfill):** `Get Activity Streams` also pulls `watts`; `Build Sport Metrics` computes the best 1-min and 20-min power (1 Hz rolling mean) and shows both to the coach; the prompt only names the protocol (`"protocol":"ramp"|"20min"`); `Apply Test Update` computes the FTP in code (ramp = 75 % of best minute, Croissant Ride's own rule; 20 min = 95 %); new node `Set Intervals FTP` PUTs it to Intervals.icu Ride settings `2048699` (empty body for other test kinds = no change; endpoint checked with an unchanged 276 W write).
- Arthur's last test scored 276 W (before our data starts in March 2026; likely a ramp test, consistent with his 393 W best minute). He kept the week's Sweet Spot ride: no test this week.

### 2026-11-29 — App: session detail page (Strava-style)
- **What:** tap a done session in the Week tab (or a day in the Month calendar; several sessions → switch at the top) → full-screen page: **coach feedback first** (grade, bullets, Tomorrow/Watch, the athlete's note), the planned session, headline stats, route outline (outdoor), **workout analysis** (one small chart per measure, shared x axis by km or minute, a finger moves one crosshair over all of them: pace/speed, HR, power, cadence/stroke rate, stride, elevation), HR / power / pace zones, splits (per km run, per 100 m swim, per 5 km ride, moving time, speed bar), laps (watch laps or workout steps; hidden when they are just 1 km auto-laps), best efforts with the 12-month best (🏆 when this session holds it), performance prediction (run: COROS snapshot within 14 days + Riegel only from a stretch within 12 % of the watch's 5K pace; swim: CSS from best 400/200 → 1.9 km at CSS + 5 s; ride: eFTP, FTP, 70.3 power at 75–80 %, VO₂max from 5-min power).
- **Data:** Intervals.icu stays the source of truth, fetched live on tap (activity + intervals, streams, pace/power curve, 1-year athlete curve: 4 calls, ~0.6 s). Nothing new in the DB and no backfill: the coach feedback was already in `sessions.analysis`. Build Detail downsamples to 240 points so the phone gets 7–13 KB. Elevation = positive deltas of the watch's barometric altitude (Intervals' corrected total said 161 m on a flat 36 m Berlin run).
- **Strava parity (checked against Arthur's Strava screenshots, 29 Nov run and 23 Nov ride):** one section per measure in Strava's order (run: pace, HR, power, cadence, stride, elevation; ride: power, HR, speed, cadence), axis values, km marks, the elevation profile behind each chart, Strava's summary lines under each (avg/max, moving and elapsed time, avg elapsed pace, fastest split, total work). Run/ride split and moving time = the watch's recording time (pause gaps > 10 s removed), which matches Strava's splits to ±1 s; maxima use a 3-s rolling mean.
- **Swim 12-month bests are per swim type** (`filters=[{field_id:type,value:[Swim]}]` on the athlete curve): Intervals groups pool and open water, and the Erkner race's GPS open-water swim gave pool swims a "1:09 /100m" best.
- **How:** same webhook, form field `session=<db id>` → `Detail?` IF → `Get Session` → `Detail Urls` (`app/api/detail-urls.js`) → `Get Intervals` (credential `Intervals.icu API`, text response, continue on error: the page then shows the saved summary) → `Build Detail` (`app/api/detail.js`). The main payload now carries session `id`s.

### 2026-11-29 — App: Month tab
- New tab between Week and Goals (tab bar now Week · Month · Goals · Principles, button padding 14 px so four fit on a 375 px phone): month name, sessions and time trained, Volume (avg per elapsed week), Grades (A/B/C/F counts), a Monday-first **calendar** (sport icons + grade per day, today outlined, other months dimmed), **weeks** done vs planned (bar), **by sport** (sessions, time).
- API: `Get Week Plan` / `Get Week Sessions` replaced by `Get Sessions` (from the Monday of the week holding the 1st of the month, `limit` 400, covers this week too) → `Get Plans` (all weekly plans; one item each, so it runs after the single-item sessions call). `payload.js` picks this week's plan/sessions from them and builds `month` (numbers, sports, grades only).
- Verified: live API response (Nov 2026: 12 sessions, 9:32, B 7 · C 5, 6 calendar weeks); tab rendered in Node against it; Netlify deploy live.
- **Earlier months below (same day):** scrolling down shows the 5 previous months (heading with sessions · time · grades, calendar, weeks done / planned + per-sport line). `Get Sessions` now starts at the Monday of the week holding the 1st of the month 5 months back (`limit` 1000); payload `months` (current first, `MONTHS = 6`) replaces `month`.
- **On track? (same day), grades removed from the Month tab:** `payload.js` adds `months[].track`. Habits per started week (current week counts only once met, so no penalty mid-week): Volume ≥ 75 % of the week's plan (5 h 20 without a plan), 2 swims, a run ≥ 60 min, 1 strength (`Workout`), ≥ 2/3 of KEY plan sessions done (same matching as the Week tab, now a shared `matchPlan`). Trajectory (current month only) toward the next row of the principles' checkpoint table: COROS 5K prediction (rate from history snapshots ≥ 21 days apart, projected to the checkpoint date), longest run this month (+ growth vs last month, projected), Swim CSS (gap only: changes only with a test). Verdict: On track / At risk / Off track = 0 / 1 / 2 of (habits < 60 % met, a projection short of target; past months: habits < 40 % is the 2nd strike; loosened at Arthur's request); `Too early` with no data. UI: "On track?" card (verdict, reason, trajectory rows) + Habits dot grid per week; earlier months show the verdict pill + habits grid; calendar shows sport icons only.

### 2026-11-29 — Rep check from the watch + COROS race predictions
- **Deploy (all COROS scripts):** `install -m 700 coros/watch_sync.py coros/rep_check.py /opt/workbench/coros-bin/` (the Sunday Planner, Daily Checkin and Backfill call them there; the old `/opt/workbench/coros-watch-sync.py` is gone).
- **Rep check (`coros/rep_check.py <activity start UTC>`):** Daily Checkin + Backfill run it via a new SSH node `COROS Rep Check` (after `Build Readiness`; command built from `Get Activity Details.start_date`, sanitised to `[0-9TZ:.-]`) and `Add Rep Check` (Code, per item) adds `repCheck` to the prompt data. It finds the COROS activity starting within 3 min (COROS names an activity after the watch workout it was started from), and for Threshold / Race Pace / 5K Pace / Long+RP / Brick Run compares each pace step's lap (lap group type 2, one lap per step; fallback: laps whose length fits the rep) with the target in `watch-state.json` (±3 s grace) → "Threshold: 4/5 reps on target (5:05-5:15/km); rep 5 slow 5:24." Treadmill (sport 101): reps counted, pace not graded (wrist pace without a foot pod). CSS 200s: each 200 m lap vs 2 × CSS ± 5 s. New prompt section WATCH WORKOUT REP CHECK: bullet 1 must state it.
- **Test detection fixed** (both prompts): the LLM no longer sets Run threshold from a 5K (that is how threshold became 4:47 = 5K pace) nor CSS from a single 400 m; threshold comes from COROS, CSS from the watch CSS Test. FTP detection unchanged.
- **Predictions:** `watch_sync.py` appends a snapshot per run to `/opt/workbench/coros/fitness-history.json` (threshold, 5K/10K/HM predictions, VO2max, current 5K checkpoint goal). `coros/predictions.js` (shared, inlined by the Monthly Review code and the app's `deploy.py`) turns it into: 5K prediction vs checkpoint gap now and ~4 weeks ago, threshold change, HM prediction vs race-run targets, VO2max.
  - **Monthly Review:** SSH `Read COROS History` → `corosLine` → prompt section COROS WATCH; item 3 uses the 5K gap as the run signal.
  - **App:** `Read Key And Page` also cats the history (3rd `---8<---` part, passed through `Verify` as `history`, never raw to the client); payload `coros` (numbers only). Goals tab: new "Watch predictions" card (5K, HM, threshold, change vs 4 weeks, checkpoint gap); the "Now →" run line uses the COROS 5K prediction pace (it showed the threshold as "5K pace").
- Verified: rep check on real COROS laps + synthetic perfect / extra-lap-press runs; Daily Checkin nodes on a real activity via a temp workflow (start time matches COROS to the second); Monthly Review and Planner prompts rendered via temp no-LLM copies (deleted); app API 200 with `coros`, forged initData 403; Goals tab rendered in Node with the live payload; Netlify deploy live. Codex review: 3 notes, none applicable (deploy step now documented above; history dir exists; graded workouts have one rep length).

### 2026-11-28 (late night) — Watch paces and CSS update themselves every Sunday
- **`coros/watch_sync.py`** (deployed copy: `install -m 700 coros/watch_sync.py /opt/workbench/coros-watch-sync.py`), run by the Sunday Planner's SSH node `COROS Watch Sync` (replaces `Read COROS Fitness`) before the prompt is built:
  1. live COROS fitness (`queryEvoLab`);
  2. CSS: newest pool swim named **CSS Test** (`querySportRecords` 300, ≤ 120 days, newer than the last one used) → fastest 400 m and 200 m laps (`queryActivityLapData`, distance in cm) → CSS = (T400 − T200)/2, sanity 1:25–2:50 → written to `Swim CSS:` in the athlete's Fitness Profile (via `docker exec` into tricoach-db);
  3. run paces pushed to the watch library with `updateWorkoutDetails` (pace sections + the pace text in the description): Threshold = COROS threshold ±5 s; Race Pace / Long+RP / Brick Run = 5:05-5:15 until Lion (22 May 2027), then 4:55-5:05; 5K Pace = next checkpoint 5K pace −2/+6 s (4:42 Jan, 4:38 Mar, 4:35 May, 4:30 Aug). Only workouts whose target changed are edited.
  - State `/opt/workbench/coros/watch-state.json` (last CSS + date, last paces pushed). Prints one JSON line; on failure `{"ok": false, ...}` + exit 1 (the n8n SSH node continues either way).
- **Planner:** `Build Prompt Context` builds the WATCH WORKOUTS prompt section from the synced paces and CSS (treadmill km/h computed from the paces, CSS 200s rep time = 2 × CSS), and a `watchNote` that `Build Plan Telegram` appends to the plan: which watch workouts changed (Arthur must re-send them from the COROS app: the MCP edits the library, not the watch), a new CSS with its test times, or a sync problem.
- Verified: pace rules per date; lap parsing on a real structured swim; a real edit round trip (Threshold → 5:00-5:10 on COROS, checked, back to 5:05-5:15); the watch-note text with a fake sync result; the live planner prompt rendered via a temp no-LLM copy (deleted). Codex review: script must be executable (fixed).

### 2026-11-28 (late night) — COROS watch workout library + live COROS fitness
- **Bridge:** official COROS MCP (`https://mcpeu.coros.com/mcp`) via COROS's own npm CLI `coros-mcp` 0.1.1 (maintainer openplatform@coros.com), vendored in `/opt/workbench/coros-mcp/`, wrapper `/opt/workbench/coros.sh call-tool --tool <name> --arguments-json '<json>'`. OAuth tokens root-only in `/opt/workbench/coros/` (access 30 d, refresh 180 d, auto-refresh). Re-login: `coros.sh login-start`, then immediately `coros.sh login-finish --timeout 1500` in the background (the login link expires within minutes).
- **Library (in Arthur's COROS account, sent to the watch from the app):** runs Easy+Strides, Long Z2, Long+RP, Threshold, Race Pace, Brick Run, 5K Pace, Hills (created with `createSingleWorkout`; absolute paces 5:05-5:15 race pace/threshold, 4:40-4:48 5K; edit with `updateWorkoutDetails`, then re-send to the watch from the app). Swims (CSS 200s, Pull Endurance, RP 1900, CSS Test) built by hand: the MCP can't create swim workouts. Designed from the vault principles + a Claude and a Codex research pass.
- **Sunday Planner:** new SSH node `Read COROS Fitness` (`queryFitnessAssessmentOverview`, onError continue) → `corosFitness` line in the prompt (threshold pace, race predictions; wins over Fitness Profile). New prompt section WATCH WORKOUTS: every Run/Swim starts with `⌚ <library name>`, every Run carries `Outdoor:` and `Treadmill:` lines (belt speeds 11.4-11.8 / 12.5-12.9 km/h at 1 %, no foot pod so wrist pace is ignored indoors). Rule 10: a CSS 200s swim counts as one of the 2 hard sessions. Examples updated.
- **Data fixes (athlete 1, backup `/root/archive/tricoach-athlete1-20261128-coros.json`):** Run Threshold 4:47 (that is 5K pace) → 5:10 (COROS); swim race pace 1:58 (faster than CSS 2:05, backwards) → ~CSS + 5 s; CSS goal 1:57 by Lion / 1:55 by Aug; CSS test 400 + 200 m (a single 400 can't give CSS); Norwegian double-threshold line removed (principles exclude it).
- Verified: live prompt rendered via a temp no-LLM copy (deleted) shows the COROS line, the library and the treadmill rule; workflow active with `errorWorkflow`.

### 2026-11-28 (late) — Rapha is summer-only everywhere
- Arthur doesn't ride Rapha Nov–Mar (constraint since 2026-11-27), but three places still treated every Wednesday ride as Rapha. Fixed:
  - **Daily Checkin + Backfill `Hardcore Analysis`:** the Wednesday-ride hard rule now applies only Apr–Oct to outdoor rides (not VirtualRide); in winter a Wednesday ride is graded like any other.
  - **`/progress` (`Format Progress`):** `isWed` exclusion from Z2 EF / decoupling now only drops outdoor Wednesday rides Apr–Oct.
  - **Sunday Planner:** `Build Prompt Context` computes `rapha_season` (planned week's month in Apr–Oct); rule 2 now states deterministically either "only the Rapha ride is pinned" or "winter: NO Rapha ride, nothing pinned, rides are indoor Croissant Ride". The pinned Rapha example was removed from the prompt's examples.
- Verified: live planner prompt rendered via a temp no-LLM copy (deleted) shows the winter sentence and no Rapha example; all four workflows still active with `errorWorkflow`.

### 2026-11-28 (night) — Plan, /training, /goals, /principles: collapsible layout
- Arthur: `/training` read as a wall of text. The plan builders (`Build Plan Telegram` in the Sunday Planner, `Format Training` in the Feedback Handler) now share one `planHtml` renderer and emit HTML directly (their Send nodes no longer run the generic formatter): header with session count + total time, Focus and every session description in `<blockquote expandable>` (shows ~3 lines, tap to expand), one bold title line per session (`Wed · Ride · 120 min  KEY`), blank line between sessions, decorative emoji dropped. Output is split into ≤ 3800-char messages between blocks.
- `/principles`: each section's bullets sit in a collapsible quote; `/goals`: blank line between bullets, paragraphs over 160 chars collapsible.
- Verified: real week plan + both pages accepted by Telegram `sendMessage` (silent test messages, deleted right after).

### 2026-11-28 (night) — Croissant Coach Mini App (V1, read-only)
- **What:** Telegram Mini App opened from the bot's **Coach** menu button (`setChatMenuButton`, Arthur's chat only). Three swipeable tabs, frosted-card iOS-weather look: **Week** (volume done vs planned, plan sessions with ✓/grade, tap for the description, unplanned extras), **Goals** (A-goal headline, race countdowns, now → next checkpoint from the latest tests, splits table, checkpoint timeline, "what must be true"), **Principles** (sections 3–6). Read-only.
- **Frontend:** `app/web/index.html` (single file, no build) on Netlify site `croissant-coach` (`https://croissant-coach.netlify.app`, id `42c7cf4c-…`). Deploy: `app/deploy.sh` (zip deploy with the saved Netlify CLI token). `_headers`: strict CSP (scripts only self/inline + telegram.org, `connect-src` only n8n), `no-referrer`, `frame-ancestors` Telegram only. The page holds no data; outside Telegram it says "Open this from the Croissant Tri bot".
- **API:** n8n `Coach Tri - App API` (`j37ISlO3bQgMUuG2`), `POST /webhook/coach-app` (form field `initData`, CORS origin = the Netlify site). Built from `app/api/{verify,payload}.js` by `app/api/deploy.py` (create-or-update by name). Flow: SSH reads `/opt/workbench/coach-app.key` (root-only, `HMAC_SHA256("WebAppData", bot_token)`) + the principles page → `Verify` (Telegram initData HMAC, `timingSafeEqual`, user id 1865798034, ≤ 6 h old; the Code sandbox has no `URLSearchParams`, so it parses by hand) → only then DB reads (athlete, this week's plan, this week's sessions) → `Build Payload` returns only displayed fields (never phone or Intervals.icu credentials). Execution data not saved (`saveData*: none`) because it would hold the key; failures still alert via the Error Handler. Rotating the bot token = re-derive the key file.
- **Verified:** 403 for missing / forged / wrong-user / expired initData, 200 for a valid one; CORS header present; Playwright screenshots of all three tabs with live data; deployed site loaded end-to-end against the live API with a freshly signed initData (no console errors). Codex adversarial review: one finding (durations rendered unescaped) — fixed (numbers coerced in payload, escaped in page).

### 2026-11-28 (evening) — Telegram HTML formatting on every coach message
- One shared formatter, inlined into the text expression of 11 Send nodes (Daily Checkin, Backfill, Weekly Stats, Sunday Planner, Monthly Review, `/strikes`, `/training`, `/progress`, 🎓 Explain), all now `parse_mode: HTML`. It escapes `& < >` first, then adds `<b>` only: the title line, `Label:` line starts (`Grade:`, `Tomorrow:`, `🎯 Focus:`), the label of a bullet (text before an early `: ` or the last ` — ` in the first 60 chars, e.g. `KEY · Swim · 45min`), and short header lines (`📌 Pinned`) that sit above bullets or labels. Escape-first means LLM text can't produce invalid HTML. The expression contains no `}}` (that would end the n8n expression early).
- `/goals` and `/principles` (`Format Page`) build their own HTML: page `**bold**` kept, the split-budget table as a monospace `<pre>` times grid + one pace line per course, checkpoint rows as a bold date + cells.
- Verified: formatter unit-tested on real daily/plan/stats messages; the deployed Weekly Stats expression evaluated inside n8n via a temp workflow (deleted); `/goals` and `/principles` HTML accepted by Telegram `sendMessage` (silent test messages, deleted right after). All six workflows still active with `errorWorkflow`.

### 2026-11-28 (later) — `/goals` and `/principles` commands
- Feedback Handler (`gAnJ0r3x0sFxqWxY`): new branch between `/progress` and `!feedback` reads the principles page live and sends it as plain text (no LLM, free). Both commands added to the CroissantTriBot menu via `setMyCommands`. Verified with a temp copy (fake trigger → SSH → Format Page, deleted after): `/goals` 2789 chars, `/principles` 3098 chars, one message each.

### 2026-11-28 — Per-race objectives
- Athlete call: **sub-5:00 is the Erkner 70.3 (2027-09-12) A-goal**; Lion's equivalent is **sub-5:20** (same effort, hilly course). Budget: swim 38:00 · bike ~2:55 (~29.5 km/h, power model 2:54–3:01 at ~80% FTP, ≤90% on the Ballon) · run 1:40:45 (5:10/km) · T 6:30. Written as an `OBJECTIVES` block at the top of DB `goal` and in the principles page (checkpoints Jan → Mar → Lion → Aug).

### 2026-11-27 — Athlete principles page wired into the coach
- **Why:** the vault held ~480 triathlon learnings and none reached the coach; goals existed but no checkpoints between now and race day.
- **Source of truth:** `vault/wiki/triathlon-principles.md` — goal worked backwards (per-course split budgets for sub-5:00), checkpoints (Jan/Mar/May), constraints, training / fuel / race-day rules. Sections 4–6 are fed weekly by the `vault-gardener` skill (job 6) with proven, simple, non-outlier learnings only; sections 1–3 are Arthur's.
- **Sunday Planner + Monthly Review:** new first node `Read Principles` (SSH `cat` of the page, credential `VPS SSH (n8n-runner)`, `onError: continue` so a missing page never blocks a plan). `Build Prompt Context` / `Build Review Context` strip the frontmatter into `principles` (fallback text if empty). Prompts gain an `ATHLETE'S PRINCIPLES` section; DB `Training Principles` is now labelled `SESSION RECIPES` and loses to the principles on conflict. Planner rule 10: max 2 hard sessions/week across sports, weekly 20–30 min strength block, carbs/h in every session >75 min, cadence nudged not forced, shift time to any discipline behind its checkpoint. Monthly Review item 3 now grades against the checkpoints and says whether the finish-time goal is still realistic.
- **DB `training_principles`:** "Polarized 80/20" line → "~80% Z2, max 2 truly hard sessions/week across all sports"; run cadence line no longer forces 175–180 (nudge ~5 spm per block). Pre-edit record backed up on the VPS at `/root/archive/tricoach-athlete1-20261127.json`.
- **Verified:** both workflows PUT and still active with `errorWorkflow` intact; temp no-LLM copies (deleted after) rendered both prompts with the full page (6517 chars) and no unresolved expressions. First live run: Sunday Planner 2026-11-29 20:45.


### 2026-09-26 (later) — Erkner 2026 result captured, 2027 performance targets, `races` table
- **The race results were never in the DB.** `sessions` held the three device recordings from 2026-09-13 (ids 733/734/735) but nothing official — no finish, transitions, splits or placings. Timing-mat data and device data genuinely disagree, so they need separate homes.
- **NEW TABLE `races`** (`db/schema.sql` + `db/server.js`): finish/leg/transition seconds, nominal leg distances, overall+gender+category placings, per-leg category ranks, `goal_sec`, JSON `splits` of every on-course timing point, `notes`. Endpoints `GET /races?athlete_id=`, `GET /races/:id`, `POST /races` (upsert on `athlete_id + race_name + race_date`). Response adds formatted `finish_time`/`swim_time`/`bike_time`/`run_time` + `vs_goal_sec`. Validated against `node:sqlite` (two POSTs → 1 row; `hms(19367)` → `5:22:47`). **Merged as PR #17 (`189076c`) and deployed** via `tricoach-db-deploy-raw` (which pulls `db/*` from raw `main`). Verified live: 400 without `athlete_id`, 404 on a missing id, 201 on insert, re-POST of the identical payload left exactly 1 row, and the record survived a `tricoach-db-restart` with all 29 splits intact. **Erkner 2026 stored as race id 1.**
- **Erkner 70.3, 2026-09-13 — the baseline:** 5:22:47 (goal was sub-5:00, so 22:47 over). Swim 38:52 / 2:03·100m · T1 4:51 · Bike 2:41:48 / 32.88 km/h · T2 4:35 · Run 1:52:42 / 5:20·km. 103rd/231 M30-34, 634th/1294 gender, 734th/1718 overall. Bike was already ON its 33 km/h target; run pacing was even (slow splits align with aid stations, closed last 1.5km at 5:03) so the run gap is fitness, not pacing.
- **2027 targets (athlete-set):** swim <2:00/100m · bike 36 km/h · run <5:00/km. These sum to 4:53:30 of moving time, leaving a **6:30 transition budget** for sub-5:00 — at Erkner's 9:26 the same three splits give 5:02:56. Transitions are now an explicit fourth target. Written into `goal`, with a COURSE CAVEAT that 36 km/h is a flat-course (Erkner) number and must NOT be applied at Lion, where +1300m makes ~29-31 km/h the equivalent effort.
- **Bike target is an aero problem, not a watts problem.** Physics model (80kg rider, ~89kg system, Crr .005) calibrated against the actual race: CdA ~0.32 at ~196W predicts 32.9 km/h, he rode 32.88. At FTP 261 (75-80% = 196-209W): current road bike, no aerobars → 36 km/h costs **247W = 95% FTP**, unreachable, realistic ceiling ~33-34 km/h. Clip-ons (CdA .28) → 35.2; **clip-ons + aero helmet (CdA .26, ~350 EUR) → 36.0 km/h at 209W**, a normal 80% race intensity. ~350 EUR of kit ≈ 38W of fitness. Recorded in `goal` + `training_principles` so the coach states this instead of prescribing harder intervals against a target the position cannot deliver.
- **Constraint change: runs 2/week → up to 3** (athlete's call — the run is the biggest single gap and 2/week was the rate limiter). Third run is easy aerobic volume, never a third hard day; week shape 1 quality + 1 long + 1 easy. Swims stay capped at 2/week (pool access). Run principles reframed around durability — 5K threshold is already 4:47/km but race pace off the bike was 5:20/km, so volume closes it, not intensity.
- **FTP stays 261** (athlete's call). Intervals.icu's own estimate is 276 and it uses that for `ftp_at_time`/IF/TSS on every recent ride — the divergence is known and 276 is treated as optimistic. Noted in `training_principles` so it isn't silently "fixed" later.
- **Data-quality flag (not fixed):** session **748** is a duplicate recording of the race bike leg (87.48km, avg_power 65W junk) alongside the real 734 — double-counts ~2.7h/87km in Weekly Stats and `/progress`. There is no `DELETE /sessions/:id` endpoint; adding one is a candidate if this recurs.
- **Verified:** all athlete-record edits re-read and asserted post-PUT (9/9 checks). The Sunday Planner prompt interpolates Goal + Constraints + Training Principles + Fitness Profile, and the live run earlier today (exec 6289) already proved that path — the Sunday 2026-09-27 20:45 cron regenerates the same week (`week_start 2026-09-28`) and is the live confirmation of the 3-run week shape.

### 2026-09-26 — 2027 objective: two half-iron A-races, sub-5:00 each
- **Goal for 2027:** sub-5:00 at half-iron distance, across **two full A-races** (athlete's call — each gets its own Base→Build→Peak→Taper block, not one continuous season):
  1. **Triathlon du Lion — Format L**, 2027-05-22 (Saturday), Lac du Malsaucy, Sermamagny (90). 1.9km lake swim · **86km bike, +1300m D+, includes the Ballon d'Alsace** · 19.5km run around Malsaucy/Véronne.
  2. **Erkner 70.3**, 2027-09-12 (Sunday) — same course as 2026 (flat Brandenburg bike, Dämeritzsee OW swim).
- **Key difference from 2026:** Lion is a **climbing** course. Everything in the athlete record was written for Erkner's flat/aero profile — that framing is now wrong for the near-term target and was rewritten.
- **DB (`PUT /athletes/1`):** `race_name` → "Triathlon du Lion (Format L)", `race_date` → `2027-05-22`, `goal` rewritten (course, honest sub-5 time budget ≈ 4:59-5:04, climbing implications, phase-by-week-out map), `training_principles` bike section rewritten flat→hilly (sweet spot stays Base staple; **climbing threshold reps 2-3x12-20min @ 95-105% FTP from Build**; descending/cornering work; pacing discipline on sustained climbs), brick line de-flattened. **NB: `PUT /athletes/:id` takes snake_case column names** (`race_date`, `goal`, …) — the Airtable-style display names in GET responses are read-only and silently rejected with `{"error":"No valid fields"}`.
- **Bike target recalibrated:** Erkner's flat 33 km/h number does NOT transfer — ~30-31 km/h avg incl. climbing, ~2:45-2:50 bike split is the honest target. Written into `goal` so the planner/analysis stop reasoning from flat-course assumptions.
- **Feedback Handler (`gAnJ0r3x0sFxqWxY`):** `/progress` 🏁 Durability literals were hardcoded to Erkner (`'90km'`/`'21km'`) → now `'86km'`/`'19.5km'`. Deployed via `PUT /workflows`, confirmed active + `errorWorkflow` intact.
- **No code change needed for the two-race season.** `Build Prompt Context` derives phase/volume from the single `Race Date`, and the `W >= 10` hours formula clamps to the 6h floor at long horizons (verified: W=34 → Base, 6h). So a season with two A-races is handled by re-pointing the athlete record at the next race — tracked as a vault roadmap item for the **May 2027 Lion→Erkner handoff** (race fields, bike principles back to flat/aero, `/progress` literals back to 90km/21km). The pre-overwrite Erkner text is preserved verbatim in the roadmap item so it doesn't need re-deriving.
- **Verified live e2e:** temp webhook→Execute Workflow bridge fired the Sunday Planner (exec 6289, success). `Build Prompt Context` → Race "Triathlon du Lion (Format L)" / 2027-05-22 / W=34 / Base / 6h / `racePrep` empty; LLM plan carried climbing cues ("seek 2-3 rolling climbs… stay seated/relaxed at Z2", descending confidence) with zero Erkner/flat leakage; plan row 47 saved for 2026-09-28; Telegram delivered (`ok: true`). Temp bridge deactivated + deleted, zero leftovers, all 8 Coach Tri workflows active. Side effect: the plan for the week of Sep 28 arrived a day early — tonight's 20:45 cron upserts the same `week_start_date` row and re-sends.

### 2026-09-10 — Empty daily analyses after the Sonnet 5 swap (outage, fixed)
- **Symptom:** Sep 9 20:11 Daily Checkin failed at `Send Telegram` with a blank error; `/refresh` delivered bare `📅 <date>` messages with no body; every post-swap session graded "B".
- **Root cause:** the Sep 5 model swap to `anthropic/claude-sonnet-5` (commit `9e55030`) hit a `maxTokens: 1000` cap on the `Claude Sonnet 5` node. **Sonnet 5 runs adaptive thinking by default; Sonnet 4.6 did not** — reasoning consumed the whole budget, OpenRouter returned `finish_reason: "length"` / `completionTokens: 1000` / `text: ""`. `Parse Grade` then fell through to its `'B'` default and an empty `message`, and Telegram rejects empty text (hence the blank error). The node itself reported success, so the error handler never fired for the Sep 4/8 backfills.
- **Blast radius:** Daily Checkin (`hrSGUqoAwkWQ4gKl`) + Backfill (`rHIyZMIJNAOqZvM2`) only. Sunday Planner and Monthly Review run Opus 4.8 (thinking off by default) with no `maxTokens` cap; `/progress` verdict and 🎓 Explain are Sonnet 5 but uncapped — all unaffected, which is why Explain kept working.
- **Fix:** `maxTokens` 1000 → 8000 on both nodes, `temperature: 0.7` dropped (Sonnet 5 rejects sampling params; OpenRouter had been silently stripping it). Deployed via `PUT /workflows`, both confirmed `active` with `errorWorkflow` intact.
- **Verified live:** sessions 694 (Sep 9 ride), 706 (Sep 8 swim), 698 (Sep 4 run) had `analysis`/`analyzed_at`/`grade` nulled, `/refresh` re-analysed all three, real analyses delivered to Telegram.
- **Not a bug:** the Sep 7/8 "🛌 no activity" messages and 🏊 0:00 in weekly stats were correct — the COROS didn't upload to Intervals.icu until Sep 9 22:05 (ICU `created` timestamps confirm). Late device sync, not a pipeline miss.
- **Lesson (memory `n8n-gotchas.md`):** when moving a node to a reasoning-capable model, raise or remove `maxTokens` and drop sampling params. An empty LLM response fails silently at the node and only surfaces four steps later.

### 2026-07-16 (later) — 🦵 run cadence line removed from Weekly Stats + /strikes
- **Why:** redundant since `/progress` (2026-07-14) reports run cadence with proper 28d-vs-28d context and session counts; per-run cadence coaching already happens in the daily analysis; a daily-repeated monthly metric (±1 spm/day) is noise in a volume snapshot. User-confirmed.
- **Weekly Stats (`2W0SIHwzyAWJW62Q`) + `/strikes` (`gAnJ0r3x0sFxqWxY`):** cadence block removed from `Format Stats`/`Format Strikes`; `Get Sessions`/`Get Strikes Sessions` `date_from` reverted from 56d back to `startOf('week')` (the wide fetch existed only for the trend). Cadence trend now lives in `/progress` + Monthly Review only.
- **Verified live:** temp When Called trigger + webhook bridge fired Weekly Stats once — message rendered totals + nudge, no 🦵 line, Telegram delivered; temp pieces deleted (5 nodes confirmed). `/strikes` is the same code — live confirmation = Arthur sends `/strikes` once.
- Update script archived at [update-remove-cadence-line.js](archive/update-remove-cadence-line.js).

### 2026-07-16 — 🎓 "Explain & drills" inline button on analysis messages
- **Why:** the daily analyses are dense (SWOLF/DPS/decoupling jargon) — Arthur was copy-pasting them into a chat to ask "what does this mean and how do I fix it?". Now: tap `🎓 Explain & drills` under any analysis → plain-English decode of that exact session + 3-5 targeted drills, replied to the tapped message. English only, one combined message (both user-confirmed choices).
- **DB:** new `GET /sessions/:id` in `db/server.js` (mirrors `GET /athletes/:id`). Merged via PR #13, deployed via Relay `tricoach-db-deploy-raw`, curl-verified (200 + 404 paths). NB: that relay op's `localhost:3000` health check hits Hermes, not tricoach-db — verify via `https://coach-db.arthurpfz.com` instead.
- **Daily Checkin (`hrSGUqoAwkWQ4gKl`) + Backfill (`rHIyZMIJNAOqZvM2`):** `Send Telegram` gains `replyMarkup: inlineKeyboard` with one button, `callback_data: explain:{{ $('Save Session').item.json.id }}`. Rest-day/test-update/ack messages get no button.
- **Feedback Handler (`gAnJ0r3x0sFxqWxY`):** trigger now receives `callback_query` (required a deactivate/activate cycle to re-register the Telegram webhook's `allowed_updates`); new `Is Callback?` gate ahead of Check Auth (auth folded into the gate: `data.startsWith("explain:") && from.id == allowlist`); Check Auth leftValue made optional-chained so callback updates falling through evaluate false instead of throwing. Branch: Answer Callback (stops spinner) → `GET /sessions/:id` (`neverError`) → `GET /athletes/1` → Build Explain Prompt (Code; compact metrics + stored analysis + Fitness Profile; run cadence ×2) → Session Found? → chainLlm Sonnet 4.6 → Send Explanation (`reply_to_message_id` threads under the tapped message); not-found path sends a static 🤷 reply.
- **Verified e2e:** temp webhook harness (byte-identical branch copies, session 534 — the Jul 15 SWOLF swim): all nodes success, English explanation + drills delivered to Telegram; harness deleted, zero leftovers, all 7 Coach Tri workflows active. Live-tap test message with a real `explain:534` button sent to Arthur — his tap is the final confirmation of trigger routing + spinner + reply threading (same live-only caveat as `/strikes`/`/progress`).
- No BotFather change (buttons need no command registration). Old messages (pre-button) can't be tapped — by design.
- Update script archived at [update-explain-button.js](archive/update-explain-button.js).

### 2026-07-14 — `/progress` Telegram command (am I improving?)
- **Feedback Handler (`gAnJ0r3x0sFxqWxY`):** new `Is /progress?` branch inserted after `Is /training?` — `Get Progress Sessions` (56d, limit 300, `alwaysOutputData`) → `Format Progress` (Code) → `Progress Verdict` (chainLlm + `Progress Verdict Model`, OpenRouter Sonnet 5) → `Send Progress`.
- **Scoreboard logic:** last 28d vs prior 28d, duration-weighted per metric, nulls filtered per-metric. Ride: EF (stored `efficiency_factor`, fallback `avg_power/avg_hr`) + decoupling, ≥10min. Run: pace (min/km), Speed@HR (m/min per bpm — DB `efficiency_factor` is null for runs, computed from `avg_speed_ms/avg_hr`), cadence ×2 (half-spm), ≥10min. Swim: pace/100m from `moving_sec`/`distance_m`, **split Pool vs Open water** (mixing them fakes decline when OW volume rises — verified on live data), no min duration. CTL: latest vs last value before the 28d cut. Arrows ▲▼▬ (<1% = flat), session counts per sport (`n vs n`) for small-sample honesty.
- **Verdict:** one-sentence Sonnet 5 verdict appended as `🧠` line; prompt carries the noise caveats (small n, pool≠OW, group-ride decoupling distorted).
- **Verified e2e** via temp webhook harness (byte-identical node copies, chatId hardcoded, deleted after): 31 sessions → scoreboard correct → verdict generated → Telegram delivered. Prod IF-gate routing is pattern-identical to `/strikes`; live confirmation = Arthur sends `/progress` once.
- **Owed by user:** add `progress` to BotFather `/setcommands` (bot token lives only in n8n credential).
- **Doc drift found:** `.env` does NOT contain `TELEGRAM_CHAT_ID` (docs claim it does); chat id lives in the Feedback Handler `Check Auth` allowlist.
- Update script archived at [update-progress-command.js](archive/update-progress-command.js).

### 2026-07-14 (later) — `/progress` v2: intensity-honest metrics + durability + swim technique + recovery
- **Why:** v1 averaged across all intensities — a harder/hotter recent block made Speed@HR look like fitness decline. Verified on live data: all-runs Speed@HR read **-7.2% ▼**; Z2-only (avg_hr≤150) reads **+9.7% ▲**. Same artifact risk on ride EF (Rapha sprints).
- **Format Progress rewritten:** EF from Z2 rides only (`intensity_factor≤70` — NB stored 0–100 not 0–1 — AND non-Wednesday; HR≤145 fallback when IF null); decoupling from long steady rides only (≥90min, non-Wed); run Speed@HR from Z2 runs only; subset filters show own counts (`1v2`), zero recent matches → "— none this block (was X)" so a broken 80/20 block is visible, not hidden.
- **New sections:** 🏁 Durability — longest ride/run per window vs Erkner demands (90km/21km); 🏊 DPS (m/cycle from `avg_speed_ms×60/avg_cadence`) + SWOLF (pool only; `lengths` column is null so derived from `distance_m/pool_length_m`); 💤 Recovery — Sleep/HRV/RHR 28d avgs from new `Get Progress Wellness` node (ICU `/wellness` 56d, `fullResponse+neverError`, chained BEFORE Get Progress Sessions so both stay single-execution; Format Progress reads it via `$('Get Progress Wellness')` in a try/catch).
- **Verdict prompt** updated with race demands + instruction to call out "none this block" as broken polarization.
- **Verified e2e** via temp webhook harness with real ICU wellness (HRV 50→80 ▲, Sleep 6h24→6h50 ▲): all 6 nodes success, Telegram delivered, temp deleted. Run-only caveat: local `.env` `INTERVALS_API_KEY` still stale (401) from the 2026-04-25 rotation — n8n credential is the working one.
- Update script archived at [update-progress-v2.js](archive/update-progress-v2.js).

### 2026-07-12 (night) — Full e2e verification pass + rest-day branch fix
- **BUG (pre-existing, found during e2e): rest-day Telegram never fired.** When Intervals.icu returned 0 activities (or ZEPP-only, filtered out), the chain died silently at `Get Activities`/`Filter Activities` — 0 items means downstream nodes never run, so `Check Activities Exist → false → Send Rest-Day Telegram` was structurally unreachable. **Fix (Daily Checkin only):** `alwaysOutputData: true` on `Get Activities` + `Filter Activities`, and `Check Activities Exist` leftValue changed to `$input.all().filter(i => i.json && i.json.id).length` so the empty passthrough item doesn't count as an activity. Verified live: 0-activity day now sends 🛌. Backfill intentionally untouched (no rest-day branch; 0 items = correctly silent).
- **E2e matrix, all live:** Daily Checkin (temp trigger → gate passed, date updated, rest-day fired); Backfill (re-analysis of Jul 7 run — readiness in prompt + Tomorrow line, `detected_test` null path); test-detection **positive** path (temp harness with byte-identical node copies + no-op FTP 261 → parse → IF true → regex → PUT 200 → Telegram note; athlete fields byte-identical after); Sunday Planner (wellness line + adherence + racePrep empty at W=9, plan row saved); Weekly Stats (cadence line + week totals); Monthly Review (full run → Telegram). Feedback Handler `/strikes` runs the same code as Weekly Stats' verified `Format Stats` — Telegram trigger rejects synthetic posts, so live confirmation = Arthur sends `/strikes` once.
- `last_coaching_date` reset to 2026-07-11 after tests so the 20:10 cron runs normally tonight. All temp workflows/triggers deleted; verified zero leftovers, all 7 workflows active with errorWorkflow set.

### 2026-07-12 (evening) — Wellness/readiness, auto test detection, cadence trend, race-week module, Monthly Review
Five features shipped in one pass (all deployed via `PUT /workflows`, all verified live same day):
- **Readiness in daily analysis (Daily Checkin `hrSGUqoAwkWQ4gKl` + Backfill `rHIyZMIJNAOqZvM2`):** new `Get Wellness` (ICU `/wellness`, 7d window ending on session date, `fullResponse+neverError`) + `Build Readiness` nodes feed sleep/HRV/RHR vs 7d baselines into the prompt. Readiness colors tone + Tomorrow line only — never the grade. Verified live: re-analyzed the Jul 7 run via Backfill; LLM output "Tomorrow: Easy Z2 ride or full rest — HRV 55 vs 88 avg."
- **Auto test detection → profile update (same two workflows):** prompt `TEST DETECTION` section emits `detected_test` (400m swim TT → CSS; 20min max bike → FTP = 0.95×power; all-out 5K → run threshold; null when in doubt). New branch `Has Test? → Apply Test Update → PUT /athletes/:id → Send Test Update` regex-replaces the value across the 4 free-text athlete fields + Telegram notice. Regexes tested against live field text (percentages + race targets untouched). Verified: normal run → `detected_test` empty, branch skipped.
- **FTP normalized to 261W** across `fitness_profile`/`goal`/`constraints`/`health_status` (was inconsistent 276 vs 261; user chose 261 — "(retest due)" dropped, auto-update owns freshness now).
- **Run cadence trend (Weekly Stats `2W0SIHwzyAWJW62Q` + `/strikes` in `gAnJ0r3x0sFxqWxY`):** session fetch widened to 56d/limit 300, week totals filtered client-side, new `🦵 Run cadence 149 spm (-1 vs prior month · target 175-180)` line — duration-weighted, runs ≥10min, 28d vs prior 28d, **avg_cadence×2 (stored half-spm for runs)**. Verified live via temp trigger.
- **Sunday Planner (`lUcAtn2oxCPkNkJ1`):** new `Get Wellness Week` (14d) → `wellnessLine` + RECOVERY prompt block + Rule 7 extension (short sleep/declining HRV → cap intensity); race-week module (`racePrep`: taper at W=2, race week + `race_plan` output field at W≤1, `🏁 Race plan` Telegram section); `errorWorkflow` finally set. Verified live: plan for Jul 13 generated with focus line reacting to "Sleep 6h28, HRV declining"; racePrep correctly empty at W=9. W≤2 branch first fires ~2026-08-30 — watch it.
- **NEW WORKFLOW: Coach Tri - Monthly Review (`AA2oAY6ZPu5i1c7I`)** — first Sunday of month 19:30 (day≤7 gate), 8-week zoom-out (volume table, CTL, cadence, grades, swim frequency, sleep/HRV month-over-month, trajectory vs race targets) via Opus 4.7 → Telegram. Has `When Called` trigger for manual runs (bypasses gate). Verified live end-to-end; next natural fire Aug 2.
- **Verification technique:** temp webhook bridge workflow (created, repointed per target via PUT, deleted after) + temp `When Called` trigger on Weekly Stats (removed after). Execution node outputs inspected via `GET /executions/:id?includeData=true`.
- **Corrected stale doc fact:** live Intervals.icu basic-auth credential is `ms91wbaCvecB3tqQ` (docs previously said JBZzr0E5U1GSy6OQ).

### 2026-07-12 (later) — Multi-session days: all sessions now analyzed, graded as a day
- **BUG: only one session per day ever analyzed** — user had to `/refresh` (sometimes repeatedly) to get the rest. TWO root causes:
  1. Daily Checkin (`hrSGUqoAwkWQ4gKl`) still had the nested `Loop Over Activities` splitInBatches with loop-back wiring — the same "triplet bug" pattern removed from Backfill in May. **Fix:** node deleted, `Check Activities Exist → Get Activity Details` direct per-item cascade (mirrors Backfill), `Get Activity Details` URL now `{{ $json.id }}`.
  2. **The deeper one, in BOTH workflows:** `Build Trend Stats` + `Build Sport Metrics` Code nodes ran in default `runOnceForAllItems` mode with `.first()` refs and single-item returns — N items in, 1 item out. Everything downstream (streams, LLM, Telegram) ran once regardless of session count. **Fix:** both switched to `runOnceForEachItem` with `.item` pairing. Also `Get Activity Streams` now uses `fullResponse + neverError` so array/empty responses can't split or drop items (a swim's empty torque response previously vanished from the batch on mixed days).
- **Same-day context + fair grading for short sessions** (`Hardcore Analysis` prompt, both workflows):
  - New `OTHER SESSIONS TODAY` section — lists the day's other DB sessions (sport · min · km · grade). `Get Matched Sessions` dropped `has_analysis=1` so just-saved same-run sessions appear (ALREADY MATCHED behavior unchanged — it filters on `plan_session_id`).
  - New `MULTI-SESSION DAYS & SHORT SESSIONS` rules: judge a session as part of the day's whole (short pool + open-water = good swim day), NEVER fail for brevity, short swims (<15min) grade neutrally.
- **Sport normalization in trend/metrics:** `normSport()` in both Code nodes — OpenWaterSwim now gets Swim-family trend stats (7 sessions vs OWS-only before) and swim form metrics.
- **Verified e2e** via temp webhook bridge (deleted after): nulled the Jul 9 pool+OWS pair → one Backfill run analyzed BOTH (2 items through every node, 2 Telegrams), each prompt showed the other session, pool regraded C→B, Jul 11 9-min OWS regraded F→B. Daily Checkin restructure is wiring-identical to Backfill; first live run = tonight's 20:10 cron (error handler alerts if it fails).

### 2026-07-12 — Open-water swims missing from per-sport volume breakdown
- **BUG:** Weekly Stats (`2W0SIHwzyAWJW62Q` `Format Stats`) and `/strikes` (`gAnJ0r3x0sFxqWxY` `Format Strikes`) bucketed minutes into `Run/Swim/Ride/Workout` by exact sport-name match, special-casing only `VirtualRide → Ride`. Intervals.icu labels open water as `OpenWaterSwim`, which ≠ `Swim`, so those minutes never landed on the 🏊 Swim row (they still counted in the total 🔥 hours). Arthur flagged open water "not counted as training." Daily Checkin was unaffected — every `OpenWaterSwim` was saved, analyzed, and graded.
- **Fix:** replaced exact-match with a substring normalizer in both nodes — `swim`→Swim, `run`→Run (checked before ride so VirtualRun works), `ride|bike|cycl|virtual`→Ride, else Workout. Deployed via `PUT /workflows`, both HTTP 200 + active.
- **Verified** against live sessions (week of 2026-07-06): 🏊 Swim 0:43 → 2:56 (5 open-water swims, +2:13 previously invisible). Confirmed live end-to-end via `/strikes` on Telegram same day.
- **Sunday Planner too:** `Build Prompt Context` (`lUcAtn2oxCPkNkJ1`) adherence sport-fallback had the same exact-match gap — added a `normSport()` helper so `OpenWaterSwim` matches a planned `Swim` (and `VirtualRide`/`bike` a `Ride`) when `plan_session_id` is null. Deployed HTTP 200 + active; verified on live week 2026-07-06 data (no regression — this week's swims already matched via persisted `plan_session_id`; the fix covers the null-`plan_session_id` fallback).

### 2026-06-29 (later) — Sunday Planner moved to 20:45 (plan lands last)
- The new weekly plan fired at 20:05, *before* the 20:10 daily recap — odd ordering. Moved Sunday Planner (`lUcAtn2oxCPkNkJ1`) schedule trigger to **20:45**, so the Sunday sequence is daily recap (20:10) → weekly stats (20:30) → next week's plan (20:45). Only the cron minute changed; the `/program` on-demand path is untouched. Deployed via `PUT /workflows`, confirmed active.

### 2026-06-29 — Short swims no longer dropped by the 10-min filter
- **BUG:** Arthur's June 28 open-water swim (mid-ride, COROS, **568s moving / 429m**) was never analyzed or sent. Root cause: `Filter Activities` `moving_time >= 600` floor (a false-start guard) dropped it — 32s under cutoff. Both Daily Checkin and `/refresh` skipped it silently; it had synced to Intervals.icu fine.
- **Fix:** `drop-short` condition in `Filter Activities` rewritten to a boolean expr exempting swims — `(type contains "swim") || moving_time >= 600` — in both Daily Checkin (`hrSGUqoAwkWQ4gKl`) and Backfill (`rHIyZMIJNAOqZvM2`). Ride/run still held to the 10-min floor. Deployed via `PUT /workflows`, both confirmed `active`.
- **Verified end-to-end:** temp webhook→Execute Workflow bridge triggered Backfill; swim now passes the filter → saved (session id 370, OpenWaterSwim) → analyzed (Grade B, "too short + no HR" honest call) → Telegram sent with 📅 prefix. Temp bridge deleted after.

### 2026-06-10 (evening) — Plan adherence loop + CTL trend in Sunday Planner
- **BUG FIX (data layer):** Daily Checkin/Backfill `Save Analysis` had been PATCHing `plan_session_id` for weeks, but `db/server.js` had no such column and it wasn't in `PATCH_FIELDS` — silently dropped. Added column (auto-migrated) + PATCH support. Also: `date_to` filter on `GET /sessions` (the planner was already sending it — silently ignored), `DELETE /weekly-plans/:id`, and removed a leftover test plan row (`week 2099-01-01`) that broke `/weekly-plans/latest`. Deployed via PR #7 + `tricoach-db-deploy-raw`.
- **Sunday Planner (`lUcAtn2oxCPkNkJ1`):** new `Get Last Week Plan` node; `Get Last Week Sessions` widened to a 4-week window (CTL trend); `Build Prompt Context` builds `adherenceSummary` (planned blocks vs done, `plan_session_id` match with sport fallback) + `ctlLine`; prompt gains ADHERENCE + FITNESS TREND blocks and Rule 7 extensions (skipped KEY carries over, declining CTL → consistency over intensity); `Build Plan Telegram` appends `📈 CTL …`.
- **Verified end-to-end** via temp webhook bridge (deleted after): adherence showed `rapha-ride: DONE · Grade B` via persisted plan_session_id, LLM named the carry-over in the focus line, Telegram included the CTL line, plan row for 2026-06-15 saved. Note: the test ran Wednesday so adherence saw a partial week — Sunday's cron run is the first full-data run.
- Update script archived at [update-planner-adherence.js](archive/update-planner-adherence.js); `workflow-sunday-planner.json` re-exported.

### 2026-06-10 (later) — Swim analysis silent failure + Rapha ride intent grading
- **BUG (since Phase 5, 2026-05-11): swims never analyzed.** `Get Activity Streams` returns an empty array for swims (no torque stream) → 0 items → branch dies silently, n8n still reports "success". Sessions saved but `analyzed_at` stayed null (May 18 + June 9 swims affected; rides/runs unaffected). **Fix:** `alwaysOutputData: true` on `Get Activity Streams` in Daily Checkin (`hrSGUqoAwkWQ4gKl`) + Backfill (`rHIyZMIJNAOqZvM2`) — `Build Sport Metrics` already guards empty input. June 9 swim re-analyzed via Backfill (Grade B, delivered). May 18 swim left unanalyzed (outside 7-day window, stale).
- **Rapha ride intent grading.** The June 10 Wednesday Rapha ride was graded C as a "failed Z2" — sprints flagged as zone leakage, torque CV/cadence as mechanical faults. Arthur: Rapha = Z2 base + deliberate sprints in the middle. **Fix in `Hardcore Analysis` prompt (both workflows):**
  - New `Date (weekday):` line in the activity block (Luxon `toFormat('cccc, yyyy-MM-dd')`) — the LLM can't derive weekday from a date.
  - New `SESSION INTENT` section with a **hard Wednesday-ride rule**: Z4/Z5 spikes = designed sprint block (never leakage); torque CV/VI/avg cadence EXCLUDED from grading (group dynamics distort them); grade on Z2 base discipline + effort commitment + HR recovery. Generic surge-pattern rule for other group rides.
  - Lesson: a soft "infer intent" rule did NOT change the output — the rule had to be imperative before the model stopped penalizing sprints. Verified by re-running the same session: C → C → **B "Clean Rapha execution"**.
- **Re-analysis technique:** PATCH session `analysis/analyzed_at/grade` to null, then trigger Backfill via a temporary webhook→Execute Workflow bridge (Telegram trigger rejects synthetic posts with 403 — secret token). Temp workflow deleted after use.
- Memory: [feedback_rapha_ride_intent.md](../../../.claude/projects/-Users-arthurpfalzgraf-Desktop-Projects-TRI-COACH/memory/feedback_rapha_ride_intent.md).

### 2026-06-10 — Audit cleanup: doc/live sync, DB hardening, repo archive
- **Docs synced to live n8n state:** check-ins/backfill run Claude Sonnet 4.6 (`anthropic/claude-sonnet-4.6`), Sunday Planner runs Claude Opus 4.7 (`anthropic/claude-opus-4.7`); schedule times corrected (Daily 20:10, Stats 20:30, Planner Sun 20:05).
- **`db/server.js` hardening:** startup fails if `API_KEY` unset (was: silently unauthenticated); `?limit` clamped to 1–1000; POST/PATCH `/sessions` errors logged server-side, generic message returned (no more raw SQLite errors to clients). Rebuilt + redeployed on VPS.
- **Repo hygiene:** one-off scripts and dead status docs moved to `archive/`; `workflow-daily-checkin.json` re-exported from live; `.claude/` + `.DS_Store` gitignored.

### 2026-06-06 (later) — Erkner 70.3 objective: flex-pool + auto-periodization + 6–8h volume target
- **Goal:** 14 weeks out from Erkner 70.3 (2026-09-13), target 6–8h/week, ramping from a ~3h/week actual base. Athlete data showed two flags: run cadence stuck ~150 spm (target 175–180) and an under-trained swim.
- **Sunday Planner (`lUcAtn2oxCPkNkJ1`):**
  - `Build Prompt Context` Code node now computes **live periodization** from `Race Date`: `weeks_to_race`, derived `phase`, and `weekly_hours_target` (ramp 6→8h over Base weeks, hold 8h Build/Peak, taper 6.5→5→3.5h). Overrides the stale static `Training Phase`.
  - Prompt: profile line now shows phase | weeks-to-race | volume target; the old "generate 6–9 sessions" rule replaced with a **HARD volume rule** (sum of `duration_min` ≈ target ±30min) + "only Rapha pinned (Wed), all else `pinned_day: null`".
- **DB athlete record (`PUT /athletes/1`):**
  - `Constraints` rewritten to a **flex-pool model** — all day restrictions removed (no fixed KEY days, no Mon/Sun rest rules, no Fri-eve block, no weekday/weekend duration caps). Only Wednesday Rapha stays pinned. Durations now sized by session type. Resource caps kept (pool/treadmill, max 2 runs & 2 swims/wk).
  - `Training Principles`: removed the Tue/Wed/Fri-KEY-day line and the Sat-pinned long-ride line (now "any day"). Polarized 80/20, weekly bricks from Build, cadence 175–180, swim priority all retained — these already drive the prompt, so no prompt duplication.
- **Weekly Stats (`2W0SIHwzyAWJW62Q`):** `Format Stats` appends a day-aware 6–8h volume nudge (see workflow 1d).
- **Deploy:** all via REST API (`PUT /athletes/1`, `PUT /workflows/{id}` ×2) — HTTP 200 each, both workflows confirmed `active`.
- **Verified:** DB rewrite + deployed node content via GET; periodization formula via node; **Weekly Stats nudge end-to-end** against live sessions (rendered `⚡ 4.4h to go for your 6h floor — 1 day left.`). NOT verifiable from CLI: the Planner's live LLM output — local `OPENROUTER_API_KEY` is dead (401) and the n8n public API can't trigger runs (405). Exercised by the next Sunday cron or a `/program`.
- **Files:** CLAUDE.md (this entry + Planner/Weekly-Stats sections); `workflow-sunday-planner.json` re-exported from live (was a stale Airtable export).
- **Follow-up (same day):** swim sessions simplified per athlete feedback — `Training Principles` swim block rewritten to "keep it simple" (building warm-up → one main set at race pace, default 8x150 @ 1:58/15s → short cool-down; no drill alphabet; 400m TT every 4-6 weeks as the only test) and the prompt's swim example updated to match. See memory `feedback_simple_sessions.md`.

### 2026-06-06 — Strava deprecation (legacy workflow deleted)
- **Trigger:** Strava Developer Program update (effective 2026-06-30) requires a Strava subscription for Standard Tier API access; 2027 introduces base URL migration to `api-v3.strava.com`.
- **Action:** Deleted n8n workflow `Q2KE0XGsc8NWLY8V` ([ARCHIVED] Coach Tri - Daily Checkin Strava). It had been inactive since Intervals.icu became primary in Jan 2026.
- **Kept dormant:** athlete columns `strava_access_token`, `strava_refresh_token`, `strava_id`; `sessions.source='strava'` value. No migration — schema cost is zero.
- **Cleaned:** removed Strava section from CLAUDE.md, dropped Strava IDs from Quick Reference, retagged Error Handler "Wired to" line.
- **Not built:** Strava's official MCP (launches 2026-06-01, included with subscription) could later be an interactive Telegram layer for historical Strava queries — Intervals.icu remains source of truth for the automated pipeline.

### 2026-05-11 — Phase 5: Sport-specific form metrics
- **Two new nodes** added to Daily Checkin (`hrSGUqoAwkWQ4gKl`) and Backfill (`rHIyZMIJNAOqZvM2`):
  - **Get Activity Streams** — HTTP GET `https://intervals.icu/api/v1/activity/{id}/streams?types=torque`. Tolerates errors (`onError: continueRegularOutput`) so non-cycling sports don't break the flow.
  - **Build Sport Metrics** — Code node, sport-aware. Outputs `sportMetrics` string consumed by the prompt:
    - **Run**: cadence (×2 → spm), stride length, pace, sport-science targets (170-180 spm, 0.85-1.10m stride at Z2). Explicit note that Running Dynamics (GCT, oscillation, vertical ratio) are NOT available on COROS PACE 3 wrist-only.
    - **Swim**: stroke rate, distance per stroke, pool dimensions, **computed SWOLF** = seconds per length + strokes per length (derived from moving_time, lengths, SR). Targets: SWOLF <38 strong, DPS 1.4-1.8m freestyle.
    - **Ride**: `icu_cadence_z2`, `polarization_index`, anaerobic kJ above FTP, **torque variability CV** computed from the per-second torque stream. Explicit note that L/R balance + pedaling smoothness % NOT available — SRAM Apex AXS is a single-sided crank-arm meter.
- **Hardware gap documented in the prompt itself** so the LLM cannot hallucinate metrics we don't have. To unlock fuller form coaching, hardware upgrade paths:
  - Running Dynamics → COROS POD 2 (~€150) or Stryd (~€220)
  - True L/R balance + pedaling smoothness → dual-sided meter (Favero Assioma DUO ~€650, Garmin Rally)
- **Prompt size:** 9453 → 10693 chars. Still within Sonnet 4.6 budget.
- **Form coaching rules** added: cadence prescriptions when <165 spm, stroke-economy push when SWOLF >40, pedaling consistency comment when torque CV >0.40. Honest "do NOT invent missing metrics" rule.
- **Files touched:** [phase5-sport-metrics.js](archive/phase5-sport-metrics.js), CLAUDE.md.

### 2026-05-10 (later) — 30-day trends + weather/elevation context + garbage filter
- **30-day trend context** added to Daily Checkin (`hrSGUqoAwkWQ4gKl`) and Backfill (`rHIyZMIJNAOqZvM2`).
  - Two new nodes: `Get Trend Sessions` (HTTP GET `/sessions?date_from=today-30d&has_analysis=1&wrap=1`) and `Build Trend Stats` (Code node — filters by current sport, computes count, avg duration/distance/TSS/HR/power/decoupling/EF, longest session, grade distribution).
  - Inserted between `Get Matched Sessions → Hardcore Analysis`. Outputs `trendSummary` string consumed by the prompt as `{{ $json.trendSummary }}`.
  - Sport filter happens client-side in Build Trend Stats (kept Tricoach DB API unchanged — `?sport=` not added).
- **Weather + elevation in prompt** — `total_elevation_gain`, `average_temp`, `average_wind_speed` (with optional headwind%) now expressed in the metrics block. Prompt rules updated with "CONDITIONS-AWARE FLAGGING" section: low cadence on a ride with >500m climbing is *expected*, HR drift at >28°C is *expected*, etc. Stops the bot from flagging environmental noise as athlete failures.
- **Trend usage rule** — "Use trend deltas for color when meaningful (>5% or notable). Don't force mentions. Trend is color, not currency — does NOT change the grade rubric."
- **Filter Activities — added `distance > 0`** to both workflows. Catches the empty-record case (id=224 was a 15s zero-distance Wahoo recording). Combined with the existing `moving_time >= 600` filter, drops false starts and empty recordings before analysis.
- **Verified empirically:** ICU `/athlete/{id}/activities` list response includes `moving_time`, `distance`, `total_elevation_gain`, `average_temp`, `average_wind_speed`, `headwind_percent` directly on each item. The 16-item list for 2026-05-10 shows item[0] (real ride) keeps, item[1] (15s, null distance) drops, item[2] (5min, 1.88km) drops via moving_time. Confirms filters work.
- **Files touched:** [update-trend-and-context.js](archive/update-trend-and-context.js) (one-off update script), CLAUDE.md (this changelog).
- **Prompt size:** 6142 → 8074 chars. Still well within Sonnet 4.6 context budget.

### 2026-05-10 — Daily analysis decoupled from weekly plan
- **Hardcore Analysis prompt rewritten** in workflows `hrSGUqoAwkWQ4gKl` (Daily Checkin) and `rHIyZMIJNAOqZvM2` (Backfill) — both shared the same prompt verbatim and got the same rewrite.
- **Why:** production output graded a 2.5h / 70km Z2 ride as "C — No planned ride existed this week". User flagged this as scolding-for-training. The plan was never meant to be a contract; the bot inherited that framing from earlier prompt iterations.
- **What changed:**
  - Grade now reflects **session quality vs fitness profile** (zones held, pacing, cadence, drift, decoupling) — NOT plan adherence.
  - Removed the `⚠️ Off-plan — ` prefix and all "off-plan", "deviated from plan" language from the prompt rules.
  - Plan still passed to LLM as soft context — the prompt explicitly states "indicative, not a contract" and instructs the model to default to silence about the plan.
  - `plan_session_id` matching preserved for tracking only — has zero bearing on grade or message tone.
  - JSON output schema unchanged (`{plan_session_id, grade, message}`) so Parse Grade → Save Analysis → Send Telegram plumbing works as-is.
- **Files touched:** [update-prompt-no-plan-grading.js](archive/update-prompt-no-plan-grading.js) (one-off update script), CLAUDE.md (Workflow 1b output style + AI Coaching Logic section), [feedback_no_plan_grading.md](../../../../.claude/projects/-Users-arthurpfalzgraf-Desktop-Projects-TRI-COACH/memory/feedback_no_plan_grading.md) (memory).
- **Drafts pushed via PUT** — both workflows show `active=true` against the previous version. **Manual activation required** in n8n UI for each (click into workflow → Save) so draft becomes the running version. URLs:
  - https://n8n.arthurpfz.com/workflow/hrSGUqoAwkWQ4gKl
  - https://n8n.arthurpfz.com/workflow/rHIyZMIJNAOqZvM2
- **Verification pending:** manual execution test in n8n UI on a recent session, plus one Daily Checkin scheduled run at 20:10 Berlin.

### 2026-05-01 (later) — `/strikes` + `/training` Telegram commands
- Extended Coach Tri - Feedback Handler with two more inline command branches:
  - **`/strikes`** — clones Weekly Stats workflow's Code aggregation (no sub-workflow call). Returns running-week 🔥 per hour + per-sport breakdown, on demand instead of waiting for the 20:30 daily cron.
  - **`/training`** — `GET /weekly-plans?athlete_id=1&week_start_date=<this Monday>` then formats Mo-Su days as a single Telegram message with the week's Focus header.
- Routing chain now: Check Auth → Is /refresh? → Is /strikes? → Is /training? → Is Feedback? → drop. Each command branch uses the same `$('Telegram Trigger').item.json.message.chat.id.toString()` pattern for replies.

### 2026-05-01 — `/refresh` Telegram command + Save Session upsert fix + VPS Health retry
- **NEW WORKFLOW:** Coach Tri - Backfill (`rHIyZMIJNAOqZvM2`) — manual catch-up for late-uploaded activities. Triggered by `/refresh` on CroissantTri bot. Pulls last 7 days from Intervals.icu, filters ZEPP, runs analysis only for sessions where `analyzed_at` is null, sends one Telegram per new analysis with 📅 date prefix, ends with "✅ Refresh complete." Idempotent — safe to spam.
- **Coach Tri - Feedback Handler updated:** added `Is /refresh?` IF gate before existing `Is Feedback?` branch. Routes `/refresh` to Backfill via Execute Workflow node, then sends "✅ Refresh complete." after Backfill returns. Single bot, single webhook, dual-purpose.
- **DB BUG FIX:** `POST /sessions` was clobbering `analyzed_at` and `analysis` on every re-upsert because `ON CONFLICT DO UPDATE SET` blindly copied all columns. Daily Checkin worked anyway (it always re-analyzes after saving), but `/refresh` would have lost idempotency. Fixed: introduced `PRESERVE_ON_UPSERT` set in `server.js` (analysis, analyzed_at, grade, rpe, notes, user_feedback, user_feedback_at). Also changed POST response from `{id}` to `{id, analyzed_at}` so the workflow can short-circuit downstream when the session is already analyzed. Image rebuilt + redeployed (`docker compose up -d --build`).
- **VPS HEALTH MONITOR:** SSH node now retries 3× with 30s wait. Diagnoses the 06:00 2026-04-29 failure as a transient `ssh2 client-timeout` (n8n SSH client couldn't open a session within the 20s window — likely `unattended-upgrades`/`cron-apt` momentarily hammering sshd). One alert across the workflow's entire history; not a real outage.
- **Triplet bug encountered + fixed during build:** initial Backfill design used a nested `splitInBatches` v3 for activities, mirroring Daily Checkin. With >1 activity, the loop-back wiring (`Loop Over Activities out1 → Get Activities`) accumulated items across cycles — Get Activities re-fetched the same 12 activities each loop tick, Filter passed 3 each time, and on cycle 4 splitInBatches dumped all 9 accumulated items at once. Result: 3 Claude analyses for the same Wednesday ride. Daily Checkin doesn't trip this because it almost always has 1 activity per day. Fix: removed the inner loop entirely; n8n's natural per-item cascade handles iteration cleanly.
- Files touched: `db/server.js` (PRESERVE_ON_UPSERT + RETURNING analyzed_at), n8n workflows (Backfill created, Feedback Handler patched, VPS Health Monitor patched).

### 2026-04-25 (evening) — Public surface cleanup + secret incident
- **🔐 SECURITY INCIDENT — RESOLVED:** Public `claude.md` (lowercase, original repo init 2026-04-13) had been leaking live secrets for ~12 days. Found during a portfolio audit.
  - **Exposed:** Strava Client Secret, Intervals.icu API Key, VPS IP `187.124.8.143`, Telegram chat ID, n8n cloud URL, internal credential/workflow IDs.
  - **Rotated** in dashboards: Strava client secret + Intervals.icu API key (both 2026-04-25 ~20:00 Berlin). n8n API key intentionally NOT rotated (low blast radius).
  - **Purged** from history with `git-filter-repo --replace-text` across all 14 commits on all 4 branches. Every SHA changed; force-pushed to `origin`. Original commit `1a4c039` is still accessible via the GitHub API for ~90 days (dangling-commit window) — rotation is the actual protection, purge is hygiene.
  - **No forks** of the repo existed at the time of purge.
  - **gitleaks 8.30.1** installed via brew + pre-commit hook in `.git/hooks/pre-commit`. Scans staged content before every commit. Hook is currently NOT tracked (lives in `.git/hooks/`); move to `.githooks/` + `git config core.hooksPath .githooks` to share across machines.
  - **Local `claude.md`** now uses env-var refs (e.g. `see .env (TELEGRAM_CHAT_ID)`) instead of literal values. Committed.
  - **`backfill-sessions.js`** now requires `INTERVALS_API_KEY` in env (no fallback default).
  - **Still owed by user:** update local `TRI COACH/.env` with new Strava + ICU values; update n8n credential `JBZzr0E5U1GSy6OQ` (ICU); update Strava workflow node (`Q2KE0XGsc8NWLY8V`); `PUT /athletes/1` on tricoach-db to write new ICU key (otherwise Daily Check-in will 401).

- **PUBLISHED:** [`tricoach-db`](https://github.com/Arthurpfz/tricoach-db) as a standalone public repo. Clean copy of `db/` with proper README explaining the migration story (Airtable → self-hosted SQLite). Lives alongside the existing in-repo `db/` mirror — they're the same code; the standalone version exists for portfolio visibility and reuse.

- **REWROTE:** `tri-coach` README from scratch. Was leftover "N8N Workflow Manager" scaffolding from initial commit; now a proper architecture diagram, sample Telegram output, stack table, design philosophy. Cross-links to `tricoach-db`.

### 2026-04-25 — Sessions persistence + Weekly Stats
- **DEPLOYED:** Daily Checkin now persists workouts + analysis to `sessions` table
  - Redeployed `tricoach-db` container with extended schema (45+ session columns) and new `PATCH /sessions/:id` endpoint
  - Fixed upsert bug: `ON CONFLICT(athlete_id, intervals_id)` now includes the partial-index `WHERE intervals_id IS NOT NULL` clause SQLite requires
  - **Backfill:** ran [`backfill-sessions.js`](./backfill-sessions.js) for 2026-02-25 → 2026-04-25 → 12 clean sessions imported (idempotent via upsert)
  - **Workflow `hrSGUqoAwkWQ4gKl`:**
    - `Filter Activities` node added — drops all `source == 'ZEPP'` (armband records overlap COROS/WAHOO recordings, causing duplicate analyses)
    - `Save Session` and `Save Analysis` HTTP nodes added in flow `Get Activity Details → Save Session → ... → Hardcore Analysis → Save Analysis → Send Telegram`
    - Rest-day branch wired: `Check Activities Exist → false → Send Rest-Day Telegram`
    - `Hardcore Analysis` prompt rewritten — Telegram-native bulleted output (sport emoji header · Grade · 3 bullets · Tomorrow · Watch), plain text, ~6 lines, no markdown
  - **NEW WORKFLOW:** Coach Tri - Weekly Stats (`2W0SIHwzyAWJW62Q`) — daily 20:30 cumulative weekly volume Telegram (🔥 per hour + per-sport breakdown)
  - **REMOVED:** SANDBOX Daily Checkin v2 (`YwxiGs57HWnPdseR`) — its streams/wellness/intervals enrichment was not adopted into prod; deleted both n8n workflow and local `sandbox-daily-checkin-v2.json`

### 2026-04-22
- **MIGRATED:** Airtable → self-hosted SQLite REST API (`tricoach-db`)
  - **Reason:** Airtable PAT/OAuth blocked at account level, $30/mo wasted
  - **Service:** Node 20 + Express + `better-sqlite3`, deployed at `/data/tricoach-db/` on Hostinger VPS
  - **Public URL:** `https://coach-db.arthurpfz.com` (Traefik + LetsEncrypt)
  - **DNS:** A record on Netlify DNS (domain `arthurpfz.com`)
  - **n8n:** Created credential "Tricoach DB" (`6GNzKYNE1JAz77RL`, httpHeaderAuth)
  - **Workflows updated:** Daily Checkin, Sunday Planner, SANDBOX — all Airtable nodes replaced with HTTP Request nodes
  - **Trick:** API response uses Airtable-compatible field names so AI prompt expressions didn't need editing
  - **Data migrated:** 1 athlete + 16 weekly plans via `./db/migrate.js` (idempotent, can re-run)
  - **Relay:** Added `tricoach-db-status`, `tricoach-db-logs`, `tricoach-db-restart` operations
  - **Verified:** All 5 API paths (GET/PUT/POST) via HTTPS end-to-end
  - **Airtable cancellation:** safe after one successful scheduled run of each workflow

### 2026-04-18
- **DEPLOYED:** Idempotency gate + error handler wiring across all daily-checkin workflows
  - New workflow: **Coach Tri - Error Handler** (ID: `psyVgPiGJoO5QOa4`) — Error Trigger → Telegram alert
  - Wired `settings.errorWorkflow = psyVgPiGJoO5QOa4` on all 3 main workflows
  - New Airtable field: **Last Coaching Date** (`singleLineText`, ID `fldLdvY3ZOiTuXkuy`) on Users table
  - Added `Already Coached Today?` IF node as first gate after Loop Over Users in all 3 workflows — short-circuits if `Last Coaching Date` == today
  - On Intervals.icu + SANDBOX workflows: moved `Update Coaching Date` to immediately after the idempotency gate (before `Get Activities`), so date is written on rest days too
  - Fixed `Get Activities` URL in ICU workflows to use `$('Loop Over Users').item.json['Intervals.icu Athlete ID']` (absolute reference survives node reordering)
  - **Source branch:** `claude/review-tri-coach-n8n-XpXqM` in `Arthurpfz/tri-coach`
  - **Known n8n behavior:** `settings.errorWorkflow` only fires on automated (schedule/webhook) runs, not manual executions. Validated indirectly — first live test will be next scheduled run failure.

### 2026-01-25
- **DEPLOYED & TESTED:** Intervals.icu Integration
  - **Final Workflow ID:** hrSGUqoAwkWQ4gKl
  - **Final Credential ID:** JBZzr0E5U1GSy6OQ (HTTP Basic Auth)
  - **Status:** Active and fully tested with real activity data

  **Integration Details:**
  - Integrated Intervals.icu API for full FIT file data access
  - Upgraded AI model: Claude 3.7 Sonnet (from 3.5 in Strava workflow)
  - Enhanced analysis framework (6-10 sentences vs 4 sentences)
  - Schedule: Daily 20:10 Europe/Berlin
  - Added Airtable fields: `Intervals.icu Athlete ID` (i492254), `Intervals.icu API Key`

  **Technical Analysis Capabilities:**
  - Power analysis (avg, normalized, VI, max, decoupling, pacing strategy)
  - Cardiovascular metrics (cardiac drift, efficiency factor, HR zone distribution)
  - Cadence assessment (consistency, sport-specific targets: 170-180spm run, 85-95rpm bike)
  - Training load analysis (TSS, intensity factor, TRIMP)
  - Interval structure detection and quality assessment across reps
  - Training phase contextualization
  - Execution grading (A/B/C/F vs planned workout)

  **Issues Encountered & Resolved:**
  1. Missing credential reference → Created HTTP Basic Auth credential via API
  2. URL construction with spaces → Added `.trim()` to athlete ID field reference
  3. Type conversion error (string vs number) → Enabled type validation in Check Activities node
  4. Check Activities condition always false → Changed from `{{ $json.length }}` to `{{ $input.all().length }}`
  5. Wrong node reference in URL → Fixed to use `{{ $('Loop Over Users').item.json['...'] }}`
  6. 403 Forbidden errors → Recreated credential with correct ID
  7. Strava API blocking issue → Identified that Intervals.icu API blocks Strava-sourced activities
  8. Workflow redeployment losing manual fixes → Stopped redeploying, fixed issues in JSON before final deploy

  **Data Source Discovery:**
  - Intervals.icu API blocks access to Strava-sourced activities
  - Solution: Disconnected Strava from Intervals.icu, connected Zwift directly
  - Supported sources: Direct device uploads (COROS, Wahoo, Garmin, Zwift direct)

  **Deployment Scripts Created:**
  - `test-intervals-icu.js` - API connection test
  - `recreate-credential.js` - Credential management
  - `fix-all-issues.js` - Multi-issue fix deployment
  - `final-redeploy.js` - Final working deployment

  **Documentation:**
  - Added Intervals.icu Integration section to CLAUDE.md
  - Documented data source requirements and Strava limitation
  - Updated workflow IDs and credential references
  - Added troubleshooting notes for future reference

### 2026-01-24
- **FIXED:** Daily Check-in 401 Strava Authorization Error
  - Issue: "Get Activities" node used expired token from Airtable
  - Fix: Updated to use freshly refreshed token from "HTTP Request" node
  - Published workflow version aa1d3cdb (version counter: 24)
- Connected to N8N Cloud instance
- Created local Node.js API client
- Generated workflow analysis documentation
- Added troubleshooting section to claude.md

### 2026-01-18
- Updated Daily Check-in workflow (last update)
- Updated Sunday Planner workflow (last update)

### 2026-01-07
- Activated Daily Check-in workflow version 32386d34

### 2026-01-05
- Activated Sunday Planner workflow version ca59f26f

### 2026-01-03
- Created both workflows
- First successful workflow execution (Sunday Planner)

---

## Quick Reference

### Important IDs
- **N8N Base URL:** https://n8n.arthurpfz.com/api/v1
- **Tricoach DB URL:** https://coach-db.arthurpfz.com
- **Tricoach DB path on VPS:** /data/tricoach-db
- ~~**Airtable Base:** appw0Xd3T54okfaXa~~ — migrated to Tricoach DB 2026-04-22
- **Users Table:** tblK8jxVIxuFi9H8Z
- **Weekly Plans Table:** tblJ0UHyJ1drXv97F
- **Daily Check-in Workflow (Intervals.icu):** hrSGUqoAwkWQ4gKl
- **Weekly Stats Workflow:** 2W0SIHwzyAWJW62Q
- **Backfill Workflow (/refresh):** rHIyZMIJNAOqZvM2
- **Feedback Handler Workflow:** gAnJ0r3x0sFxqWxY
- **Error Handler Workflow:** psyVgPiGJoO5QOa4
- **Sunday Planner Workflow:** lUcAtn2oxCPkNkJ1
- **Monthly Review Workflow:** AA2oAY6ZPu5i1c7I
- **Telegram Chat:** see `.env` (`TELEGRAM_CHAT_ID`)
- **Last Coaching Date field ID:** fldLdvY3ZOiTuXkuy
- **Intervals.icu Athlete ID:** i492254

### Useful Commands
```bash
# Test N8N connection
npm test

# Run workflow examples
npm run examples

# Analyze workflow structure
node analyze-workflows.js

# Troubleshooting commands
node check-executions.js      # Check recent execution status
node debug-execution.js        # Get detailed execution errors
node check-versions.js         # Compare draft vs active versions
```

---

## Notes

- Both workflows are currently **ACTIVE** and running in production
- System timezone: **Europe/Berlin**
- Primary use case: Personal triathlon training for Ironman preparation
- MVP status: Functional and actively used, ready for enhancements

---

*Last Updated: 2026-09-26 (Erkner 2026 baseline + 2027 targets: swim <2:00/100m · bike 36 km/h · run <5:00/km)*

### 2026-11-07 — Model benchmark + lost weekly plan (fixed)
- **Lost plan:** the 2026-11-01 Sunday Planner run failed at `Create a record` ("undefined is not valid JSON"): Opus 4.8 wrote the plan with trailing commas, `Parse Json` returned `plan: null`, so no plan for the week of 2026-11-02 reached coach-db. Fix: `Parse Json` now does `.replace(/,(\s*[}\]])/g, "$1")` before `JSON.parse` (re-parsed the failed output: 6 sessions, OK).
- **Benchmark** (real prompts from the last runs, blind-graded by Opus 5.5 and GPT-6.1 Sol Pro): Daily — Opus 5.5 8-9/10 vs Sonnet 5 4-6 (Sonnet 5 invented a group-ride pattern and skipped the torque/cadence rule). Planner — Sonnet 5.5 7-8 and Opus 5.5 7-9 vs Opus 4.8 3-6 (over the 6h ±30min target, long-run HR above Z2). Switched Daily → Opus 5.5 (~$0.056/run), Planner → Sonnet 5.5 (~$0.04/run). Backfill, Feedback Handler and Monthly Review unchanged.

### 2026-12-13 — Bike squeezed out of weekly plans (fixed in the rules, not the code)
- **Symptom:** planned bike fell from ~3.5h/week (Nov) to 2h, 0 (Dec 7 NY week, correct: week note said no bike), then 1.5h for Dec 14 (25% of 6h).
- **Root cause:** the vault principles page (`vault/wiki/triathlon-principles.md`, read live by the planner's `Read Principles` SSH node) fixed every sport's amount except the bike (2 swims + "spare time to the swim", 3 runs, weekly strength), so at the 6h floor the bike got the leftovers. Tired weeks made it worse: the single allowed hard session always went to the CSS swim.
- **Fix (page + athlete record, no workflow change):** §4 bike gets ~40% of weekly time and 2+ rides; the third run is optional below ~7h; one-hard-session weeks alternate the CSS swim and the bike sweet spot; the §2 "third swim" line that clashed with the 2-swim pool cap was removed. `PUT /athletes/1` brought Goal/Constraints/Training Principles/Health Status in line with the page (dropped the stale weeks-out line, "5K threshold 4:47" → 5K pace 4:47 + threshold 5:10, run = durability first, Health Status `Last updated` reformatted so `Apply Test Update`'s regex can bump it).
- **Verified:** planner rerun via a temp webhook bridge (exec 2101, bridge deleted) — the prompt carried the new rule and the Dec 14 plan came out at 2 rides / 150 min / 39% bike, sent to Telegram. The DB edits were re-read and asserted after the PUT. The swim/bike hard-session rotation first applies at the 2026-12-20 cron.

### 2026-12-28 — COROS changed its MCP tools (watch sync + swim rep check fixed)
- **Symptom:** "COROS watch sync problem" under the Dec 20 and Dec 27 plans. COROS removed `queryFitnessAssessmentOverview` ("Unknown tool"); the replacement is `queryEvoLab` (default `section=overview`), same text output. The other 5 tools we call still exist.
- **Same update, silent:** pool reps moved from lap group 2 to group 1 (mixed with single lengths), so the CSS 200s rep check found no reps. `check_swim` now takes 200 m laps with `mode == 2` (work rep; 4 = warm-up, 3 = rest) from any group. Runs still use group 2.
- **Verified on the VPS:** sync `ok: true`; the Dec 15 swim gives the same 3 reps (4:18 / 4:23 / 4:24) as before the change.
- **If it breaks again:** run `/opt/workbench/coros.sh list-tools --refresh` and compare names; the real error is in the SSH node's `stderr`.
