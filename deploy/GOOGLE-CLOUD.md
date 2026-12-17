# Putting Gather online for free with Google Cloud

This takes about 30–45 minutes, and most of that is clicking through Google's screens. When you're done you'll have:

- Gather running all the time on a small Google server that's covered by Google's **always-free** tier
- A free web address like `https://andersen-family.duckdns.org`, with the padlock (HTTPS)
- Invites sent from your Gmail account
- An automatic backup of all the data every day

> Google's screens change from time to time, so a button may be worded slightly differently from what's written here. The settings that matter are in **bold**. Getting those right is what keeps it free.

---

## Step 1: Create a Google Cloud account

1. Go to **https://console.cloud.google.com** and sign in with your Google account.
2. Accept the terms. Google will offer a **free trial** ($300 of credit for 90 days). Start it. You'll need to enter a credit card. That's how Google verifies you're a person. **You won't be charged** unless you later choose to upgrade to a paid account. The always-free server keeps working after the trial ends.
3. If you're asked to create a project, name it `gather`.

**Peace of mind (recommended):** in the search bar at the top, type **Budgets & alerts**, open it, click **Create budget**, set the amount to **$1**, and finish. Google will email you if anything ever starts costing money.

## Step 2: Create the server

1. In the search bar type **VM instances** and open it. If asked to enable the "Compute Engine API", click **Enable** and wait a minute.
2. Click **Create instance** and fill it in exactly like this:

   | Setting | Choose |
   | --- | --- |
   | Name | `gather` |
   | Region | **us-central1 (Iowa)**, **us-west1 (Oregon)** or **us-east1 (South Carolina)**. Only these three are free. |
   | Zone | any |
   | Machine series / type | **E2**, then **e2-micro** (2 vCPU, 1 GB memory) |
   | Boot disk | Click **Change**: Operating system **Debian**, Version **Debian GNU/Linux 12 (bookworm)**, Boot disk type **Standard persistent disk** (the default "Balanced" is *not* free), Size **30** GB. Click **Select**. |
   | Firewall | Tick **Allow HTTP traffic** and **Allow HTTPS traffic** |

   (Depending on the layout, the disk and firewall settings may be under **OS and storage** and **Networking** in the left-hand menu.)
3. The price estimate on the right will still show a few dollars a month. That figure doesn't include the free-tier discount, so ignore it.
4. Click **Create**. After about a minute the server appears with a green check.

## Step 3: Give the server a permanent address

Normally the server's internet address can change when it restarts. Make it permanent:

1. In the search bar type **IP addresses** and open it (under VPC network).
2. Find the address that says **Ephemeral** next to your `gather` server, and click **Reserve** (or the ⋮ menu, then **Promote to static IP address**). Name it `gather`.
3. **Write the address down.** It looks like `34.123.45.67`.

> A reserved address only costs money if it's *not* attached to a running server. If you ever delete the server, release the address too (same screen, **Release**).

## Step 4: Get a free web name

1. Go to **https://www.duckdns.org** and sign in (with Google or GitHub is easiest).
2. Under **domains**, type the name you want, such as `andersen-family`, and click **add domain**.
3. In the **current ip** box next to it, paste the address from Step 3 and click **update ip**.

Your app's address will be `andersen-family.duckdns.org`.

## Step 5: Let the app send email from your Gmail

1. Go to **https://myaccount.google.com/security** and make sure **2-Step Verification** is turned on.
2. Go to **https://myaccount.google.com/apppasswords**, type `Gather` as the app name, and click **Create**.
3. Google shows a 16-letter password. **Copy it.** You'll paste it in the next step. (It only lets apps send mail as you; it isn't your real password.)

Gmail allows about 500 emails a day, which is plenty.

## Step 6: Install Gather on the server

1. Go back to **VM instances** and click the **SSH** button next to `gather`. A black terminal window opens in your browser (approve the pop-up if asked).
2. Copy this whole line, paste it into that window (right-click, Paste, or Ctrl+V), and press Enter:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/candersen97/Scheduler/main/deploy/setup.sh -o setup.sh && sudo bash setup.sh
   ```

3. It asks five questions:
   - **Web address:** `andersen-family.duckdns.org` (your name from Step 4, without `https://`)
   - **Gmail address:** the Gmail account from Step 5
   - **Gmail app password:** paste the 16 letters (spaces are fine). It's checked to be 16 letters, and the screen is cleared afterwards.
   - **Name shown on emails:** e.g. `Andersen Family Calendar`
   - **Organizer passcode:** a word needed to start a new circle (a family or group). Recommended, so strangers can't use your server to send email. Give it to anyone you want to let run their own circle. Guests never need it.
4. Wait 2–4 minutes. It finishes with **Done! Open https://andersen-family.duckdns.org**.

## Step 7: Try it

Open your address on your phone and computer. The very first visit can take up to a minute while the padlock certificate is set up; after that it's quick.

Start a circle (you'll need the passcode), create a test event, invite **yourself** by email, and check that the invite arrives (look in Spam the first time, and mark it "Not spam").

To sign in on another device, use **Organizer sign in** and tap the link Gather emails you.

---

## Later on

**Getting app updates.** When the app has been improved, click **SSH** on the server and run the command below. It saves a backup of your data first, then ends with "Updated to …" followed by the name of the newest change.

```bash
sudo bash /opt/gather/deploy/update.sh
```

**Backups.** A copy of the data is saved every night to `/var/lib/gather/backups` on the server, and the last 14 days are kept. To download the newest one to your computer, open the SSH window, click the gear or **Download file** button, and enter the path of the newest file. To list the backups, run:

```bash
ls /var/lib/gather/backups
```

**Changing settings** (Gmail password, passcode, web address). Edit the settings file with the command below, save with Ctrl+O then Enter, exit with Ctrl+X, and then restart the app:

```bash
sudo nano /etc/gather.env
```

```bash
sudo systemctl restart gather
```

If you changed the web address, also edit `/etc/caddy/Caddyfile` the same way and run `sudo systemctl restart caddy`.

**Locked out?** If email stops working and you can't sign in, these print what you need:

```bash
sudo /opt/gather/deploy/gather circles
```

```bash
sudo /opt/gather/deploy/gather signin-link you@gmail.com
```

The second one prints a sign-in link; open it within 60 minutes. To make someone else an organizer: `sudo /opt/gather/deploy/gather add-organizer them@example.com`.

**Something's wrong?** These show the most recent messages from the app and from the HTTPS server:

```bash
sudo journalctl -u gather -n 50
```

```bash
sudo journalctl -u caddy -n 50
```

Common causes:
- The site won't load at all: check that HTTP and HTTPS are allowed in the firewall (Step 2), and that DuckDNS has the right address (Step 4).
- No padlock or a certificate error: the DuckDNS address was wrong or not yet updated when you installed. Fix it, then run `sudo systemctl restart caddy`.
- Emails don't arrive: double-check the app password. The organizer page also says whether sending failed.

## What stays free

Google's always-free tier covers one e2-micro server in us-central1, us-west1 or us-east1, 30 GB of standard disk, and 1 GB of outgoing data a month. A family scheduling app uses a tiny fraction of that. Details: https://cloud.google.com/free/docs/free-cloud-features#compute
