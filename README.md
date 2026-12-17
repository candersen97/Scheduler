# Gather

Find the day that works for everyone in a big group, without a week of group texts.

1. **Organizers set up a circle**: one family or group, with its own private address book, sub-groups (like "Andersen side" or "Cousins") and events. Organizers sign in with an emailed link; there are no passwords. A circle can have several organizers.
2. **An organizer creates an event** with a date range ("Dec 18 – Jan 3") and invites people: tap a group to invite everyone in it, or pick people one by one.
3. **Everyone gets an email link.** Guests never sign up: they pick their name (or type it, if they're new), see a calendar shaded by how many people are free each day, and tap the days that work. Each day can carry a note like "only after 4pm".
4. **Gather picks the best day as answers come in:**
   - the **earliest** day that works for **everyone** who has responded, or, if there is none,
   - the day(s) the **most** people can make; ties are all shown.
5. **The organizer locks in a date** with a message (time, place, what to bring) and Gather emails everyone.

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

## Email

Without email settings the app still works: messages are printed to the server log, and the organizer can copy the event link and text it around. To really send email, set SMTP settings (see `.env.example`). With Gmail, turn on 2-step verification and create an [app password](https://myaccount.google.com/apppasswords); for larger families a service such as Postmark, Resend, Mailgun or SendGrid is more reliable and all offer SMTP.

| Variable | Purpose |
| --- | --- |
| `BASE_URL` | Public address used in email links, e.g. `https://gather.example.com` |
| `SMTP_URL` or `SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS` | Outgoing mail server |
| `MAIL_FROM` | From address, e.g. `"Family Calendar <you@gmail.com>"` |
| `ORGANIZER_PASSCODE` | Optional. Required to start a new circle, so strangers can't use your server to send email. Guests never need it. |
| `DATABASE_PATH` | SQLite file (default `data/scheduler.db`) |
| `PORT` | Default 3000 |

## Deploy

**Free, always-on hosting on Google Cloud:** follow the step-by-step guide in [deploy/GOOGLE-CLOUD.md](deploy/GOOGLE-CLOUD.md). A script sets up the server, HTTPS, Gmail sending and nightly backups.

Any other host that runs a Node or Docker app with a persistent disk will do (Render, Railway, Fly.io, a small VPS). The only state is the SQLite file, so mount a volume at `/data`:

```bash
docker build -t gather .
```

```bash
docker run -p 3000:3000 -v gather-data:/data --env-file .env gather
```

## How identity works (and its trade-offs)

- **Organizers** sign in by entering their email and tapping the link Gather emails them (valid for 60 minutes, once). That browser stays signed in for a year of use. Each circle's people, groups and events are visible only to its organizers.
- **Guests** never sign in. Their invite link (or the event's share link) lets them pick their name and mark days. Their browser remembers them; on a new device they pick their name from the list again.
- Because guest names aren't passwords, a guest could in principle pick someone else's name and change their days. That's the price of zero friction, and fine for family plans. Email addresses are never shown on the public event page.
- When a guest answers through their invite, Gather fills in their name in the address book only if the organizer hadn't given one, so organizers' names are never overwritten.
- Locked out (say, email isn't working)? On the server, `deploy/gather signin-link you@example.com` prints a sign-in link, and `deploy/gather add-organizer you@example.com` makes someone an organizer.

## Code map

- `src/scheduling.js`: date helpers and the best-date rule
- `src/app.js`: the HTTP API (sign-in, circles, people and groups, events, joining, marking days)
- `src/db.js`: SQLite schema and migrations (existing data moves into circles automatically)
- `src/cli.js`: maintenance commands (`circles`, `add-organizer`, `signin-link`)
- `src/mailer.js`: SMTP sending and email templates
- `public/`: the front end (plain HTML, CSS and JavaScript, no build step)
- `test/`: `node --test` suites for the rule and the API
