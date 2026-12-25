// Price alerts: which prices moved, and the message that says so.
// With a key, server.js does this after every look, when settings.json says where to send them. On the recorded day:
//   node alerts.js --dry-run   prints every alert that day would have sent, and sends nothing
//   node alerts.js --test      sends one message to your Discord or Telegram, to show that it arrives
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { show } from './page.js';

const QUIET = 20 * 60_000; // milliseconds
const MOST_LINES = 12;

export const newMemory = () => ({ told: new Map(), sentAt: 0, stopped: false });
const near = (event, now, alerts) => Date.parse(event.startsAt) - now <= alerts.hoursBefore * 3_600_000;
// "12:25", or "Sat 12:25" when that is more than twelve hours off
const clock = (board, at) => new Intl.DateTimeFormat('en-GB', { timeZone: board.timeZone, hour: '2-digit', minute: '2-digit', ...(Date.parse(at) - Date.parse(board.now) > 12 * 3_600_000 && { weekday: 'short' }) }).format(new Date(at));

// The prices that have moved far enough since the last alert about them, or since we first saw them.
// Two prices are compared, never a price and a gap
export function findMoves(told, board, alerts) {
  const now = Date.parse(board.now), moves = [];
  const percent = (from, to) => Math.round(Math.abs(to / from - 1) * 1000) / 10; // to one place, or 5.0 to 4.0 is 19.999 and not 20
  for (const id of told.keys()) if (!board.events.some(event => event.id === id)) told.delete(id);
  for (const event of board.events) {
    if (!near(event, now, alerts)) continue;
    if (!told.has(event.id)) told.set(event.id, { prices: {}, runners: {}, quietUntil: {} });
    const { prices, runners, quietUntil } = told.get(event.id);
    for (const market of event.markets) {
      for (const bookmaker of Object.keys(board.bookmakers)) {
        // When a runner comes out, every other price in the race is cut. That is arithmetic and not news, so for twenty
        // minutes the new prices are taken as they come and nothing is said
        const list = `${market.key} ${bookmaker}`, count = market.selections.filter(s => s.prices[bookmaker]).length;
        if (!count) continue;
        if (count < runners[list]) quietUntil[list] = now + QUIET;
        runners[list] = count;
      }
      for (const selection of market.selections) {
        const longer = [], shorter = []; // told apart, or one bookmaker each way would look like two that agree
        for (const [bookmaker, price] of Object.entries(selection.prices)) {
          const list = `${market.key} ${bookmaker}`, line = `${list} ${selection.id}`, from = prices[line];
          if (!from || now <= quietUntil[list]) prices[line] = price;
          else if (Math.min(from, price) <= alerts.longestPrice && percent(from, price) >= alerts.movedByPercent) {
            (price > from ? longer : shorter).push({ bookmaker, from, to: price, tell: () => (prices[line] = price) });
          }
        }
        for (const moved of [longer, shorter]) if (moved.length >= alerts.atBookmakers) moves.push({ event, market, selection, moved });
      }
    }
  }
  return moves;
}

const KINDS = {
  terminal: { limit: 2000, bold: text => text, safe: text => text },
  discord: { limit: 2000, bold: text => `**${text}**`, safe: text => text.replace(/[\\*_~`|<>#@[\]]/g, '\\$&') },
  telegram: { limit: 4096, bold: text => `<b>${text}</b>`, safe: text => text.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]) },
};

// One message for everything that moved, race by race, and how many of the moves it had room for
export function writeAlert(moves, board, settings, sendTo) {
  const { limit, bold, safe } = KINDS[sendTo];
  let text = board.notice ? `${bold(safe(`${board.notice}, ${clock(board, board.now)}`))}\n` : '';
  let heading, lines = 0;
  for (const { event, market, selection, moved } of moves) {
    const steps = {}; // "5/1 to 4/1": the bookmakers that made that move
    for (const { bookmaker, from, to } of moved) (steps[`${show(from, settings.odds)} to ${show(to, settings.odds)}`] ??= []).push(board.bookmakers[bookmaker]);
    const what = event.markets.length > 1 ? `${market.name}, ${selection.name}` : selection.name;
    const line = `${bold(safe(what))}: ${safe(Object.entries(steps).map(([step, at]) => `${step} (${at.join(', ')})`).join(', '))}`;
    const next = `\n${event === heading ? '' : `${bold(safe(`${clock(board, event.startsAt)} ${event.name}`))}\n`}${line}\n`; // a clear line before each runner
    if (lines === MOST_LINES || text.length + next.length > limit - 40) break;
    text += next;
    heading = event;
    lines += 1;
  }
  if (lines < moves.length) text += `\nAnd ${moves.length - lines} more.`;
  return { text: text.trim(), lines };
}

// Stops when .env lacks what the alerts need. server.js asks this before it starts, not at the first move
export function checkSecrets(sendTo) {
  const needs = { discord: ['DISCORD_WEBHOOK_URL'], telegram: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'] }[sendTo] ?? [];
  const missing = needs.filter(name => !process.env[name]);
  if (missing.length) throw new Error(`settings.json sends alerts to ${sendTo}, so .env needs ${missing.join(' and ')}`);
}

// Neither error below names the webhook's address or the bot's token: whoever has one can post as you
export async function send(text, sendTo) {
  checkSecrets(sendTo);
  const { DISCORD_WEBHOOK_URL, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID } = process.env;
  const [where, url, body] = sendTo === 'discord'
    ? ['Discord', DISCORD_WEBHOOK_URL, { content: text, allowed_mentions: { parse: [] } }]
    : ['Telegram', `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, { chat_id: TELEGRAM_CHAT_ID, parse_mode: 'HTML', text }];
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new Error(`${where} could not be reached`);
  }
  if (res.ok) return;
  const why = await res.json().catch(() => null); // Telegram says which it is: "Bad Request: chat not found"
  throw new Error(`${where} refused the alert: HTTP ${res.status}${why?.description ? ` ${why.description}` : ''}`);
}

// Look for moves, and say so at most once every few minutes. Answers the message, if there was one. When it can't be sent
// this throws, and the moves are still there to be found at the next look
export async function alertIfMoved(memory, board, settings, sendTo) {
  const now = Date.parse(board.now), stopped = Boolean(board.trouble);
  if (sendTo === 'nobody' || !board.events.some(event => near(event, now, settings.alerts))) return;
  const post = async text => (sendTo === 'terminal' ? console.log(`${text}\n`) : send(text, sendTo));
  // Silence reads as "nothing has moved". So the people who follow the alerts are told when they stop, and when they are back
  if (stopped !== memory.stopped) {
    if (stopped && now - Date.parse(board.checkedAt) < QUIET) return;
    const { title } = settings.sportDetails[board.sport];
    const text = KINDS[sendTo].safe(`${title}: ${stopped ? `no new prices since ${clock(board, board.checkedAt)}, so no alerts until they are back.` : 'prices are back, and so are the alerts.'}`);
    await post(text);
    memory.stopped = stopped;
    return text;
  }
  if (stopped) return;
  const moves = findMoves(memory.told, board, settings.alerts), gap = settings.alerts.everyMinutes * 60_000;
  // A move in a race that starts before the next message is due can't wait that long, so a third of the gap is enough. With
  // no gap at all, a busy Saturday would make a hundred messages
  const late = moves.some(({ event }) => Date.parse(event.startsAt) <= memory.sentAt + gap);
  if (!moves.length || now - memory.sentAt < (late ? gap / 3 : gap)) return;
  const { text, lines } = writeAlert(moves, board, settings, sendTo);
  await post(text);
  // Only once it has gone, and only what it had room for: these are now the prices people have been told
  for (const { moved } of moves.slice(0, lines)) for (const { tell } of moved) tell();
  memory.sentAt = now;
  return text;
}

// Play the recorded day and send each alert as it would have gone. With `test`, exactly one message goes, and is the answer:
// the first alert or, when that day has none for these sports, or there is no recorded day, a line that says it is a test
export async function replay(settings, recordedBoard, sendTo, test) {
  try {
    for (const sport of settings.sports) {
      const memory = newMemory();
      for (const at of recordedBoard(settings, sport).times) {
        const text = await alertIfMoved(memory, recordedBoard(settings, sport, at), settings, sendTo);
        if (test && text) return text;
      }
    }
  } catch (err) {
    if (!test || err.code !== 'ENOENT') throw err;
  }
  if (!test) return;
  const text = KINDS[sendTo].safe(`This is a test. Price alerts from ${settings.name} will arrive here.`);
  await send(text, sendTo);
  return text;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Not `await import`: server.js imports this file, so it would wait for itself
  import('./server.js').then(async ({ readSecrets, readSettings, recordedBoard }) => {
    const test = process.argv.includes('--test');
    if (!test && !process.argv.includes('--dry-run')) {
      console.log('node alerts.js --dry-run   prints the alerts of the recorded day');
      console.log('node alerts.js --test      sends one message to your Discord or Telegram');
      return;
    }
    readSecrets();
    const settings = readSettings();
    const sendTo = test ? settings.alerts.sendTo : 'terminal';
    if (test && !['discord', 'telegram'].includes(sendTo)) throw new Error('Set alerts.sendTo in settings.json to "discord" or "telegram" first');
    const text = await replay(settings, recordedBoard, sendTo, test);
    console.log(test ? `Sent to ${sendTo}:\n\n${text}` : 'The recorded day has no more alerts with these settings');
  }).catch(err => {
    console.error(err.code === 'ENOENT' ? 'There is no recorded day in the recording folder' : err.message);
    process.exitCode = 1;
  });
}
