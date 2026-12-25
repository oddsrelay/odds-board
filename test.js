// Run these with: node --test
// Nothing here reaches the internet or spends a token: the API, Discord and Telegram are all pretended.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { alertIfMoved, checkSecrets, findMoves, newMemory, replay, send, writeAlert } from './alerts.js';
import { contrast, fraction, palette, show } from './page.js';
import { liveFeed, markBest, readSettings, recordedBoard, recordedNotes, shape, site } from './server.js';

const KEY = 'or_test_not_a_real_key';
const BOOKS = { one: 'One Bet', two: 'Two Bet', three: 'Three Bet', four: 'Four Bet', five: 'Five Bet' };
const HOUR = 3_600_000;
const tomorrowAt = hour => new Date(new Date().setUTCHours(24 + hour, 30, 0, 0)).toISOString();

// Settings of these tests' own, so that changing settings.json can't break them
const plan = {
  name: 'Test & Sons', colour: '#8a1538', theme: 'auto', odds: 'fractional', sports: ['racing'], bookmakers: Object.keys(BOOKS), maxTokensADay: 3000,
  alerts: { sendTo: 'nobody', movedByPercent: 20, atBookmakers: 2, longestPrice: 13, hoursBefore: 2, everyMinutes: 10 },
  age: '18+', terms: '', help: 'https://www.gambleaware.org', region: 'uk', timeZone: 'Europe/London',
  sportDetails: {
    racing: { title: 'Racing', events: 'races', sport: 'horse_racing', markets: { outright_winner: 'Winner' }, lookEverySeconds: 60, hoursAhead: 36, courses: ['Ascot', 'Ffos Las', 'Sandown'] },
    football: { title: 'Football', events: 'matches', sport: 'soccer', competitions: { soccer_england_championship: 'Championship' }, markets: { h2h: 'Match result', over_under: 'Goals', btts: 'Both teams to score' }, lookEverySeconds: 600, hoursAhead: 96 },
  },
};
const settings = readSettings(JSON.stringify(plan));
const clone = value => JSON.parse(JSON.stringify(value));

// A race as the API sends it: race({ one: { 'Red Rum': 5 } }) is one bookmaker with one price
const race = (prices, more = {}) => ({
  id: 'r1', venue: 'Ascot', sport_title: 'Horse Racing', commence_time: new Date(Date.now() + HOUR).toISOString(), ...more,
  bookmakers: Object.entries(prices).map(([key, list]) => ({
    key, markets: [{ key: 'outright_winner', places: 3, place_fraction: 0.2, outcomes: Object.entries(list).map(([name, price]) => ({ name, price })) }],
  })),
});
const shaped = (prices, more) => shape(race(prices, more), 'racing', settings, BOOKS);
const boardOf = (events, now = Date.now()) => markBest({ sport: 'racing', timeZone: 'UTC', now: new Date(now).toISOString(), checkedAt: new Date(now).toISOString(), trouble: '', bookmakers: BOOKS, events, later: 0 }, 'fractional');

// Ask the board for a page without opening a port
const ask = (handler, url, method = 'GET') => new Promise(done => {
  const res = {
    writeHead: (status, headers) => Object.assign(res, { status, headers }),
    end: (body = '') => done({ status: res.status, headers: res.headers, body }),
  };
  handler({ url, method, headers: {} }, res);
});

// Run something with fetch and the log replaced. It answers what was asked for and what was logged
async function pretend(reply, run) {
  const { fetch } = globalThis, { log } = console, asked = [], logged = [];
  globalThis.fetch = async (url, options) => {
    asked.push({ url: new URL(url), ...options });
    return reply(new URL(url), options, asked.length);
  };
  console.log = text => logged.push(text);
  try {
    await run(asked, logged);
  } finally {
    Object.assign(globalThis, { fetch });
    Object.assign(console, { log });
  }
}
const answer = (body, { status = 200, ...headers } = {}) => new Response(status === 304 ? null : JSON.stringify(body), { status, headers });
const spentFile = () => join(mkdtempSync(join(tmpdir(), 'odds-board-')), 'spent.json');
async function atTime(start, run) {
  const { now } = Date, clock = { now: start };
  Date.now = () => clock.now;
  try {
    await run(clock);
  } finally {
    Date.now = now;
  }
}

// The API, with one race, tomorrow afternoon
const later = { commence_time: tomorrowAt(14) };
const api = ({ events = [race({}, later)], prices = race({ one: { 'Red Rum': 5 }, two: { 'Red Rum': 6 } }, later), look, cost = 2, names = BOOKS } = {}) => {
  let looks = 0;
  return (url, options) => {
    if (url.pathname === '/v2/bookmakers') return answer({ data: [...Object.entries(names).map(([key, name]) => ({ key, name })), { key: 'swap', name: 'Swap', is_exchange: true }] });
    if (url.pathname === '/v2/events') return answer(events);
    if (url.searchParams.get('quote')) return answer({ cost });
    return look?.(++looks, options) ?? answer([prices], { etag: '"first"', 'x-tokens-cost': String(cost) });
  };
};

// ---- settings, odds and colour --------------------------------------------------------------------------------------

test('settings.json as it stands is right', () => assert.ok(readSettings()));

test('a wrong setting is named, with what it should be', () => {
  const wrong = change => {
    const s = clone(plan);
    change(s);
    return () => readSettings(JSON.stringify(s));
  };
  assert.throws(wrong(s => { s.colour = 'claret'; }), /colour: six figures after a #/);
  assert.throws(wrong(s => { s.terms = 'javascript:alert(1)'; }), /terms: a web address/);
  assert.throws(wrong(s => { s.help = 'https://'; }), /help: a web address/);
  assert.throws(wrong(s => { s.bookmakers = []; }), /bookmakers: 1 to 40 names/);
  assert.throws(wrong(s => { s.timeZone = 'Mars'; }), /timeZone/);
  assert.throws(wrong(s => { s.sports = ['tennis']; }), /sportDetails\.tennis/);
  assert.throws(wrong(s => { s.sports = ['football']; s.sportDetails.football.competitions = ['soccer_english_premier_league']; }), /football\.competitions: each one's key and the name/);
  assert.throws(wrong(s => { s.sportDetails.racing.markets = ['outright_winner']; }), /racing\.markets/);
  assert.throws(wrong(s => { s.alerts.sendTo = 'email'; }), /alerts\.sendTo/);
  assert.throws(wrong(s => { delete s.maxTokensADay; }), /maxTokensADay/);
  assert.throws(wrong(s => { s.sports = 5; }), /sports: at least one/);
  assert.throws(() => readSettings('null'), /name: the name your service goes by/);
  assert.throws(() => readSettings('{ "name": "Test & Sons", }'), /isn't valid JSON.*comma too many/);
  assert.ok(readSettings(`\uFEFF${JSON.stringify(plan)}`), 'the invisible mark some Windows editors put first');
});

test('a bookmaker can be written the way people write it', () => {
  assert.deepEqual(readSettings(JSON.stringify({ ...plan, bookmakers: ['Sky Bet', ' Bet365', 'sky_bet', '888sport'] })).bookmakers, ['sky_bet', 'bet365', '888sport']);
});

test('a price is written the way a bookmaker writes it', () => {
  const pairs = '1.001 1/1000, 1.005 1/200, 1.01 1/100, 1.33 1/3, 1.5 1/2, 1.62 8/13, 1.67 4/6, 1.91 10/11, 2 Evens, 2.1 11/10, 2.5 6/4, 2.875 15/8, 2.88 15/8, 3.25 9/4, 4.33 10/3, 5.5 9/2, 8.5 15/2, 21 20/1, 101 100/1, 1.61 61/100';
  for (const [price, text] of pairs.split(', ').map(pair => pair.split(' '))) assert.equal(fraction(Number(price)), text, price);
  assert.deepEqual([1.005, 1.615, 2.875, 5, 101].map(price => show(price, 'decimal')), ['1.005', '1.62', '2.88', '5.00', '101']);
});

test('words stand out from what is behind them, whatever colour is chosen', () => {
  for (const colour of ['#8a1538', '#ffd200', '#0b2a6f', '#000000', '#ffffff', '#00ff66', '#777777']) {
    for (const dark of [false, true]) {
      const p = palette(colour, dark), says = `${colour} ${dark ? 'dark' : 'light'}`;
      for (const [ink, behind] of [['sign-ink', 'sign'], ['best-ink', 'best'], ['text', 'paper'], ['text', 'shade'], ['quiet', 'paper'], ['quiet', 'shade'], ['accent', 'paper'], ['accent', 'shade']]) {
        assert.ok(contrast(p[ink], p[behind]) >= 4.5, `${ink} on ${behind}, ${says}: ${contrast(p[ink], p[behind]).toFixed(2)}`);
      }
      assert.ok(contrast(p.edge, p.shade) >= 3, `the edge of the best price, ${says}`);
    }
  }
});

// ---- making a board of what the API sends ---------------------------------------------------------------------------

test('every bookmaker with the longest price is marked, even when they round it differently', () => {
  const board = boardOf([shaped({ one: { 'Red Rum': 2.875 }, two: { 'Red Rum': 2.88 }, three: { 'Red Rum': 2.75 } })]);
  assert.deepEqual(board.events[0].markets[0].selections[0].best, ['one', 'two']);
});

test('a horse most bookmakers have taken down is a non-runner, whoever still prices it', () => {
  const field = { 'Red Rum': 3, Arkle: 4 };
  const { out, selections } = shaped({ one: field, two: field, three: field, four: { ...field, Shergar: 50 } }).markets[0];
  assert.deepEqual(out, ['Shergar']);
  assert.deepEqual(selections.map(s => s.name), ['Red Rum', 'Arkle']);
});

test('a horse they all take down at once is still named, until it is priced again', () => {
  const field = { 'Red Rum': 3, Arkle: 4 }, all = list => race({ one: list, two: list, three: list, four: list }), seen = {};
  const out = list => shape(all(list), 'racing', settings, BOOKS, seen).markets[0].out;
  assert.deepEqual([out(field), out({ 'Red Rum': 2 }), out(field)], [[], ['Arkle'], []]);
});

test('one bookmaker\'s own spelling is a runner and not a non-runner', () => {
  const field = { 'Red Rum': 3, Macao: 5 }, others = { one: field, two: field, three: field };
  const { out, selections } = shaped({ ...others, four: { 'Red Rum': 3, Macau: 6 } }).markets[0];
  assert.deepEqual([out, selections.map(s => [s.name, s.prices.four])], [[], [['Red Rum', 3], ['Macao', 6]]]);
  assert.deepEqual(shaped({ ...others, four: { 'Red Rum': 3, Shergar: 6 } }).markets[0].out, ['Shergar'], 'a name that is not like the one it lacks');
});

test('no name can break the board', () => {
  const field = { Constructor: 3, 'To String': 4, __proto: 5 };
  assert.deepEqual(shaped({ one: field, two: field, three: field, four: field }).markets[0].selections.map(s => s.name), ['Constructor', 'To String', '__proto']);
  const nameless = race({ one: { 'Red Rum': 3 } });
  nameless.bookmakers[0].markets[0].outcomes.push({ name: null, price: 4 });
  assert.deepEqual(shape(nameless, 'racing', settings, BOOKS).markets[0].selections.map(s => s.name), ['Red Rum']);
});

test('a bookmaker with a placeholder or a price nobody could have had is left out, and named', () => {
  const field = { 'Red Rum': 3, Arkle: 4 };
  assert.deepEqual(shaped({ one: field, two: field, three: { 'Red Rum': 1.01, Arkle: 1.01 } }).leftOut, ['Three Bet']);
  assert.deepEqual(shaped({ one: field, two: field, three: { 'Red Rum': 9, Arkle: 4 } }).leftOut, ['Three Bet']);
  assert.deepEqual(shaped({ one: field, two: field, three: { 'Red Rum': 3.4, Arkle: 4.5 } }).leftOut, []);
});

test('one horse is one line, however it is spelt, and a bookmaker with no price is named', () => {
  const event = shaped({ one: { "Marie D'altalinara": 5 }, two: { 'Marie Daltalinara': 6 }, three: { 'MARIE DALTALINARA (FR)': 5.5 }, four: { 'Marie Daltalinara#FR': 5 } });
  assert.deepEqual(event.markets[0].selections.map(s => [s.name, s.prices]), [["Marie D'Altalinara", { one: 5, two: 6, three: 5.5, four: 5 }]]);
  assert.deepEqual(event.without, ['Five Bet']);
  for (const spelt of ['Beale Street#GB', 'Beale Street (IRE)']) assert.equal(shaped({ one: { 'Beale Street': 5 }, two: { [spelt]: 6 } }).markets[0].selections.length, 1, spelt);
});

test('each-way terms are shown as given, and one place is win only', () => {
  const event = race({ one: { 'Red Rum': 5 }, two: { 'Red Rum': 5 }, three: { 'Red Rum': 5 } });
  Object.assign(event.bookmakers[0].markets[0], { places: 4, extra_place: true });
  event.bookmakers[1].markets[0].places = 1;
  delete event.bookmakers[2].markets[0].place_fraction;
  assert.deepEqual(shape(event, 'racing', settings, BOOKS).markets[0].eachWay, { one: { places: 4, fraction: 0.2, extra: true } });
});

test('a match has its teams in order, 2.5 goals and nothing else, and both teams to score', () => {
  const event = {
    id: 'm1', home_team: 'Leeds United', away_team: 'Hull City', sport_title: 'English Championship', competition_key: 'soccer_england_championship', commence_time: new Date(Date.now() + HOUR).toISOString(),
    bookmakers: [{ key: 'one', markets: [
      { key: 'h2h', outcomes: [{ name: 'Hull', side: 'away', price: 4 }, { name: 'Draw', price: 3.5 }, { name: 'Leeds United', price: 1.9 }] },
      { key: 'over_under', outcomes: [{ name: 'Over', side: 'over', point: 3.5, unit: 'goals', price: 3 }, { name: 'Over', side: 'over', point: 2.5, unit: 'cards', price: 9 }, { name: 'Over', side: 'over', point: 2.5, unit: 'goals', price: 1.8 }] },
      { key: 'btts', outcomes: [{ name: 'No', price: 2 }, { name: 'Yes', price: 1.8 }] },
    ] }],
  };
  const { name, group, markets } = shape(event, 'football', settings, BOOKS);
  assert.deepEqual([name, group], ['Leeds United v Hull City', 'Championship']);
  assert.deepEqual(markets.map(m => m.selections.map(s => [s.name, s.prices.one])), [[['Leeds United', 1.9], ['Draw', 3.5], ['Hull City', 4]], [['Over 2.5', 1.8]], [['Yes', 1.8], ['No', 2]]]);
});

// ---- the live feed --------------------------------------------------------------------------------------------------

test('it asks what a look costs, looks, and then asks only for what changed', async () => {
  await pretend(api({ look: n => (n === 2 ? answer(null, { status: 304, 'x-tokens-cost': '0' }) : undefined) }), async (asked, logged) => {
    const feed = liveFeed(settings, KEY, spentFile());
    assert.equal(await feed.look('racing'), 60);
    assert.equal(feed.spentToday(), 2);
    assert.equal(await feed.look('racing'), 60);
    assert.equal(feed.spentToday(), 2, 'a 304 is free');
    const looks = asked.filter(a => a.url.pathname === '/v2/odds/raw');
    assert.deepEqual(looks.map(a => [a.url.searchParams.get('quote'), a.headers['If-None-Match']]), [['true', undefined], [null, undefined], ['true', undefined], [null, '"first"']]);
    assert.ok(looks.every(a => a.headers['User-Agent'] === 'oddsrelay-odds-board')); // the API knows the board by its name
    assert.deepEqual(['sports', 'markets', 'bookmakers', 'eventIds'].map(name => looks[1].url.searchParams.get(name)), ['horse_racing', 'outright_winner', Object.keys(BOOKS).join(), 'r1']);
    assert.equal(feed.board('racing').events[0].markets[0].selections[0].prices.two, 6);
    assert.match(logged.join('\n'), /a look costs 2 tokens now\. A whole day of looks at everything here can cost 2880, and your limit is 3000$/m);
    const both = liveFeed({ ...settings, sports: ['racing', 'football'] }, KEY, spentFile());
    for (const sport of ['racing', 'football']) await both.look(sport);
    assert.match(logged.join('\n'), /football: a look costs .* can cost 3168, and your limit is 3000, so it will look less often$/m);
  });
});

test('it stops at the day\'s limit, says so on the page, and a restart does not start the count again', async () => {
  const file = spentFile(), small = { ...settings, maxTokensADay: 5 };
  await pretend(api(), async (asked, logged) => {
    const feed = liveFeed(small, KEY, file), page = async () => (await ask(site(small, feed), '/')).body;
    await feed.look('racing');
    assert.match(await page(), /<body class="">\s*<div class="tape"><\/div>/);
    for (let i = 0; i < 3; i++) await feed.look('racing');
    assert.equal(feed.spentToday(), 4, 'two looks at 2 tokens, and no third');
    assert.match(await page(), /no longer being updated today.*day's limit/s);
    assert.match(await page(), /<body class="stale">\s*<div class="tape"><p><strong>Prices from \d\d:\d\d, not updating\./, 'and in the bar that stays in sight');
    assert.equal(logged.filter(text => /stopped at the day's limit, with 4 of 5 tokens spent and 2 needed for a look/.test(text)).length, 1);
    const again = liveFeed(small, KEY, file);
    assert.equal(again.spentToday(), 4);
    await again.look('racing');
    assert.equal(again.board('racing').trouble, 'limit');
    const tiny = liveFeed({ ...settings, maxTokensADay: 1 }, KEY, spentFile());
    await tiny.look('racing');
    assert.match(logged.at(-1), /a look costs 2 tokens, more than the whole of maxTokensADay \(1\)\. There can be no prices until you raise it/);
    assert.doesNotMatch((await ask(site(small, tiny), '/')).body, /after midnight/);
  });
});

test('when the limit can\'t pay for a look a minute it looks less often, and lasts the day', async () => {
  const midnight = new Date().setUTCHours(24, 0, 0, 0), waits = [];
  await atTime(midnight - 18 * HOUR, clock => pretend(api({ cost: 3 }), async (asked, logged) => {
    const feed = liveFeed({ ...settings, timeZone: 'UTC', maxTokensADay: 1500 }, KEY, spentFile());
    for (; clock.now < midnight - HOUR / 6; clock.now += waits.at(-1) * 1000) {
      waits.push(await feed.look('racing'));
      assert.equal(feed.board('racing').trouble, '');
    }
    assert.ok(Math.min(...waits) > 120 && Math.max(...waits) < 140, `${Math.min(...waits)} to ${Math.max(...waits)} seconds`);
    assert.ok(feed.spentToday() > 1450 && feed.spentToday() <= 1500, `${feed.spentToday()} spent`);
    assert.match(logged[0], /can cost 4320, and your limit is 1500, so it will look less often$/);
  }));
});

test('the limit holds when a look costs more than the last one did', async () => {
  let cost = 2;
  await pretend((...call) => api({ cost })(...call), async () => {
    const feed = liveFeed({ ...settings, maxTokensADay: 100 }, KEY, spentFile());
    await feed.look('racing');
    cost = 99;
    await feed.look('racing');
    assert.equal(feed.spentToday(), 2);
    assert.equal(feed.board('racing').trouble, 'limit');
  });
});

test('a look that never answered counts, and a spent.json somebody has typed in does not turn the limit off', async () => {
  const file = spentFile(), day = new Intl.DateTimeFormat('en-CA', { timeZone: settings.timeZone, dateStyle: 'short' }).format(Date.now());
  await pretend(api({ look: () => { throw new TypeError('fetch failed'); } }), async (asked, logged) => {
    const feed = liveFeed(settings, KEY, file);
    await feed.look('racing');
    assert.deepEqual([feed.spentToday(), feed.board('racing').trouble], [2, 'error']);
    assert.match(logged.at(-1), /racing: could not reach the API\. Trying again in 60 seconds$/);
  });
  for (const text of [`{"day":"${day}","tokens":"lots"}`, `{"day":"${day}","tokens":-500}`, `{"day":"${day}"}`, 'null', '{']) {
    writeFileSync(file, text);
    assert.equal(liveFeed(settings, KEY, file).spentToday(), 0, text);
  }
});

test('a race put back stays on the board, and a bookmaker that was missing joins it by itself', async () => {
  const prices = { one: { 'Red Rum': 5 }, two: { 'Red Rum': 6 } };
  let start, names = { one: 'One Bet' };
  await atTime(Date.parse(tomorrowAt(12)), clock => pretend((...call) => {
    const now = race(prices, { commence_time: new Date(start).toISOString() });
    return api({ events: [now], prices: now, names })(...call);
  }, async () => {
    const feed = liveFeed(settings, KEY, spentFile());
    start = clock.now + 30_000;
    await feed.look('racing');
    assert.deepEqual(feed.board('racing').bookmakers, { one: 'One Bet' });
    clock.now += 60_000;
    assert.deepEqual(feed.board('racing').events, [], 'gone at its start time');
    start += 600_000;
    names = BOOKS;
    await feed.look('racing');
    assert.deepEqual(feed.board('racing').events.map(e => e.startsAt), [new Date(start).toISOString()]);
    assert.deepEqual(feed.board('racing').bookmakers, BOOKS);
  }));
});

test('one race that can\'t be read is left out and named, and a reply that isn\'t JSON is called that', async () => {
  const both = [race({ one: { 'Red Rum': 5 } }, later), race({ one: { Arkle: 5 } }, { id: 'r2', venue: 'Sandown', commence_time: 'soon' })];
  await pretend(api({ look: n => (n === 1 ? answer(both, { 'x-tokens-cost': '2' }) : new Response('<html>')) }), async (asked, logged) => {
    const feed = liveFeed(settings, KEY, spentFile());
    await feed.look('racing');
    assert.deepEqual([feed.board('racing').events.map(e => e.id), feed.board('racing').trouble], [['r1'], '']);
    assert.match(logged.join('\n'), /left out Sandown, soon, which can't be read/);
    await feed.look('racing');
    assert.match(logged.at(-1), /HTTP 200 but the reply was cut short or was not JSON/);
  });
});

test('it waits as long as a 429 says, and twice as long after each failure, then recovers', async () => {
  const busy = n => (n === 1 ? new Response(null, { status: 429, headers: { 'retry-after': '700' } }) : n < 8 ? new Response('', { status: 502 }) : undefined);
  await pretend(api({ look: busy }), async () => {
    const feed = liveFeed(settings, KEY, spentFile()), waits = [];
    for (let i = 0; i < 7; i++) waits.push(await feed.look('racing'));
    assert.deepEqual(waits, [700, 120, 240, 480, 900, 900, 900]);
    assert.match((await ask(site(settings, feed), '/')).body, /not coming through/);
    assert.equal(await feed.look('racing'), 60);
    assert.equal(feed.board('racing').trouble, '');
  });
});

test('the key is in no page, no reply and no log line, even when an error quotes it', async () => {
  const quotes = () => { throw new TypeError(`Headers.append: "Bearer ${KEY}" is an invalid header value.`); };
  await pretend(api({ look: n => (n === 2 ? quotes() : undefined) }), async (asked, logged) => {
    const feed = liveFeed(settings, KEY, spentFile()), handler = site(settings, feed), seen = [];
    for (let i = 0; i < 3; i++) {
      await feed.look('racing');
      for (const url of ['/', '/board.json', '/?event=r1', '/?event=gone', '/nowhere']) seen.push(JSON.stringify(await ask(handler, url)));
    }
    assert.equal(asked[0].headers.Authorization, `Bearer ${KEY}`, 'it does go to the API');
    assert.ok(asked.every(a => !a.url.href.includes(KEY)), 'but never in an address');
    assert.match(logged.join('\n'), /\[your key\]/);
    assert.ok(![...seen, ...logged].some(text => text.includes(KEY)));
  });
});

test('it shows the courses in the settings, soonest first, and nothing from abroad or an exchange', async () => {
  const events = [['a', 'Ascot', 15], ['b', 'Ffos-las', 13], ['c', 'Sandown', 3], ['d', 'Ascot (AUS)', 14], ['e', 'Oi', 14], ['f', 'Ascot', 16, 'Ante-Post Gold Cup']].map(([id, venue, hour, event_name]) => race({}, { id, venue, event_name, commence_time: tomorrowAt(hour) }));
  const withSwap = { ...settings, bookmakers: ['one', 'swap'], sportDetails: { racing: { ...settings.sportDetails.racing, hoursAhead: 72 } } };
  await pretend(api({ events }), async (asked, logged) => {
    await liveFeed(withSwap, KEY, spentFile()).look('racing');
    const query = asked.at(-1).url.searchParams;
    assert.deepEqual([query.get('eventIds'), query.get('bookmakers')], ['b,a', 'one']);
    assert.match(logged.join('\n'), /no bookmaker in region uk is called swap at present\. The ones there are: five, four, one, three, two/);
    assert.match(logged.join('\n'), /left out.*Sandown, Oi|left out.*Oi, Sandown/);
  });
});

test('a look asks for the next 50 races, and for nothing when it knows none of the bookmakers', async () => {
  const looks = asked => asked.filter(a => a.url.pathname === '/v2/odds/raw').map(a => a.url.searchParams.get('eventIds').split(',').length);
  await pretend(api({ events: Array.from({ length: 52 }, (_, i) => race({}, { ...later, id: `r${i}` })) }), async asked => {
    const feed = liveFeed(settings, KEY, spentFile());
    await feed.look('racing');
    assert.deepEqual([looks(asked), feed.board('racing').later], [[50, 50], 2]);
  });
  await pretend(api({ names: { six: 'Six Bet' } }), async asked => {
    await liveFeed(settings, KEY, spentFile()).look('racing');
    assert.deepEqual(looks(asked), [], 'with no bookmaker to name there is nothing to ask for');
  });
});

test('matches are listed by competition and priced as the whole sport, which costs far less', async () => {
  const match = { id: 'm1', home_team: 'Leeds United', away_team: 'Hull City', competition_key: 'soccer_england_championship', commence_time: tomorrowAt(14), bookmakers: [] };
  await pretend(api({ events: [match, { ...match, id: 'm2', competition_key: 'soccer_premier_league_cup' }], prices: match }), async asked => {
    const feed = liveFeed({ ...settings, sports: ['football'] }, KEY, spentFile());
    await feed.look('football');
    const sent = (path, name) => asked.filter(a => a.url.pathname === path).map(a => a.url.searchParams.get(name));
    assert.deepEqual([sent('/v2/events', 'sport'), sent('/v2/odds/raw', 'sports'), sent('/v2/odds/raw', 'eventIds')], [['soccer_england_championship'], ['soccer', 'soccer'], ['m1', 'm1']], 'and the under-21s are left out');
    assert.equal(feed.board('football').events[0].group, 'Championship');
  });
});

// ---- pages ----------------------------------------------------------------------------------------------------------

test('a name from outside is text and never part of the page', async () => {
  const bad = '"><script>alert(1)</script><img src=x>', names = Object.fromEntries(Object.keys(BOOKS).map(key => [key, bad]));
  const board = boardOf([shape(race({ one: { [bad]: 5 }, two: { 'Red Rum': 5 } }, { venue: bad, id: bad }), 'racing', settings, names)]);
  const handler = site(settings, { board: () => ({ ...board, bookmakers: names }) }), query = encodeURIComponent(bad);
  for (const url of ['/', `/?event=${query}`, `/?group=${query}`, `/?group=${query}x`, `/?sport=${query}`, `/?at=${query}`]) {
    const { body, headers } = await ask(handler, url);
    assert.ok(!/<script>alert|<img/.test(body), url);
    assert.match(headers['Content-Security-Policy'], /^default-src 'none'; style-src 'sha256-[^ ]+'; script-src 'sha256-/);
  }
});

test('a page can be read and nothing else, and a wrong address says so', async () => {
  const handler = site(settings, { board: () => boardOf([]) });
  assert.equal((await ask(handler, '/')).status, 200);
  assert.match((await ask(handler, '/')).body, /No races in the next 36 hours/);
  assert.equal((await ask(handler, '/', 'POST')).status, 405);
  for (const url of ['/nowhere', '//elsewhere.example/', '/?sport=tennis', '/?event=gone']) assert.equal((await ask(handler, url)).status, 404, url);
  assert.equal((await ask(handler, '/board.json')).status, 404, 'live prices are not given as data');
});

test('whoever was watching a race that has gone gets the next ones there', async () => {
  const handler = site(settings, { board: () => boardOf([shaped({ one: { 'Red Rum': 5 } })]) });
  const { status, body } = await ask(handler, '/?event=gone&group=Ascot');
  assert.equal(status, 200);
  assert.match(body, /no longer on the board.*Each one leaves it at its start time.*id="r1"/s);
  assert.deepEqual(body.match(/event=r1[^"]*/g), Array(2).fill('event=r1&#38;group=Ascot'), 'so every link to a race says where it is');
  const last = await ask(handler, '/?event=gone&group=Sandown');
  assert.equal(last.status, 200);
  assert.match(last.body, /<h1>Next races<.*These are the next races\..*id="r1"/s, 'or the next ones anywhere, after the last one there');
});

test('the page says when a race starts, on the days the clocks change too', async () => {
  for (const [now, start, says] of [
    ['2026-12-25T12:00:00Z', '2026-12-25T12:20:00Z', /^in 20 min$/],
    ['2026-12-25T12:00:00Z', '2026-12-25T13:05:00Z', /^in 1 h 5 min$/],
    ['2027-03-27T23:30:00Z', '2027-03-28T13:00:00Z', /^tomorrow$/], // a day of 23 hours
    ['2027-03-27T23:30:00Z', '2027-03-29T13:00:00Z', /^Mon,? 29 Mar$/],
    ['2027-10-30T23:30:00Z', '2027-10-31T13:00:00Z', /^in 13 h 30 min$/], // and one of 25
    ['2027-10-30T23:30:00Z', '2027-11-01T13:00:00Z', /^tomorrow$/],
  ]) {
    const board = { ...boardOf([shaped({ one: { 'Red Rum': 5 } }, { commence_time: start })], Date.parse(now)), timeZone: 'Europe/London' };
    const { body } = await ask(site(settings, { board: () => board }), '/');
    assert.match(body.match(/<small>([^<]*)<\/small><\/h2>/)[1], says, `${start}, seen at ${now}`);
  }
});

test('the page says who is missing and why, 18+, and where to get help', async () => {
  const field = { 'Red Rum': 3, Arkle: 4 };
  const board = boardOf([shaped({ one: field, two: field, three: field, four: { 'Red Rum': 9, Arkle: 4, Shergar: 50 } })]);
  const { body } = await ask(site(settings, { board: () => board }), '/');
  for (const part of ['1/5 <small>3 places</small>', 'or fewer: Shergar.', 'No price here from Five Bet.', 'out of line with the others: Four Bet.', '<p class="adults">18+</p>', '<a href="https://www.gambleaware.org">gambleaware.org</a>']) {
    assert.ok(body.includes(part), part);
  }
});

test('the columns line up, a price they all share is not marked, and a bookmaker with no each-way terms is named', async () => {
  const winOnly = race({ one: { 'Red Rum': 5, Arkle: 3 }, two: { 'Red Rum': 5, Arkle: 4 } });
  winOnly.bookmakers[1].markets[0].places = 1;
  const board = boardOf([shape(winOnly, 'racing', settings, BOOKS), shaped({ three: { Shergar: 5 } }, { id: 'r2' })]);
  const { body } = await ask(site(settings, { board: () => board }), '/');
  assert.equal(body.match(/<th role="columnheader">/g).length, 2 * Object.keys(BOOKS).length);
  assert.deepEqual(body.match(/class="best">[^<]*/g), ['class="best">3/1']);
  assert.match(body, /No each-way terms to show for Two Bet\./);
});

test('a bookmaker\'s name may break where its second word starts, and a longer word is written smaller instead', async () => {
  const board = { ...boardOf([shaped({ one: { 'Red Rum': 5 } })]), bookmakers: { one: 'BoyleSports', two: 'Sportingbet', three: 'Ladbrokes', four: 'Paddy Power' } };
  const { body } = await ask(site(settings, { board: () => board }), '/');
  for (const cell of ['"columnheader">Boyle<wbr>Sports<', '"columnheader" class="long">Sporting<wbr>bet<', '"columnheader" class="long">Ladbrokes<', '"columnheader">Paddy Power<']) assert.ok(body.includes(cell), cell);
});

const recorded = { skip: !existsSync(new URL('recording/racing.json', import.meta.url)) && 'the recorded day is not here' };

test('every screen and reply of the recorded day says that it is a recording', recorded, async () => {
  const { racing, football } = settings.sportDetails;
  const everything = { racing: { ...racing, courses: undefined }, football: { ...football, competitions: undefined } };
  const twoSports = { ...settings, sports: ['racing', 'football'], bookmakers: ['bet365', 'sky_bet', 'paddy_power', 'betfred'], sportDetails: everything };
  const handler = site(twoSports, null), notice = 'Recording, not live. Saturday 12 December 2026';
  let screens = 0;
  const check = async (url, status, method) => {
    const { body, ...reply } = await ask(handler, url, method);
    assert.equal(reply.status, status, url);
    if (url.startsWith('/board.json')) assert.equal(JSON.parse(body).notice, notice, url);
    else {
      assert.match(body, /<title>Recording, not live\. Saturday 12 December 2026: /, url);
      assert.match(body, /<strong>Recording, not live\.<\/strong> Saturday 12 December 2026/, url);
      assert.match(body, /<meta name="robots" content="noindex">/, url);
      assert.match(body, /Recording from <a href="https:\/\/oddsrelay\.io">OddsRelay<\/a>/, `${url} names OddsRelay, as the recording's licence asks`);
      assert.ok(!/undefined|NaN|\[object|>null/.test(body.replace(/<script>.*<\/script>/s, '')), url);
    }
    screens += 1;
  };
  for (const sport of twoSports.sports) {
    for (const at of ['07:00', '11:20', '14:40', '18:00']) {
      const { events } = recordedBoard(twoSports, sport, at);
      const links = [...new Set(events.map(e => `group=${encodeURIComponent(e.group)}`)), ...events.slice(0, 8).map(e => `event=${e.id}`), 'odds=decimal'];
      for (const link of ['', ...links]) for (const path of ['/', '/board.json']) await check(`${path}?sport=${sport}&at=${at}&${link}`, 200);
    }
  }
  for (const [url, status, method] of [['/nowhere', 404], ['/?event=gone', 404], ['/?sport=tennis', 404], ['/board.json?event=gone&group=Cheltenham', 404], ['/board.json?sport=tennis', 404], ['/', 405, 'POST']]) await check(url, status, method);
  assert.ok(screens > 200, `${screens} screens read`);
});

test('the recorded day has the courses and leagues of the settings, as a live one does', recorded, () => {
  const { racing, football } = settings.sportDetails;
  const some = { racing: { ...racing, courses: ['Fairyhouse'] }, football: { ...football, competitions: { soccer_english_premier_league: 'EPL' } } };
  const groups = sport => recordedBoard({ ...settings, bookmakers: ['bet365'], sportDetails: some }, sport, '11:20').events.map(e => e.group);
  assert.deepEqual([...new Set(groups('racing'))], ['Fairyhouse (Ireland)']);
  assert.deepEqual(groups('football'), ['EPL', 'EPL', 'EPL', 'EPL']);
  const notes = recordedNotes({ ...settings, sports: ['racing', 'football'], bookmakers: ['bet365', 'nobody'], sportDetails: some }).join('\n');
  assert.match(notes, /recorded racing is called nobody\. The ones there are: .*\nracing: left out, as not on settings\.json's list of courses: .*Lingfield/, 'and the terminal says what is left out');
  assert.match(notes, /\nfootball: left out, as not on settings\.json's list of competitions: soccer_england_league_one, (?!.*soccer_english_premier_league)/);
});

test('the recorded day moves as that day did: prices, non-runners, starts and alerts', recorded, async () => {
  const day = {
    ...settings, bookmakers: ['bet365', 'sky_bet', 'paddy_power', '888sport', 'betfred', 'boylesports', 'unibet', '10bet'],
    alerts: { sendTo: 'nobody', movedByPercent: 25, atBookmakers: 2, longestPrice: 13, hoursBefore: 2, everyMinutes: 30 },
    sportDetails: { racing: { ...settings.sportDetails.racing, courses: undefined } },
  };
  const winner = (at, start) => recordedBoard(day, 'racing', at).events.find(e => e.startsAt.includes(`T${start}`))?.markets[0];
  const willowTide = at => winner(at, '12:12').selections.find(s => s.name === 'Willow Tide').prices.sky_bet;
  assert.deepEqual([willowTide('11:00'), willowTide('12:10'), winner('12:20', '12:12')], [3.5, 2.62, undefined]);
  const television = at => [winner(at, '12:05').selections.some(s => s.name === 'Television'), winner(at, '12:05').out.includes('Television')];
  assert.deepEqual([television('10:50'), television('11:00')], [[true, false], [false, true]], 'a runner, and then a non-runner');
  await pretend(null, async (asked, logged) => {
    await replay(day, recordedBoard, 'terminal');
    assert.equal(logged.length, 21, 'as many messages as the README says');
    assert.match(logged.join('\n'), /12:12 Lingfield\nWillow Tide: 5\/2 to /, 'one of them for a race that could not wait half an hour');
  });
});

test('every recorded price reads back as itself, and nothing is on show that should not be', recorded, () => {
  for (const name of ['racing', 'football']) {
    const text = readFileSync(new URL(`recording/${name}.json`, import.meta.url), 'utf8');
    assert.ok(!/betfair|smarkets|matchbook|https?:|timestamp|processed_at|last_read|card_read/i.test(text), name);
    const prices = new Set(JSON.parse(text).events.flatMap(e => e.markets.flatMap(m => Object.values(m.prices).flat(2).filter(Array.isArray).map(([, price]) => price))).filter(Boolean));
    assert.ok(prices.size > 100);
    for (const price of prices) {
      const [over, under = 1] = fraction(price).replace('Evens', '1/1').split('/');
      assert.ok(Math.abs(over / under + 1 - price) < 0.0051, `${price} is not ${fraction(price)}`);
    }
    const { boards, bookmakers } = JSON.parse(text), all = { ...settings, bookmakers: Object.keys(bookmakers), sportDetails: { [name]: { ...settings.sportDetails[name], courses: undefined, competitions: undefined } } };
    for (const time of boards) assert.equal(new Set(recordedBoard(all, name, time).events.flatMap(e => e.markets.flatMap(m => m.selections.flatMap(s => Object.keys(s.prices))))).size, all.bookmakers.length, `every bookmaker has prices at ${time}`);
  }
});

// ---- alerts ---------------------------------------------------------------------------------------------------------

const moves = (before, after, minutes = 10, change = {}) => {
  const told = new Map(), start = Date.now(), alerts = { ...settings.alerts, ...change };
  findMoves(told, boardOf([shaped(before)], start), alerts);
  return findMoves(told, boardOf([shaped(after)], start + minutes * 60_000), alerts);
};

test('a move is told once for all the bookmakers that made it', () => {
  const board = boardOf([shaped({ one: { 'Red Rum': 6 } })]);
  const { text } = writeAlert(moves({ one: { 'Red Rum': 6 }, two: { 'Red Rum': 6 }, three: { 'Red Rum': 5.5 } }, { one: { 'Red Rum': 4 }, two: { 'Red Rum': 4 }, three: { 'Red Rum': 4 } }), board, settings, 'terminal');
  assert.match(text, /^\d\d:\d\d Ascot\nRed Rum: 5\/1 to 3\/1 \(One Bet, Two Bet\), 9\/2 to 3\/1 \(Three Bet\)$/);
});

test('a small move, a lone bookmaker, a long price and a race far off are not told', () => {
  const both = price => ({ one: { 'Red Rum': price }, two: { 'Red Rum': price } });
  assert.equal(moves(both(5), both(4)).length, 1);
  assert.equal(moves(both(5), both(4.5)).length, 0);
  assert.equal(moves(both(5), { one: { 'Red Rum': 4 }, two: { 'Red Rum': 5 } }).length, 0);
  assert.equal(moves(both(34), both(21)).length, 0);
  assert.equal(moves(both(5), both(4), 10, { hoursBefore: 0.5 }).length, 0);
});

test('one bookmaker up and one down are not two that agree', () => {
  const before = { one: { 'Red Rum': 6 }, two: { 'Red Rum': 9 } }, after = { one: { 'Red Rum': 9 }, two: { 'Red Rum': 6 } };
  assert.equal(moves(before, after).length, 0);
  assert.equal(moves(before, after, 10, { atBookmakers: 1 }).length, 2);
});

test('prices cut because a runner came out are not told', () => {
  const before = { 'Red Rum': 6, Arkle: 3, Shergar: 2.5 }, after = { 'Red Rum': 4, Arkle: 2 };
  assert.equal(moves({ one: before, two: before }, { one: after, two: after }).length, 0);
  assert.equal(moves({ one: before, two: before }, { one: { ...after, Shergar: 5 }, two: { ...after, Shergar: 5 } }).length, 3);
});

test('alerts keep their distance, and one that could not be sent is tried again', async () => {
  const memory = newMemory(), start = Date.now(), at = (price, minutes) => boardOf([shaped({ one: { 'Red Rum': price }, two: { 'Red Rum': price } })], start + minutes * 60_000);
  process.env.DISCORD_WEBHOOK_URL = 'https://discord.example/webhook';
  let status = 500;
  await pretend(() => new Response(null, { status }), async asked => {
    const look = (price, minutes) => alertIfMoved(memory, at(price, minutes), settings, 'discord');
    assert.equal(await look(8, 0), undefined);
    await assert.rejects(look(6, 1), /Discord refused the alert: HTTP 500$/);
    status = 204;
    assert.match(await look(6, 2), /7\/1 to 5\/1/);
    assert.equal(await look(4, 3), undefined, 'too soon after the last one');
    assert.match(await look(4, 12), /5\/1 to 3\/1/);
    assert.equal(asked.length, 3);
  });
});

test('a move in a race that starts before the next message is due goes early, but never straight after the last one', async () => {
  const memory = newMemory(), start = Date.now(), soon = { commence_time: new Date(start + 10 * 60_000).toISOString() }, told = [];
  await pretend(null, async () => {
    for (const [price, minutes] of [[8, 0], [6, 1], [4, 3], [4, 5]]) { // a message is due every 10 minutes, so an early one after 3 and a bit
      told.push(await alertIfMoved(memory, boardOf([shaped({ one: { 'Red Rum': price }, two: { 'Red Rum': price } }, soon)], start + minutes * 60_000), settings, 'terminal'));
    }
  });
  assert.deepEqual(told.map(Boolean), [false, true, false, true]);
});

test('a race that is not today has its weekday in the alert', () => {
  const event = shaped({ one: { 'Red Rum': 6 } }, { commence_time: '2026-12-26T12:25:00Z' }), [market] = event.markets;
  const heading = now => writeAlert([{ event, market, selection: market.selections[0], moved: [{ bookmaker: 'one', from: 6, to: 4 }] }], boardOf([event], Date.parse(now)), settings, 'terminal').text.split('\n')[0];
  assert.match(heading('2026-12-25T12:25:00Z'), /^Sat,? 12:25 Ascot$/);
  assert.equal(heading('2026-12-26T11:25:00Z'), '12:25 Ascot');
});

test('a long list is cut short, says how much is missing, and the rest is told the next time', async () => {
  const field = first => Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`Runner ${i + 1}`, first + i * 0.1]));
  const memory = newMemory(), start = Date.now(), look = (first, minutes) => alertIfMoved(memory, boardOf([shaped({ one: field(first), two: field(first) })], start + minutes * 60_000), settings, 'terminal');
  await pretend(null, async () => {
    await look(8, 0);
    assert.match(await look(4, 1), /Ascot\nRunner 1: .*\n\nRunner 2: .*\n\nRunner 12: [^\n]*\n\nAnd 8 more\.$/s, 'with a clear line between runners');
    assert.match(await look(4, 12), /Ascot\nRunner 13: .*\nRunner 20: [^\n]*$/s);
    assert.equal(await look(4, 23), undefined);
  });
});

test('--test sends exactly one message: an alert of the recorded day or, when there is none, a line that says it is a test', async () => {
  const start = Date.now(), missing = () => { throw Object.assign(new Error('no such file'), { code: 'ENOENT' }); };
  const day = prices => (_, sport, at = 0) => ({ ...boardOf([shaped({ one: { 'Red Rum': prices[at] }, two: { 'Red Rum': prices[at] } })], start + at * 600_000), times: Object.keys(prices) });
  process.env.DISCORD_WEBHOOK_URL = 'https://discord.example/webhook';
  for (const [recording, says] of [[day([8, 5, 3]), /7\/1 to 4\/1/], [day([8, 8, 8]), /^This is a test\. Price alerts from Test & Sons will arrive here\.$/], [missing, /^This is a test\./]]) {
    await pretend(() => new Response(null, { status: 204 }), async asked => {
      const text = await replay(settings, recording, 'discord', true);
      assert.match(text, says);
      assert.deepEqual(asked.map(a => JSON.parse(a.body).content), [text]);
    });
  }
  await pretend(() => new Response(null, { status: 404 }), () => assert.rejects(replay(settings, missing, 'discord', true), /Discord refused the alert: HTTP 404$/));
});

test('the people who follow the alerts are told when they stop, once, and when they are back', async () => {
  const memory = newMemory(), start = Date.now(), shown = [];
  await pretend(null, async (asked, logged) => {
    for (const [minutes, trouble] of [[0, ''], [10, 'error'], [21, 'error'], [36, 'error'], [40, ''], [41, '']]) {
      const board = boardOf([shaped({ one: { 'Red Rum': 5 } })], start + minutes * 60_000);
      shown.push(await alertIfMoved(memory, { ...board, trouble, checkedAt: new Date(trouble ? start : board.now).toISOString() }, settings, 'terminal'));
    }
    assert.deepEqual(logged, shown.filter(Boolean).map(text => `${text}\n`), 'and it is sent');
  });
  assert.deepEqual(shown.map(Boolean), [false, false, true, false, true, false]);
  assert.match(shown[2], /^Racing: no new prices since \d\d:\d\d, so no alerts until they are back\.$/);
  assert.match(shown[4], /^Racing: prices are back, and so are the alerts\.$/);
});

test('Discord and Telegram get their own kind of message, and an error never gives the address away', async () => {
  const event = shape(race({ one: { '<b>@everyone</b> *': 6 }, two: { '<b>@everyone</b> *': 6 } }), 'racing', settings, BOOKS);
  const told = [{ event, market: event.markets[0], selection: event.markets[0].selections[0], moved: [{ bookmaker: 'one', from: 6, to: 5 }] }];
  const board = { ...boardOf([event]), notice: 'Recording, not live. Saturday 12 December 2026' };
  Object.assign(process.env, { DISCORD_WEBHOOK_URL: 'https://discord.example/webhook-secret', TELEGRAM_BOT_TOKEN: 'bot-secret', TELEGRAM_CHAT_ID: '42' });
  let fail = false;
  await pretend(() => { if (fail) throw new Error('connect ECONNREFUSED webhook-secret bot-secret'); return answer({}); }, async asked => {
    for (const kind of ['discord', 'telegram']) await send(writeAlert(told, board, settings, kind).text, kind);
    const [discord, telegram] = asked.map(a => ({ url: a.url.href, ...JSON.parse(a.body) }));
    assert.equal(discord.url, 'https://discord.example/webhook-secret');
    assert.deepEqual(discord.allowed_mentions, { parse: [] });
    assert.match(discord.content, /^\*\*Recording, not live\. Saturday 12 December 2026, \d\d:\d\d\*\*/);
    assert.match(discord.content, /\n\*\*[^\n]*\\@everyone[^\n]*\*\*: 5\/1 to 4\/1 \(One Bet\)$/, 'the runner in bold, and only the runner');
    assert.equal(telegram.url, 'https://api.telegram.org/botbot-secret/sendMessage');
    assert.equal(telegram.chat_id, '42');
    assert.match(telegram.text, /^<b>Recording, not live\..*\n<b>&lt;b&gt;@everyone&lt;\/b&gt; \*<\/b>: 5\/1 to 4\/1 \(One Bet\)$/s);
    fail = true;
    for (const kind of ['discord', 'telegram']) await assert.rejects(send('x', kind), err => !/secret/.test(err.message) && /could not be reached/.test(err.message));
  });
  await pretend(() => answer({ ok: false, description: 'Bad Request: chat not found' }, { status: 400 }), () => assert.rejects(send('x', 'telegram'), /Telegram refused the alert: HTTP 400 Bad Request: chat not found$/));
  delete process.env.DISCORD_WEBHOOK_URL;
  await assert.rejects(send('x', 'discord'), /\.env needs DISCORD_WEBHOOK_URL/);
  delete process.env.TELEGRAM_CHAT_ID;
  assert.throws(() => checkSecrets('telegram'), /\.env needs TELEGRAM_CHAT_ID$/);
  checkSecrets('terminal');
});
