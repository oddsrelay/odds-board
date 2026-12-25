// An odds board and price alerts under your own name. Start it with: node server.js
//
// With no ODDSRELAY_KEY it plays the recorded day in recording/, and every screen and reply says so.
// With a key it reads prices from the OddsRelay API on a timer, however many people are watching. The key stays in this
// process: no page, reply or log line carries it.
//
// Live or recorded, a board is one plain object. The page, the JSON and the alerts all read it:
//   board      { notice, sport, timeZone, now, checkedAt, trouble, bookmakers: { key: name }, events, later }
//   event      { id, group, name, startsAt, markets, without: [names with no price here], leftOut: [names we dropped] }
//   market     { key, name, selections, out: [non-runners], eachWay: { bookmaker: { places, fraction, extra } } }
//   selection  { id, name, prices: { bookmaker: decimal price }, best: [bookmakers with the longest price] }
import { once } from 'node:events';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { alertIfMoved, checkSecrets, newMemory } from './alerts.js';
import { page, picked, policy, show } from './page.js';

const API = 'https://api.oddsrelay.io';
const file = name => fileURLToPath(new URL(name, import.meta.url));
const iso = ms => new Date(ms).toISOString();
const tokens = count => `${count} token${count === 1 ? '' : 's'}`;

// ---- settings -------------------------------------------------------------------------------------------------------

export function readSettings(text = readFileSync(file('settings.json'), 'utf8')) {
  let s;
  try {
    s = JSON.parse(text.replace(/^\uFEFF/, '')) ?? {}; // some Windows editors put an invisible mark first
  } catch (err) {
    throw new Error(`settings.json isn't valid JSON: ${err.message}. Look there, or just before it, for a comma too many or missing, or a curly quote`);
  }
  const wrong = [];
  const need = (ok, what) => ok || wrong.push(what);
  const link = value => { // never javascript: or anything else a link can hold
    try {
      return value === '' || /^https?:\/\//.test(value) && Boolean(new URL(value));
    } catch {
      return false;
    }
  };
  const words = value => Array.isArray(value) && value.length > 0 && value.every(v => /^[\p{Ll}\d_]+$/u.test(v)); // a few competitions have accents
  const named = value => value && !Array.isArray(value) && words(Object.keys(value)) && Object.values(value).every(name => name && typeof name === 'string');
  const more = (value, least) => Number.isFinite(value) && value >= least;
  need(typeof s.name === 'string' && s.name.trim(), 'name: the name your service goes by');
  need(/^#[0-9a-f]{6}$/i.test(s.colour), 'colour: six figures after a #, such as "#8a1538"');
  need(['light', 'dark', 'auto'].includes(s.theme), 'theme: "light", "dark" or "auto"');
  need(['fractional', 'decimal'].includes(s.odds), 'odds: "fractional" or "decimal"');
  // "Sky Bet" and "sky_bet" are one bookmaker
  if (Array.isArray(s.bookmakers)) s.bookmakers = [...new Set(s.bookmakers.map(name => String(name).trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_')))];
  need(words(s.bookmakers) && s.bookmakers.length <= 40, 'bookmakers: 1 to 40 names, such as ["bet365", "sky_bet"]');
  need(more(s.maxTokensADay, 1), 'maxTokensADay: a number');
  need(typeof s.age === 'string', 'age: such as "18+"');
  need(link(s.terms), 'terms: a web address, or "" until you have one');
  need(link(s.help), 'help: a web address');
  need(words([s.region]), 'region: a code /v2/regions lists, such as "uk"');
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: s.timeZone || 'none' });
  } catch {
    wrong.push('timeZone: such as "Europe/London"');
  }
  const a = s.alerts ?? {};
  need(['nobody', 'terminal', 'discord', 'telegram'].includes(a.sendTo), 'alerts.sendTo: "nobody", "terminal", "discord" or "telegram"');
  for (const name of ['movedByPercent', 'atBookmakers', 'longestPrice', 'hoursBefore', 'everyMinutes']) {
    need(more(a[name], 1), `alerts.${name}: a number, 1 or more`);
  }
  need(words(s.sports), 'sports: at least one, such as ["racing"]');
  for (const sport of words(s.sports) ? s.sports : []) {
    const d = s.sportDetails?.[sport];
    if (!d) wrong.push(`sportDetails.${sport}: "${sport}" is in sports but has no details`);
    else {
      need(d.title && d.events && words([d.sport]) && more(d.lookEverySeconds, 5) && more(d.hoursAhead, 1), `sportDetails.${sport}: needs title, events, sport, lookEverySeconds (5 or more) and hoursAhead`);
      need(named(d.markets), `sportDetails.${sport}.markets: each market's key and the name to show, such as { "h2h": "Match result" }`);
      need(!d.competitions || named(d.competitions), `sportDetails.${sport}.competitions: each one's key and the name to show, such as { "soccer_english_premier_league": "Premier League" }`);
      need(!d.courses || Array.isArray(d.courses) && d.courses.every(course => typeof course === 'string'), `sportDetails.${sport}.courses: a list of names, such as ["Ascot", "York"]`);
    }
  }
  if (wrong.length) throw new Error(`settings.json needs a change:\n  ${wrong.join('\n  ')}`);
  return s;
}

// Secrets come from the environment, or from a file called .env beside this one: NAME=value, one a line
export function readSecrets() {
  if (!existsSync(file('.env'))) return;
  for (const line of readFileSync(file('.env'), 'utf8').split('\n')) {
    const [, name, value] = line.match(/^\s*([A-Z_]+)\s*=\s*["']?(.*?)["']?\s*$/) ?? [];
    if (name) process.env[name] ??= value;
  }
}

// ---- the recording --------------------------------------------------------------------------------------------------

const recordings = {};
const recording = sport => (recordings[sport] ??= JSON.parse(readFileSync(file(`recording/${sport}.json`), 'utf8')));

// "Recording, not live. Saturday 12 December 2026". Some versions of Node put a comma after the weekday
const noticeOf = ({ notice, day }) => `${notice}. ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeZone: 'UTC' }).format(new Date(day)).replace(',', '')}`;

// Whether a course is on settings.json's list. The API puts the country after a course abroad, as in Newcastle (AUS), and
// that one counts only if the list has it in full
const isOurs = (venue, courses) => courses.includes(venue) || !venue.includes('(')
  && courses.some(course => `${venue} `.toLowerCase().replace(/^the /, '').replaceAll('-', ' ').startsWith(`${course.toLowerCase()} `));

// The board as it stood at one of the recorded times. `at` is a time such as "11:20", or a place in the list from 0
export function recordedBoard(settings, sport, at = '0') {
  const { day, boards, bookmakers, events } = recording(sport), { markets, competitions, courses } = settings.sportDetails[sport];
  const found = /^\d+$/.test(at) ? Number(at) : boards.findLastIndex(time => time <= at);
  const i = Math.max(0, Math.min(boards.length - 1, found));
  const standing = line => line?.findLast(([from]) => from <= i)?.slice(1) ?? []; // a price stands until the next entry
  const utc = clock => `${day}T${clock}:00.000Z`; // the recorded times are UK time, which in December is UTC
  const chosen = settings.bookmakers.filter(key => bookmakers[key]);
  return {
    notice: noticeOf(recording(sport)),
    sport,
    timeZone: 'UTC',
    now: utc(boards[i]),
    checkedAt: utc(boards[i]),
    trouble: '',
    times: boards,
    bookmakers: Object.fromEntries(chosen.map(key => [key, bookmakers[key]])),
    notRecorded: settings.bookmakers.filter(key => !bookmakers[key]),
    events: events.map(e => ({ ...e, name: e.name.replace(/^\d\d:\d\d /, '') })).filter(e => boards[i] < e.start
      && (!competitions || competitions[e.competition]) && (!courses || isOurs(e.name, courses))).map(e => finish({
      id: e.id,
      group: competitions?.[e.competition] ?? e.group,
      name: e.name,
      startsAt: utc(e.start),
      leftOut: [],
      markets: e.markets.filter(m => markets[m.key]).map(m => ({
        key: m.key,
        name: markets[m.key],
        out: m.selections.filter(s => s.out <= i).map(s => s.name),
        selections: m.selections.flatMap((s, n) => (s.out <= i ? [] : {
          id: plain(s.name),
          name: s.name,
          prices: Object.fromEntries(chosen.map(key => [key, standing(m.prices[key]?.[n])[0]]).filter(([, price]) => price)),
        })),
        eachWay: Object.fromEntries(chosen.map(key => [key, standing(m.each_way?.[key])]).filter(([, [places]]) => places)
          .map(([key, [places, fraction, extra]]) => [key, { places, fraction, extra }])),
      })),
    }, chosen, bookmakers)),
    later: 0,
  };
}

// Where settings.json and the recorded day don't agree, for the terminal
export const recordedNotes = settings => settings.sports.filter(sport => existsSync(file(`recording/${sport}.json`))).flatMap(sport => {
  const { bookmakers, events } = recording(sport), { competitions, courses } = settings.sportDetails[sport];
  const missing = settings.bookmakers.filter(key => !bookmakers[key]);
  const others = [...new Set(events.map(e => (courses ? e.name.slice(6) : e.competition)))].filter(name => (courses ? !isOurs(name, courses) : competitions && !competitions[name]));
  return [
    ...(missing.length ? [`settings.json: no bookmaker in the recorded ${sport} is called ${missing.join(' or ')}. The ones there are: ${Object.keys(bookmakers).join(', ')}`] : []),
    ...(others.length ? [`${sport}: left out, as not on settings.json's list of ${courses ? 'courses' : 'competitions'}: ${others.join(', ')}`] : []),
  ];
});

// ---- the API's prices, made into a board -----------------------------------------------------------------------------

// One spelling for matching: "Bobbi's Beauty", "BOBBIS BEAUTY" and "Bobbis Beauty (IRE)" are one horse
const plain = name => name.normalize('NFKD').replace(/\(.*?\)|[^a-z0-9]/gi, '').toLowerCase();

const middle = prices => {
  const sorted = [...prices].sort((a, b) => a - b), half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

// Which line of the board a price belongs on, as [order, id, name], or nothing when the board doesn't show it
function lineOf(market, outcome, event) {
  const { side, point, unit = 'goals' } = outcome, name = (outcome.name ?? '').replace(/#.*/, ''); // "Beale Street#GB" at some
  if (market === 'h2h') {
    const who = side ?? { [plain(event.home_team ?? '')]: 'home', [plain(event.away_team ?? '')]: 'away', draw: 'draw' }[plain(name)];
    return { home: [0, 'home', event.home_team], draw: [1, 'draw', 'Draw'], away: [2, 'away', event.away_team] }[who];
  }
  if (market === 'over_under') { // 2.5 goals and nothing else; another line or sport needs a setting of its own
    if (point !== 2.5 || unit !== 'goals') return;
    return { over: [0, 'over', 'Over 2.5'], under: [1, 'under', 'Under 2.5'] }[side];
  }
  return [name === 'No' ? 1 : 0, plain(name), name];
}

const bare = () => Object.create(null); // an object with nothing in it at all, for a horse called Constructor

// One event as the API sends it, made into one event on the board. `seen` is kept from look to look: the runners it has had
export function shape(event, sport, settings, names, seen = {}) {
  const leftOut = new Set(), chosen = settings.bookmakers.filter(key => names[key]);
  const markets = Object.entries(settings.sportDetails[sport].markets).map(([key, name]) => {
    const lines = bare(), quoted = {}, eachWay = {}, out = bare();
    for (const b of chosen) {
      const market = event.bookmakers.find(x => x.key === b)?.markets.find(m => m.key === key);
      for (const outcome of market?.outcomes ?? []) {
        const [order, id, label] = lineOf(key, outcome, event) ?? [];
        if (!id || !(outcome.price > 1)) continue;
        lines[id] ??= { id, order, spellings: bare() };
        lines[id].spellings[label] = (lines[id].spellings[label] ?? 0) + 1;
        (quoted[b] ??= bare())[id] ??= outcome.price;
      }
      // One place is how some bookmakers write "win only"
      if (quoted[b] && market.places > 1 && market.place_fraction) eachWay[b] = { places: market.places, fraction: market.place_fraction, extra: Boolean(market.extra_place) };
    }
    const pricesOf = id => Object.values(quoted).map(q => q[id]).filter(Boolean);
    if (key === 'outright_winner' && Object.keys(quoted).length >= 4) {
      // A horse that half of the bookmakers or fewer still price has most likely been withdrawn. One of them can go on
      // showing it until the off, so its price must not be marked the best
      const runners = Object.keys(lines).filter(id => pricesOf(id).length * 2 > Object.keys(quoted).length);
      for (const line of Object.values(lines).filter(({ id }) => !runners.includes(id))) {
        const [b, other] = Object.keys(quoted).filter(b => quoted[b][line.id]), [lacks, more] = runners.filter(id => !quoted[b][id]);
        // Unless it is one bookmaker's own spelling, "Macau" for everybody else's "Macao": that is the only name it lacks
        if (!other && lacks && !more && lacks.slice(0, 4) === line.id.slice(0, 4)) quoted[b][lacks] = quoted[b][line.id];
        else out[line.id] = spelling(line);
        delete lines[line.id];
        for (const q of Object.values(quoted)) delete q[line.id];
      }
      // A horse they all took down at once has no price left to know it by, so the runners are remembered
      for (const id of runners) seen[id] = spelling(lines[id]);
      for (const id in seen) if (!lines[id]) out[id] ??= seen[id];
    }
    // 1.01 is a placeholder. A price far longer than the middle one is a mistake, or was left up when a runner came out.
    // Either way nobody could have had it, so that bookmaker's prices are left out of this market
    for (let bad = true; bad;) {
      bad = Object.keys(quoted).find(b => Object.entries(quoted[b]).some(([id, price]) => {
        const all = pricesOf(id);
        return all.length > 2 && (price <= 1.01 && middle(all) > 1.1 || 1 / middle(all) - 1 / price > 0.1);
      }));
      if (bad) {
        leftOut.add(names[bad]);
        delete quoted[bad];
        delete eachWay[bad];
      }
    }
    return {
      key, name, out: Object.values(out), eachWay,
      selections: Object.values(lines).sort((a, b) => a.order - b.order).map(line => ({
        id: line.id,
        name: spelling(line),
        prices: Object.fromEntries(Object.entries(quoted).filter(([, q]) => q[line.id]).map(([b, q]) => [b, q[line.id]])),
      })),
    };
  });
  const group = settings.sportDetails[sport].competitions?.[event.competition_key] ?? event.venue ?? event.sport_title;
  const name = event.home_team && event.away_team ? `${event.home_team} v ${event.away_team}` : event.venue ?? event.event_name ?? event.sport_title;
  return finish({ id: event.id, group, name, startsAt: iso(event.commence_time), leftOut: [...leftOut], markets }, chosen, names);
}

// The spelling most bookmakers use, one with an apostrophe before one without
const spelling = ({ spellings }) => Object.keys(spellings)
  .sort((a, b) => b.includes("'") - a.includes("'") || spellings[b] - spellings[a] || (a < b ? 1 : -1))[0]
  .replace(/\b([DL]')([a-z])/g, (_, start, letter) => start + letter.toUpperCase());

// What both kinds of board need: runners with the shortest price first, and the bookmakers with no price here
function finish(event, chosen, names) {
  const longest = selection => Math.max(0, ...Object.values(selection.prices));
  for (const market of event.markets) {
    if (market.key === 'outright_winner') market.selections.sort((a, b) => (longest(a) || 1e6) - (longest(b) || 1e6) || (a.name < b.name ? -1 : 1));
  }
  event.without = chosen.filter(key => !event.markets.some(m => m.selections.some(s => s.prices[key]))).map(key => names[key])
    .filter(name => !event.leftOut.includes(name));
  return event;
}

// Bookmakers round differently: 15/8 is 2.875 at one and 2.88 at another. So every price that reads the same as the
// longest one, in the odds on show, is marked the best
export function markBest(board, odds) {
  for (const event of board.events) for (const market of event.markets) for (const selection of market.selections) {
    const { prices } = selection, longest = Math.max(...Object.values(prices));
    selection.best = Object.keys(prices).filter(key => show(prices[key], odds) === show(longest, odds));
  }
  return board;
}

// ---- the live feed --------------------------------------------------------------------------------------------------

const MOST_EVENTS = 50; // One call takes 50 event ids. On a busier day the rest come in as the early ones start
const DAY = 24 * 60 * 60, LONGEST_WAIT = 15 * 60; // seconds

export function liveFeed(settings, key, spentFile = file('spent.json')) {
  const held = {};
  let names = {}, unknown = '', spent = {}, saved = true;
  for (const sport of settings.sports) held[sport] = { listed: null, names: {}, events: [], seen: {}, later: 0, checkedAt: 0, cost: null, fails: 0, trouble: 'starting' };

  // What today has cost so far, kept in a file so that a restart doesn't start the day's allowance again
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: settings.timeZone, dateStyle: 'short' }).format(Date.now());
  try {
    spent = JSON.parse(readFileSync(spentFile, 'utf8'));
  } catch { /* nothing spent yet */ }
  const spentToday = () => (spent?.day === today() && Math.max(0, spent.tokens)) || 0; // whatever somebody has typed into it
  function spend(cost) {
    if (!cost) return;
    spent = { day: today(), tokens: spentToday() + cost };
    try {
      writeFileSync(spentFile, JSON.stringify(spent));
    } catch (err) {
      if (saved) log(`Can't save the tokens spent today (${err.code}), so a restart will count from nothing`);
      saved = false;
    }
  }

  const clock = () => new Intl.DateTimeFormat('en-GB', { timeZone: settings.timeZone, timeStyle: 'medium' }).format(Date.now());
  const log = text => console.log(`${clock()} ${text}`.replaceAll(key, '[your key]')); // an error can quote what was sent

  // The most a whole day of looks can cost, every sport together, at the latest prices
  const wholeDay = () => settings.sports.reduce((sum, name) => sum + held[name].cost * Math.ceil(DAY / settings.sportDetails[name].lookEverySeconds), 0);

  // Seconds to the next look. When what is left of the limit can't pay for looks this often until midnight, they come less
  // often, up to an hour apart, so that the board slows down and doesn't stop half way through the afternoon
  function pause(name) {
    const { cost } = held[name], { lookEverySeconds: every } = settings.sportDetails[name];
    const [hours, minutes, seconds] = clock().split(':'), left = settings.maxTokensADay - spentToday();
    const needed = wholeDay() * (1 - (hours * 3600 + minutes * 60 + Number(seconds)) / DAY);
    return Math.max(every, left > cost && Math.min(3600, every * needed / left) || 0);
  }

  async function ask(path, query, etag) {
    const res = await fetch(`${API}${path}?${new URLSearchParams(query)}`, {
      headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'oddsrelay-odds-board', 'Accept-Encoding': 'gzip', ...(etag && { 'If-None-Match': etag }) }, // the API insists on gzip
      signal: AbortSignal.timeout(30_000),
    });
    const cost = Number(res.headers.get('x-tokens-cost')) || 0;
    spend(cost);
    if (res.status === 304) return { cost };
    const body = await res.json().catch(() => null); // a 429 or a 502 can come with nothing in it
    if (res.ok && body) return { cost, body, etag: res.headers.get('etag'), cursor: res.headers.get('x-next-cursor') };
    const { code = '', message = res.ok ? 'but the reply was cut short or was not JSON' : 'no reason given', request_id = 'none', valid } = body?.error ?? {};
    const err = new Error(`HTTP ${res.status} ${code && `${code} `}${message}${valid ? ` One of: ${valid.join(', ')}` : ''} (request ${request_id})`);
    err.wait = Number(res.headers.get('retry-after')) || 0;
    throw err;
  }

  // The names of the region's bookmakers. One the API doesn't know is left off the board, and the log says so. So is an
  // exchange: it takes a commission from what you win, so its prices can't stand beside a bookmaker's as they are
  async function whoIsWho() {
    const { data } = (await ask('/v2/bookmakers', { region: settings.region })).body;
    names = Object.fromEntries(data.filter(b => !b.is_exchange).map(b => [b.key, b.name]));
    const missing = settings.bookmakers.filter(key => !names[key]);
    if (missing.length && missing.join() !== unknown) {
      log(`settings.json: no bookmaker in region ${settings.region} is called ${missing.join(' or ')} at present. The ones there are: ${Object.keys(names).sort().join(', ')}`);
    }
    unknown = missing.join();
    if (missing.length === settings.bookmakers.length) throw new Error('none of the bookmakers in settings.json is known');
  }

  // The events to come, which the API lists for nothing
  async function list(name) {
    const s = held[name], found = new Map(), notOurs = new Set();
    const { sport, competitions = { [sport]: '' }, courses, hoursAhead } = settings.sportDetails[name];
    for (const key of Object.keys(competitions)) {
      const query = {
        region: settings.region, sport: key, format: 'bare',
        commenceTimeFrom: iso(Date.now()), commenceTimeTo: iso(Date.now() + hoursAhead * 3_600_000),
      };
      let cursor;
      do {
        const reply = await ask('/v2/events', cursor ? { ...query, cursor } : query);
        for (const event of reply.body) { // the Premier League's key brings the under-21s' cup with it
          if (event.competition_key !== 'soccer_premier_league_cup' || competitions[event.competition_key]) found.set(event.id, event);
        }
        cursor = reply.cursor;
      } while (cursor);
    }
    const listed = [...found.values()].filter(({ venue, commence_time, event_name }) => {
      if (!courses) return true;
      if (event_name) return false; // not a race but a market on one, open for weeks or months before it
      // A few courses abroad come without a country, and Sandown is in Australia too, where it races in the British night
      const hour = new Date(commence_time).toLocaleString('en-GB', { timeZone: settings.timeZone, hour: '2-digit', hourCycle: 'h23' });
      const abroad = venue?.includes('('), ours = isOurs(venue ?? '', courses) && (abroad || Number(hour) >= 9);
      if (!ours && !abroad) notOurs.add(venue);
      return ours;
    }).sort((a, b) => (a.commence_time < b.commence_time ? -1 : 1));
    if (!found.size && s.listed?.length !== 0) log(`${name}: the API has nothing under ${Object.keys(competitions).join(' or ')} in the next ${hoursAhead} hours`);
    if (!s.listed && notOurs.size) log(`${name}: left out, as not on settings.json's list of courses or running before 09:00 here: ${[...notOurs].join(', ')}`);
    s.listed = listed;
  }

  // One look at one sport. It answers how many seconds to wait before the next
  async function look(name) {
    const s = held[name], { sport, markets, lookEverySeconds: every } = settings.sportDetails[name], limit = settings.maxTokensADay;
    try {
      // Both of these are free. Read less often, a race put back at the off would be gone from the board until the next time
      await whoIsWho();
      await list(name);
      const toCome = s.listed.filter(event => Date.parse(event.commence_time) > Date.now());
      s.later = Math.max(0, toCome.length - MOST_EVENTS);
      if (!toCome.length) {
        Object.assign(s, { events: [], checkedAt: Date.now(), trouble: '', fails: 0 });
        return every;
      }
      // A call pays its share of the same call for every event in the sport. So it names the whole sport, even for one
      // league: the ids already pick the matches, and naming the league as well costs several times as much
      const query = {
        region: settings.region, sports: sport, markets: Object.keys(markets).join(), bookmakers: settings.bookmakers.filter(key => names[key]).join(),
        eventIds: toCome.slice(0, MOST_EVENTS).map(event => event.id).join(), format: 'bare',
      };
      // quote=true says what a look costs now, and is free. The price can jump when a new race is listed, so it asks each time
      const first = s.cost === null, asked = JSON.stringify(query);
      s.cost = (await ask('/v2/odds/raw', { ...query, quote: 'true' })).body.cost;
      if (first) {
        log(`${name}: a look costs ${tokens(s.cost)} now. A whole day of looks at everything here can cost ${wholeDay()}, and your limit is ${limit}${wholeDay() > limit ? ', so it will look less often' : ''}`);
      }
      if (spentToday() + s.cost > limit) {
        if (s.trouble !== 'limit') {
          log(`${name}: ${s.cost > limit ? `a look costs ${tokens(s.cost)}, more than the whole of maxTokensADay (${limit}). There can be no prices until you raise it`
            : `stopped at the day's limit, with ${spentToday()} of ${tokens(limit)} spent and ${s.cost} needed for a look`}`);
        }
        s.trouble = s.cost > limit ? 'error' : 'limit'; // for 'limit' the page promises prices after midnight
        return LONGEST_WAIT; // to see whether it is a new day
      }
      const { cost, body, etag } = await ask('/v2/odds/raw', query, asked === s.asked ? s.etag : undefined).catch(err => {
        if (err.wait === undefined) spend(s.cost); // no answer at all: it may have been charged, so it counts
        throw err;
      });
      if (body) {
        const events = body.flatMap(event => {
          try {
            // Its runners are remembered from the day before. Until then a big race drops horses that were only ever entered
            // Never forgotten again, which takes about 20 MB for a year of racing
            const soon = Date.parse(event.commence_time) - Date.now() < DAY * 1000;
            return shape(event, name, settings, names, soon ? (s.seen[event.id] ??= {}) : {});
          } catch (err) {
            log(`${name}: left out ${event.venue ?? event.home_team ?? event.id}, ${event.commence_time}, which can't be read: ${err.message}`);
            return [];
          }
        }).sort((a, b) => (a.startsAt < b.startsAt ? -1 : 1));
        Object.assign(s, { names, events, etag, asked });
      }
      Object.assign(s, { checkedAt: Date.now(), trouble: '', fails: 0 });
      log(`${name}: ${body ? `${body.length} events` : 'nothing new'}, ${tokens(cost)}, ${spentToday()} of ${limit} today`);
      return pause(name);
    } catch (err) {
      const wait = Math.max(err.wait ?? 0, Math.min(LONGEST_WAIT, every * 2 ** s.fails));
      s.fails += 1;
      s.trouble = 'error';
      log(`${name}: ${err.message.replace('fetch failed', 'could not reach the API')}. Trying again in ${wait} seconds`);
      return wait;
    }
  }

  function board(sport) {
    const s = held[sport], now = Date.now();
    return {
      sport,
      timeZone: settings.timeZone,
      now: iso(now),
      checkedAt: s.checkedAt ? iso(s.checkedAt) : null,
      trouble: s.trouble,
      bookmakers: Object.fromEntries(settings.bookmakers.filter(key => s.names[key]).map(key => [key, s.names[key]])),
      events: s.events.filter(event => Date.parse(event.startsAt) > now),
      later: s.later,
    };
  }

  return { board, look, spentToday };
}

// ---- the web server -------------------------------------------------------------------------------------------------

// Every request makes its page again. An old Mac made 150 a second, which is some 4,500 people watching at once.
// For more than that, keep each answer by its address until the next look
export function site(settings, feed) {
  const allowed = policy(settings);
  return (req, res) => {
    // Only the recording is given as data. Passing live prices on like that needs an order from OddsRelay that allows it
    const [path, search] = req.url.split('?'), json = path === '/board.json' && !feed;
    let notice = '';
    const answer = (status, body) => {
      const headers = {
        'Content-Type': json ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
        'Content-Security-Policy': allowed,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-cache',
        Vary: 'Accept-Encoding',
      };
      if (/\bgzip\b/.test(req.headers['accept-encoding'])) {
        headers['Content-Encoding'] = 'gzip';
        body = gzipSync(body);
      }
      res.writeHead(status, headers).end(req.method === 'HEAD' ? undefined : body);
    };
    const problem = (status, message) => answer(status, json ? JSON.stringify({ ...(notice && { notice }), error: message }) : page({ settings, notice, message }));
    try {
      if (!feed) notice = noticeOf(recording(settings.sports[0]));
      if (req.method !== 'GET' && req.method !== 'HEAD') return problem(405, 'This page can only be read.');
      if (path !== '/' && !json) return problem(404, 'There is no page at this address.');
      const query = Object.fromEntries(new URLSearchParams(search));
      query.sport ??= settings.sports[0];
      query.odds = ['fractional', 'decimal'].includes(query.odds) ? query.odds : settings.odds;
      if (!settings.sports.includes(query.sport)) return problem(404, 'There is no board for that sport here.');
      const board = markBest(feed ? feed.board(query.sport) : recordedBoard(settings, query.sport, query.at), query.odds);
      // Whoever was watching a race gets the next ones at the same course when it leaves the board, and Play goes on
      const left = !json && query.event && query.group && !picked(board, query).length;
      if (left) {
        delete query.event;
        if (!picked(board, query).length) delete query.group; // that was the last one there, so it is the next ones anywhere
      }
      const some = query.event || query.group, events = some ? picked(board, query) : board.events;
      const message = some && !events.length && 'That has started or finished, or the link is out of date.';
      if (json && message) return problem(404, message);
      answer(message ? 404 : 200, json ? JSON.stringify({ ...board, events }) : page({ settings, notice, board, query, message, left }));
    } catch (err) {
      if (err.code === 'ENOENT') return problem(503, 'Nothing to show yet. This board has no key, and the recording folder has no recorded day for this sport.');
      console.error(err);
      problem(500, 'Something went wrong here. Try again in a minute.');
    }
  };
}

async function start() {
  if (!globalThis.fetch) throw new Error(`This needs Node 18 or later, and here is ${process.version}`);
  readSecrets();
  const settings = readSettings();
  const key = process.env.ODDSRELAY_KEY?.trim();
  const why = existsSync(file('.env')) ? 'the file .env has nothing after ODDSRELAY_KEY=' : 'ODDSRELAY_KEY is not set, and there is no file called .env here';
  if (!key && !existsSync(file(`recording/${settings.sports[0]}.json`))) {
    throw new Error(`There is nothing to show: ${why}. The recording folder has no recorded day for ${settings.sports[0]} either. The README says where your key goes`);
  }
  const sendTo = process.argv.includes('--dry-run') ? 'terminal' : settings.alerts.sendTo;
  if (key) checkSecrets(sendTo);
  const feed = key ? liveFeed(settings, key) : null;
  const port = process.env.PORT || 3000;
  const server = createServer(site(settings, feed)).listen(port, process.env.HOST);
  await once(server, 'listening').catch(err => {
    throw new Error(err.code === 'EADDRINUSE' ? `Something else is using port ${port}. Put another in the file .env, such as PORT=3001` : err.message);
  });
  console.log(`${settings.name}: ${feed ? 'live prices' : `the recorded day, because ${why}`}. Open http://localhost:${port}`);
  const nearby = Object.values(networkInterfaces()).flat().filter(({ internal, address }) => !internal && /^\d+\./.test(address));
  if (!process.env.HOST && nearby.length) console.log(`On a phone on the same Wi-Fi: ${nearby.map(({ address }) => `http://${address}:${port}`).join(' or ')}`);
  if (!settings.terms) console.log('settings.json has no link to your terms yet. Add one before you open this to anybody');
  if (!feed) {
    for (const line of recordedNotes(settings)) console.log(line);
    return;
  }

  // One look at a time, whichever sport is due next, so that two of them can't both slip in under the day's limit
  const due = {}, memory = {};
  for (const sport of settings.sports) [due[sport], memory[sport]] = [0, newMemory()];
  for (;;) {
    const sport = settings.sports.reduce((a, b) => (due[b] < due[a] ? b : a));
    await sleep(Math.max(0, due[sport] - Date.now()));
    const wait = await feed.look(sport);
    due[sport] = Date.now() + wait * 1000;
    await alertIfMoved(memory[sport], feed.board(sport), settings, sendTo)
      .catch(err => console.error(`Alert not sent. It will be tried again at the next look: ${err.message}`));
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start().catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
