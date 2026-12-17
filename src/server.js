import { openDb } from './db.js';
import { createMailer } from './mailer.js';
import { createApp } from './app.js';

const db = openDb();
const mailer = createMailer();
const app = createApp({ db, mailer });
const port = Number(process.env.PORT || 3000);

app.listen(port, () => {
  console.log(`Gather is running at http://localhost:${port}`);
  if (!mailer.configured) console.log('SMTP is not configured: emails will be printed here instead of sent.');
  if (process.env.SMTP_USER && !process.env.SMTP_PASS) console.warn('WARNING: SMTP_USER is set but SMTP_PASS is empty, so every email will fail.');
});
