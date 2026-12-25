# Gather

Find the day that works for everyone in a big group, without a week of back-and-forth in the group text.

1. **Create an event**, one step at a time: its name, whether you're the host, the days, about how long, and any details. A host marks the days (and hours) they're free, and those are the only days guests can choose. Someone setting it up for others picks the possible days. No account.
2. **Share the link** to your family or friends group text. On a phone the **Share link** button opens the share sheet; on a computer it copies the link.
3. **Everyone taps the days they're free.** Guests type their name the first time, or pick it from the list when they come back (on any device). They see a calendar shaded by how many people are free each day, and can add a note to a day, like "only after 4pm". **I'm done** shows them what they picked and where things stand.
4. **Gather picks the best day as answers come in:**
   - the **earliest** day that works for **everyone** who has responded, or, if there is none,
   - the day(s) the **most** people can make; ties are all shown.
5. **The organizer locks in a date** with details (time, place, what to bring). It shows at the top of the event page, and Gather writes a ready-to-send announcement to share back to the group text.

Works on phones and desktops. On a phone the day details slide up from the bottom; on a desktop they sit beside the calendar. The page refreshes itself every 15 seconds so you see others' answers arrive.

## Run it

Needs Node.js 22.13 or newer (it uses Node's built-in SQLite, so there's nothing to compile).

```bash
npm install
```

```bash
npm start
```

Then open http://localhost:3000. Run the tests with `npm test`.

| Variable | Purpose |
| --- | --- |
| `BASE_URL` | Public address used in share links, e.g. `https://gather.example.com` |
| `DATABASE_PATH` | SQLite file (default `data/scheduler.db`) |
| `PORT` | Default 3000 |
| `EVENTS_PER_HOUR` | Optional. New events allowed per internet address per hour (default 30) |

## Deploy

**Free, always-on hosting on Google Cloud:** follow the step-by-step guide in [deploy/GOOGLE-CLOUD.md](deploy/GOOGLE-CLOUD.md). A script sets up the server, HTTPS and nightly backups.

Any other host that runs a Node or Docker app with a persistent disk will do (Render, Railway, Fly.io, a small VPS). The only state is the SQLite file, so mount a volume at `/data`:

```bash
docker build -t gather .
```

```bash
docker run -p 3000:3000 -v gather-data:/data gather
```

## How identity works (and its trade-offs)

- **Nobody signs in.** The event link is the invitation: anyone who has it can see the calendar and add their days.
- **The organizer** is whoever created the event. That browser keeps the event's secret organizer key. A private **organizer link** (shown after creating, and on the organizer page) carries the key to other devices; anyone with it can edit or delete the event, so it shouldn't go to the group. Lost it? On the server, `deploy/gather events` lists every event with its organizer link.
- **Guests**: their browser remembers the name they picked. On a new device they pick their name from the list again.
- Because names aren't passwords, a guest could in principle pick someone else's name and change their days. That's the price of zero friction, and fine for family plans. The organizer can remove mistaken or duplicate entries.

## Code map

- `src/scheduling.js`: date helpers and the best-date rule
- `src/app.js`: the HTTP API (events, joining, marking days, organizer tools)
- `src/db.js`: SQLite schema; older databases (email invites, circles) are upgraded automatically, keeping events and answers
- `src/cli.js`: maintenance commands (`events`, `organizer-link`)
- `public/`: the front end (plain HTML, CSS and JavaScript, no build step)
- `test/`: `node --test` suites for the rule, the API and the database upgrade
