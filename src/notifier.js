// Watches Star Cineplex for Avengers: Doomsday tickets and emails you (3 times) when they open.
//   node src/notifier.js               run forever, checking every 10-20 min (random)
//   node src/notifier.js --once        one check, print the result, send nothing
//   node src/notifier.js --test-email  send a test email and exit
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import nodemailer from 'nodemailer';

// Project root: .env, state.json and notifier.log live here.
const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(DIR, '.env');
const STATE_FILE = path.join(DIR, 'state.json');
const LOG_FILE = path.join(DIR, 'notifier.log');

// Re-read on every use, so editing .env takes effect without a restart.
function config() {
  const file = fs.existsSync(ENV_FILE) ? parseEnv(fs.readFileSync(ENV_FILE, 'utf8')) : {};
  const c = { ...file, ...process.env };
  const slug = c.MOVIE_SLUG || 'avengers-doomsday';
  return {
    user: c.SMTP_USER,
    pass: (c.SMTP_PASS || '').replace(/\s+/g, ''),
    to: c.ALERT_TO || c.SMTP_USER,
    match: new RegExp(c.MOVIE_MATCH || 'doomsday', 'i'),
    urls: {
      movie: `https://starcineplex.com/movies/${slug}`,
      nowShowing: 'https://starcineplex.com/movies?status=now-showing',
      showtimes: 'https://starcineplex.com/showtimes',
    },
  };
}

function log(msg) {
  const line = `[${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' })}] ${msg}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, line + '\n');
}

// Same rule the website uses to decide whether a show can be booked.
const BOOKABLE = new Set(['selling', 'published', 'scheduled', '']);
const statusOf = (s) => String(s.status ?? '').trim().toLowerCase();
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
const isCurrent = (s) => s.date >= today() && statusOf(s) !== 'cancelled';

const TIMEOUT = 60_000;

// Opens a page and returns the JSON the page itself loads from the site's backend.
async function open(page, url, ...patterns) {
  const waits = patterns.map((re) => {
    const p = page.waitForResponse((r) => re.test(r.url()) && r.request().method() === 'GET', { timeout: TIMEOUT });
    p.catch(() => {});
    return p;
  });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: TIMEOUT });
  return Promise.all(waits.map(async (w) => {
    const res = await w;
    if (!res.ok()) throw new Error(`${res.status()} from ${res.url()}`);
    const body = await res.json();
    const list = Array.isArray(body) ? body : body.items;
    if (!Array.isArray(list)) throw new Error(`unexpected data from ${res.url()}`);
    return list;
  }));
}

// Skip what a check doesn't need (pictures, fonts, analytics, pre-loading of other pages),
// so each check puts much less load on the site.
function skipExtras(route) {
  const req = route.request();
  const extra = ['image', 'font', 'media'].includes(req.resourceType())
    || /google(tagmanager|-analytics)\.com|fonts\.googleapis\.com/.test(req.url())
    || 'next-router-prefetch' in req.headers();
  return extra ? route.abort() : route.continue();
}

async function checkMoviePage(page, cfg, found) {
  const [shows] = await open(page, cfg.urls.movie, /\/inventory\/api\/shows\?movieId=/);
  found.shows.push(...shows.filter(isCurrent));
  await page.getByText(/bookings open closer to release|pick a showtime/i).first().waitFor({ timeout: TIMEOUT });
  await page.waitForTimeout(2000);
  if (await page.locator('a[href^="/shows/"]').count()) found.tickets.push('the movie page has seat-booking links');
  if (await page.getByText(/bookings open closer to release/i).count() === 0) {
    found.listed.push('the movie page no longer says "Bookings open closer to release"');
  }
  return `Doomsday page: ${shows.filter(isCurrent).length} Doomsday shows`;
}

async function checkNowShowing(page, cfg, found) {
  await page.goto(cfg.urls.nowShowing, { waitUntil: 'domcontentloaded', timeout: TIMEOUT });
  const films = page.locator('a[href^="/movies/"]');
  await films.first().waitFor({ state: 'attached', timeout: TIMEOUT });
  await page.waitForTimeout(2000);
  const links = await films.evaluateAll((as) => as.map((a) => `${a.getAttribute('href')} ${a.textContent}`));
  if (links.some((l) => cfg.match.test(l))) found.listed.push('it is on the Now Showing page');
  const listed = links.some((l) => cfg.match.test(l)) ? 'listed' : 'not listed';
  return `now showing: Doomsday ${listed} (${new Set(links.map((l) => l.split(' ')[0])).size} films)`;
}

async function checkShowtimes(page, cfg, found) {
  const [shows, movies] = await open(page, cfg.urls.showtimes, /\/inventory\/api\/shows$/, /\/catalog\/api\/movies$/);
  const ids = new Set(movies.filter((m) => cfg.match.test(`${m.slug} ${JSON.stringify(m.title)}`)).map((m) => m.id));
  if (!shows.some(isCurrent)) throw new Error('no current shows for any film, the site data may have changed');
  const mine = shows.filter((s) => ids.has(s.movieId) && isCurrent(s));
  found.shows.push(...mine);
  return `showtimes: ${mine.length} Doomsday shows (${shows.length} shows for all films)`;
}

async function check() {
  const cfg = config();
  const found = { tickets: [], listed: [], shows: [] };
  const errors = [];
  const summary = [];
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    for (const fn of [checkMoviePage, checkNowShowing, checkShowtimes]) {
      const context = await browser.newContext({ locale: 'en-US', timezoneId: 'Asia/Dhaka' });
      try {
        await context.route('**/*', skipExtras);
        summary.push(await fn(await context.newPage(), cfg, found));
      } catch (e) {
        errors.push(`${fn.name}: ${e.message.split('\n')[0]}`);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  const shows = [...new Map(found.shows.map((s) => [s.id, s])).values()]
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const bookable = shows.filter((s) => BOOKABLE.has(statusOf(s)));
  if (bookable.length) found.tickets.push(`${bookable.length} bookable show(s) are published`);
  else if (shows.length) found.listed.push('showtimes exist but are not on sale yet');

  const stage = found.tickets.length ? 'tickets' : found.listed.length ? 'listed' : 'none';
  return { stage, reasons: [...found.tickets, ...found.listed], shows: bookable, errors, summary, cfg };
}

function alertMail({ stage, reasons, shows, cfg }) {
  const subject = stage === 'tickets'
    ? '🎟️ AVENGERS: DOOMSDAY tickets are available at Star Cineplex!'
    : '👀 Avengers: Doomsday has changed on Star Cineplex (no tickets confirmed yet)';
  const lines = shows.slice(0, 30).map((s) =>
    `  ${s.date}  ${s.time}  ${s.format ?? ''}  (${s.availableSeats} seats left, sales: ${s.effectiveSalesChannel ?? 'n/a'})`);
  const text = [
    stage === 'tickets' ? 'Book now!' : 'Have a look. A separate email follows when tickets are confirmed.',
    '',
    `Why: ${reasons.join('; ')}`,
    ...(lines.length ? ['', 'Shows:', ...lines] : []),
    ...(shows.length > 30 ? [`  ...and ${shows.length - 30} more`] : []),
    '',
    `Movie page: ${cfg.urls.movie}`,
    `Buy tickets: ${cfg.urls.showtimes}`,
  ].join('\n');
  return { subject, text };
}

// Three differently worded emails, so they don't look like copies of one another.
function ticketMails({ shows, cfg }) {
  const seenAt = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', dateStyle: 'medium', timeStyle: 'short' });
  const byDate = Object.entries(Object.groupBy(shows, (s) => s.date));
  const full = shows.slice(0, 30).map((s) => `  ${s.date} at ${s.time} ${s.format ?? ''} - ${s.availableSeats} seats left`);
  const perDate = byDate.map(([date, list]) => `  ${date}: ${list.length} show(s), first at ${list[0].time}`);
  const links = [`Book here: ${cfg.urls.showtimes}`, `Movie page: ${cfg.urls.movie}`];

  return [
    {
      subject: 'Avengers: Doomsday booking is open at Star Cineplex',
      text: [
        'Hi,',
        '',
        `Tickets for Avengers: Doomsday showed up on Star Cineplex (checked ${seenAt}, Dhaka time).`,
        ...(full.length ? ['', 'Shows found:', ...full] : []),
        ...(shows.length > 30 ? [`  ...and ${shows.length - 30} more`] : []),
        '',
        ...links,
      ].join('\n'),
    },
    {
      subject: 'Have you picked your Doomsday seats yet?',
      text: [
        'Hello again,',
        '',
        `Booking was already open when your notifier looked at ${seenAt}. Good seats tend to go first, so this is a nudge in case you missed the earlier message.`,
        ...(perDate.length ? ['', 'By date:', ...perDate] : []),
        '',
        ...links,
      ].join('\n'),
    },
    {
      subject: 'Last note from your ticket watcher',
      text: [
        'This is the final reminder about Avengers: Doomsday at Star Cineplex.',
        '',
        'If you have booked, enjoy the film and ignore this. If not, the schedule page is the place to go:',
        cfg.urls.showtimes,
        '',
        'The notifier has finished its job and will not write again about this.',
      ].join('\n'),
    },
  ];
}

async function sendMail({ subject, text }) {
  const { user, pass, to } = config();
  if (!user || !pass) throw new Error('email not set up: fill SMTP_USER and SMTP_PASS in .env');
  const transport = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
  await transport.sendMail({ from: `"Doomsday Notifier" <${user}>`, to, subject, text });
}

function popup(title, message) {
  const script = `Add-Type -AssemblyName System.Windows.Forms; [System.Media.SystemSounds]::Exclamation.Play();
    $owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }
    [System.Windows.Forms.MessageBox]::Show($owner, $env:POPUP_TEXT, $env:POPUP_TITLE, 'OK', 'Information')`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  // Launched through "start" so the popup stays open even after the notifier exits.
  spawnSync('cmd.exe', ['/d', '/c', `start "" /min powershell.exe -NoProfile -WindowStyle Hidden -EncodedCommand ${encoded}`], {
    env: { ...process.env, POPUP_TITLE: title, POPUP_TEXT: message },
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
}

const loadState = () => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {});
const saveState = (s) => fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
const minutes = (lo, hi) => (lo + Math.random() * (hi - lo)) * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The ticket alert is sent as several emails so it is hard to miss.
const GAP_MINUTES = 10;
const RETRY_MINUTES = 2;

async function sendTicketAlerts(state) {
  const mails = state.ticketMails;
  let count = state.ticketCount ?? 0;
  while (count < mails.length) {
    const due = count ? state.lastTicketEmail + GAP_MINUTES * 60_000 : 0;
    if (due > Date.now()) await sleep(due - Date.now());
    try {
      await sendMail(mails[count]);
      state.ticketCount = ++count;
      state.lastTicketEmail = Date.now();
      saveState(state);
      log(`Ticket email ${count} of ${mails.length} sent.`);
    } catch (e) {
      log(`EMAIL FAILED (will retry in ${RETRY_MINUTES} min): ${e.message}`);
      await sleep(minutes(RETRY_MINUTES, RETRY_MINUTES));
    }
  }
  state.sent.tickets = new Date().toISOString();
  saveState(state);
  log('Done. Stopping.');
}

async function run() {
  const state = loadState();
  if (state.sent?.tickets) return console.log('Ticket alert was already emailed. Delete state.json to start watching again.');
  state.sent ??= {};
  state.popped ??= {};
  log('Notifier started.');
  let failures = 0;
  let brokenReported = false;

  for (;;) {
    if (state.ticketMails) return sendTicketAlerts(state);
    let delay = minutes(10, 20);
    try {
      const result = await check();
      log(`${result.stage.toUpperCase()} | ${[...result.summary, ...result.errors].join(' | ')}`);
      failures = result.errors.length ? failures + 1 : 0;
      if (!failures) brokenReported = false;

      const { stage } = result;
      if (stage !== 'none' && !state.sent[stage]) {
        const mail = alertMail(result);
        if (!state.popped[stage]) {
          popup(mail.subject, mail.text);
          state.popped[stage] = true;
          saveState(state);
        }
        if (stage === 'tickets') {
          state.ticketMails = ticketMails(result); // saved, so the remaining emails survive a restart
          saveState(state);
          continue;
        }
        try {
          await sendMail(mail);
          state.sent[stage] = new Date().toISOString();
          saveState(state);
          log(`Email sent: ${mail.subject}`);
        } catch (e) {
          log(`EMAIL FAILED (will retry in 2 min): ${e.message}`);
          delay = minutes(2, 2);
        }
      }
    } catch (e) {
      failures++;
      log(`Check failed: ${e.message.split('\n')[0]}`);
    }

    if (failures >= 3 && !brokenReported) {
      const message = `The last ${failures} checks had errors, so tickets could be missed. Look at ${LOG_FILE} and check the site yourself: ${config().urls.movie}`;
      popup('Doomsday notifier is having trouble', message);
      try {
        await sendMail({ subject: '⚠️ Doomsday notifier is having trouble', text: message });
        brokenReported = true;
      } catch (e) {
        log(`Could not email the warning: ${e.message}`);
      }
    }

    log(`Next check in ${(delay / 60_000).toFixed(1)} min.`);
    await sleep(delay);
  }
}

if (process.argv.includes('--test-email')) {
  popup('Test: Doomsday notifier', 'This is how the desktop alert looks. Click OK to close it.');
  await sendMail({
    subject: 'Test: Doomsday notifier email works',
    text: 'If you can read this, the ticket alert will reach you.',
  });
  console.log(`Test email sent to ${config().to}`);
} else if (process.argv.includes('--once')) {
  const { stage, reasons, shows, errors, summary } = await check();
  console.log({ stage, reasons, bookableShows: shows.length, summary, errors });
} else {
  // A named pipe can only be held by one process, which stops two copies running at once.
  const lock = net.createServer();
  lock.on('error', () => {
    console.log('The notifier is already running.');
    process.exit(0);
  });
  lock.listen('\\\\.\\pipe\\doomsday-notifier', async () => {
    await run();
    lock.close();
  });
}
