# Gather

Find the day that works for everyone in a big group, without a week of group texts.

1. **An organizer creates an event** with a date range ("Dec 18 – Jan 3") and picks people to invite from a saved address book (or adds new emails, which are remembered for next time).
2. **Everyone gets an email link.** No accounts: they type their name, see a calendar shaded by how many people are free each day, and tap the days that work. Each day can carry a note like "only after 4pm".
3. **Gather picks the best day as answers come in:**
   - the **earliest** day that works for **everyone** who has responded, or, if there is none,
   - the day(s) the **most** people can make; ties are all shown.
4. **The organizer locks in a date** with a message (time, place, what to bring) and Gather emails everyone.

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
| `ORGANIZER_PASSCODE` | Optional. Required to create events and see the address book. Guests never need it. |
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

There are deliberately no logins:

- Your browser remembers who you are for each event. If you open the link on another device, type the same name and you continue as that person. Invite links also reconnect you automatically.
- The organizer gets a private link (also emailed to them) for inviting more people, sending reminders, removing duplicate entries and locking in the date.
- Because names aren't passwords, someone could in principle edit another person's days by typing their name. That's the price of zero friction, and fine for family plans. Email addresses are never shown on the public event page.
- The address book is shared across the whole site. If the site is public, set `ORGANIZER_PASSCODE` so strangers can't see it or send email from your server.

## Code map

- `src/scheduling.js`: date helpers and the best-date rule
- `src/app.js`: the HTTP API (events, joining, marking days, organizer actions)
- `src/db.js`: SQLite schema
- `src/mailer.js`: SMTP sending and email templates
- `public/`: the front end (plain HTML, CSS and JavaScript, no build step)
- `test/`: `node --test` suites for the rule and the API
