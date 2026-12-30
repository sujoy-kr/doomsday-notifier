# Doomsday Notifier

Watches [Star Cineplex](https://starcineplex.com) (Bangladesh) for *Avengers: Doomsday* tickets, then alerts you by email and with a Windows desktop popup when booking opens.

It worked: tickets were detected on 17 December 2026 and all three alert emails were sent.

## How it works

- Every 10 to 20 minutes (random), it opens three pages in headless Microsoft Edge: the film's page, Now Showing, and Showtimes.
- If the film's listing changes but no tickets are confirmed, it sends one "have a look" email.
- When tickets are bookable, it shows a popup and sends three emails, 10 minutes apart, then stops.
- If three checks in a row have errors, it warns you so you can check the site yourself.
- Progress is saved in `state.json`, so a restart does not repeat alerts. Activity is written to `notifier.log`.

## Requirements

- Windows with Microsoft Edge
- [Node.js](https://nodejs.org) 22 or newer
- A Gmail account with an [app password](https://myaccount.google.com/apppasswords)

## Setup

Run these in PowerShell from the project folder:

```powershell
npm install
Copy-Item .env.example .env
```

Fill in `.env`, then try it:

```powershell
npm run check        # one check, prints the result, sends nothing
npm run test-email   # sends a test email and shows a test popup
```

## Usage

```powershell
npm start                                                         # run in this window
powershell -ExecutionPolicy Bypass -File scripts\start.ps1        # run in the background
powershell -ExecutionPolicy Bypass -File scripts\stop.ps1         # stop it
powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1    # start at log-in, restart if it dies
```

To remove the automatic start:

```powershell
Unregister-ScheduledTask -TaskName DoomsdayNotifier
```

Once the ticket alert has been sent, the notifier will not run again until you delete `state.json`.

## Settings

| Variable | Required | Meaning |
| --- | --- | --- |
| `SMTP_USER` | Yes | Gmail address that sends the alerts |
| `SMTP_PASS` | Yes | Gmail app password |
| `ALERT_TO` | No | Who receives the alerts (default: `SMTP_USER`) |
| `MOVIE_SLUG` | No | Last part of the film's page address (default: `avengers-doomsday`) |
| `MOVIE_MATCH` | No | Text that identifies the film's name (default: `doomsday`) |

The last two let you watch another film, but the alert text and some page checks in `src/notifier.js` are written for Doomsday and need editing too.

## Project layout

```
src/notifier.js         the notifier
scripts/start.ps1       start in the background
scripts/stop.ps1        stop
scripts/autostart.ps1   register the Windows scheduled task
.env.example            settings template
```

## Note

This is an unofficial personal project, not affiliated with Star Cineplex or Marvel. It depends on how the site worked in December 2026 and may break if the site changes. Please keep the checking interval gentle and respect the site's terms.
