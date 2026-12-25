// The page. Every screen is made here, on the server, from one board (server.js says what is in a board).
import { createHash } from 'node:crypto';

// ---- odds -----------------------------------------------------------------------------------------------------------

// The fractions bookmakers use, in their own spelling: 6/4, never 3/2
const USUAL = '1/1000 1/500 1/250 1/200 1/100 1/66 1/50 1/40 1/33 1/25 1/20 1/16 1/14 1/12 1/10 1/9 1/8 1/7 2/13 1/6 2/11 1/5 2/9 1/4 2/7 3/10 1/3 4/11 2/5 4/9 1/2 8/15 4/7 8/13 4/6 8/11 4/5 5/6 10/11 1/1 11/10 6/5 5/4 11/8 6/4 13/8 7/4 15/8 2/1 9/4 5/2 11/4 3/1 10/3 7/2 4/1 9/2 5/1 11/2 6/1 13/2 7/1 15/2 8/1 17/2 9/1'
  .split(' ').map(text => [text, text.split('/')[0] / text.split('/')[1]]);

// Bookmakers round their decimals, so 2.875 and 2.88 are both 15/8
export function fraction(price) {
  const odds = price - 1, off = value => Math.abs(value - odds);
  const [text, value] = USUAL.reduce((a, b) => (off(b[1]) < off(a[1]) ? b : a));
  if (off(value) < 0.0051) return text === '1/1' ? 'Evens' : text;
  for (const under of [1, 2, 4, 5, 8, 10, 20, 25, 3, 6, 7, 9, 11, 12, 13, 15, 50, 100]) {
    const over = Math.round(odds * under);
    if (over && off(over / under) < 0.0051) return `${over}/${under}`;
  }
  return `${Math.round(odds * 100)}/100`;
}

// 1.615 is held as 1.61499..., so without that last hair it would be written 1.61 beside the 1.62 of everybody else's 8/13
export const show = (price, odds) => (odds === 'decimal' ? (price + 1e-9).toFixed(price < 1.01 ? 3 : price < 100 ? 2 : 0) : fraction(price));

// ---- colour ---------------------------------------------------------------------------------------------------------

// Every tint on the page is made from the service's one colour, so changing that colour changes everything
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, share) => `#${rgb(a).map((v, i) => Math.round(v * share + rgb(b)[i] * (1 - share)).toString(16).padStart(2, '0')).join('')}`;
const brightness = hex => {
  const [r, g, b] = rgb(hex).map(v => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => {
  const [dark, light] = [brightness(a), brightness(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
};
const inkOn = colour => (contrast(colour, '#ffffff') >= contrast(colour, '#000000') ? '#ffffff' : '#000000');

// The colour, changed no more than it takes to stand out from what is behind it. On a dark page it is turned up before any
// white goes in, which would make a strong colour pale
function standOut(colour, behind, needed) {
  const ink = inkOn(behind), most = Math.max(...rgb(colour), 1);
  const strong = ink === '#ffffff' ? `#${rgb(colour).map(v => Math.round(v * 255 / most).toString(16).padStart(2, '0')).join('')}` : colour;
  for (const [from, to] of [[colour, strong], [strong, ink]]) {
    for (let share = 1; share > 0; share -= 0.05) {
      const tint = mix(from, to, share);
      if (contrast(tint, behind) >= needed) return tint;
    }
  }
  return ink;
}

export function palette(colour, dark) {
  const paper = dark ? mix(mix(colour, '#808080', 0.4), '#000000', 0.2) : '#ffffff';
  const shade = dark ? mix(mix(colour, '#808080', 0.4), '#000000', 0.34) : mix(colour, '#ffffff', 0.07);
  const text = mix(colour, dark ? '#ffffff' : '#000000', dark ? 0.08 : 0.16);
  const best = dark ? standOut(colour, shade, 3) : colour;
  return {
    sign: colour, 'sign-ink': inkOn(colour),
    paper, shade, text,
    quiet: standOut(mix(text, paper, 0.62), shade, 4.6),
    rule: mix(text, paper, dark ? 0.2 : 0.16),
    // The longest price is a tile in the service's colour. A pale colour on a white page gets a dark edge, so it still shows
    best, 'best-ink': inkOn(best),
    edge: contrast(best, shade) < 3 ? text : best,
    accent: dark ? standOut(colour, shade, 4.6) : contrast(colour, shade) < 4.6 ? text : colour,
  };
}

const css = ({ colour, theme }) => {
  const set = dark => Object.entries(palette(colour, dark)).map(([name, value]) => `--${name}:${value}`).join(';');
  const light = `:root{color-scheme:light;${set(false)}}`, dark = `:root{color-scheme:dark;${set(true)}}`;
  return (theme === 'light' ? light : theme === 'dark' ? dark : `${light}@media(prefers-color-scheme:dark){${dark}}`) + STYLE;
};

// ---- the parts of a page --------------------------------------------------------------------------------------------

// html`...` escapes everything put into it, so a name from outside can never become part of the page's code. Only text
// that html`...` made itself, or that is wrapped in new Safe(), goes in as it is
class Safe {
  constructor(text) {
    this.text = text;
  }
}
const escape = value => {
  if (value instanceof Safe) return value.text;
  if (Array.isArray(value)) return value.map(escape).join('');
  return value === undefined || value === null || value === false ? '' : String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
};
const html = (parts, ...values) => new Safe(parts.map((part, i) => part + escape(values[i])).join(''));

const and = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

const NEXT = 6; // how many events the front page shows in full

// A match has a name of its own. A race is known by its course, which is also what it is listed under
const named = event => !event.group.startsWith(event.name);

// The events a screen shows in full: one, one course or league, or the next few
export const picked = (board, { event, group }) => board.events.filter(e => (event ? e.id === event : !group || e.group === group))
  .slice(0, event || group ? undefined : NEXT);

// Everything a link has to carry, so that following one keeps the sport, the odds and the recording's time
const address = (query, changes) => `/?${new URLSearchParams(Object.entries({ sport: query.sport, odds: query.odds, at: query.at, ...changes }).filter(([, value]) => value))}`;

function grid(event, board, query) {
  const keys = Object.keys(board.bookmakers), crowd = keys.length > 12;
  const price = ({ prices, best }, key) => {
    if (!prices[key]) return html`<td role="cell" class="none"><span class="aside">no price</span></td>`;
    const text = show(prices[key], query.odds);
    return best.includes(key) && best.length < Object.keys(prices).length ? html`<td role="cell" class="best">${text}<span class="aside">, the longest</span></td>` : html`<td role="cell">${text}</td>`;
  };
  const terms = ({ places, fraction, extra } = {}) => (places
    ? html`<td role="cell"${extra && html` class="extra"`}>1/${Math.round(1 / fraction)} <small>${places} places${extra && ', extra'}</small></td>`
    : html`<td role="cell" class="none"><span class="aside">none given</span></td>`);
  // Eight bookmakers fit across a phone. More than that go in two rows or more, under names set out the same way. A wide
  // screen has room for twelve, and slides sideways for the rest. The best price can be out of sight there, so it is named.
  // A small tablet can have to slide for nine
  const many = keys.length > 8 && html` class="many across-${Math.min(8, Math.ceil(keys.length / 2))}${crowd && ' crowd'}" role="region" tabindex="0" aria-label="${event.name} prices"`;
  const at = best => crowd && html` <small>${best.length > 1 ? `${best.length} bookmakers` : board.bookmakers[best[0]]}</small>`;
  return html`
  ${many && html`<p class="note slide of-${keys.length}">Slide the table sideways to see all ${keys.length} bookmakers.</p>`}
  <div${many}><table role="table">
    <thead role="rowgroup"><tr role="row">
      <th role="columnheader" class="who"><span class="aside">Name</span></th><th role="columnheader" class="top">Best</th>
      ${keys.map(key => heading(board.bookmakers[key]))}
    </tr></thead>
    ${event.markets.filter(m => m.selections.length).map(market => html`<tbody role="rowgroup">
      ${event.markets.length > 1 && html`<tr role="row" class="market"><th role="rowheader" class="who" colspan="${keys.length + 2}">${market.name}</th></tr>`}
      ${market.selections.map(s => html`<tr role="row">
        <th role="rowheader" class="who">${s.name}</th>
        <td role="cell" class="top">${s.best[0] && html`${show(s.prices[s.best[0]], query.odds)}${at(s.best)}`}</td>
        ${keys.map(key => price(s, key))}
      </tr>`)}
      ${Object.keys(market.eachWay).length > 0 && html`<tr role="row" class="terms">
        <th role="rowheader" class="who">Each-way terms</th><td role="cell" class="top"></td>
        ${keys.map(key => terms(market.eachWay[key]))}
      </tr>`}
    </tbody>`)}
  </table></div>`;
}

// A bookmaker over its column. "BoyleSports" and "Sportingbet" may break in two where the second word starts. A word that is
// still long, such as "Ladbrokes", is written smaller, so that it stays in one piece
const heading = name => {
  const parts = name.split(/(?<=[a-z])(?=[A-Z]|bets?\b|book)/);
  return html`<th role="columnheader"${parts.some(part => /\S{8}/.test(part)) && html` class="long"`}>${parts.map((part, i) => html`${i > 0 && html`<wbr>`}${part}`)}</th>`;
};

function card(event, board, query, says) {
  const out = event.markets.flatMap(m => m.out);
  const priced = event.markets.some(m => m.selections.some(s => s.best.length)), when = html`<small>${says.when(event.startsAt)}</small>`;
  const winOnly = event.markets.flatMap(m => Object.keys(m.eachWay).length ? Object.keys(board.bookmakers)
    .filter(key => !m.eachWay[key] && m.selections.some(s => s.prices[key])).map(key => board.bookmakers[key]) : []);
  return html`
  <section class="event" id="${event.id}">
    <p class="here" aria-hidden="true">${says.clock(event.startsAt)} ${event.name}</p>
    <h2><a href="${address(query, { event: event.id, group: event.group })}"><time datetime="${event.startsAt}">${says.clock(event.startsAt)}</time> <span>${event.name}</span></a>${!named(event) && when}</h2>
    ${named(event) && html`<p class="group"><a href="${address(query, { group: event.group })}">${event.group}</a>${when}</p>`}
    ${priced ? grid(event, board, query) : html`<p class="note">None of these bookmakers has a price here yet.</p>`}
    ${out.length > 0 && html`<p class="note">${board.notice ? 'Non-runners' : 'Probable non-runners, priced by half of these bookmakers or fewer'}: ${and(out)}.</p>`}
    ${priced && event.without.length > 0 && html`<p class="note">No price here from ${and(event.without)}.</p>`}
    ${winOnly.length > 0 && html`<p class="note">No each-way terms to show for ${and(winOnly)}.</p>`}
    ${event.leftOut.length > 0 && html`<p class="note">Left out, as the prices were far out of line with the others: ${and(event.leftOut)}.</p>`}
  </section>`;
}

// Every event still to come, by day and by course or league
function index(board, query, detail, says) {
  const days = new Map();
  for (const event of board.events) {
    const day = says.day(event.startsAt);
    if (!days.has(day)) days.set(day, new Map());
    days.get(day).set(event.group, [...(days.get(day).get(event.group) ?? []), event]);
  }
  return html`
  <nav class="index" id="all" aria-labelledby="all-title">
    <h2 id="all-title">All ${detail.events}</h2>
    ${[...days].map(([day, groups]) => html`
    <h3${board.notice && html` class="aside"`}>${day}</h3>
    ${[...groups].map(([group, events]) => html`<div><h4><a href="${address(query, { group })}">${group}</a></h4>
      <ul${named(events[0]) && html` class="long"`}>${events.map(e => html`<li><a href="${address(query, { event: e.id, group })}"><time datetime="${e.startsAt}">${says.clock(e.startsAt)}</time>${named(e) && html` ${e.name}`}</a></li>`)}</ul></div>`)}`)}
    ${board.later > 0 && html`<p class="note">${board.later} more ${detail.events} start after these. They appear here as the earlier ones start.</p>`}
  </nav>`;
}

// What to say about how old the prices are, and why, when they have stopped
function age(board, detail, says) {
  const at = board.checkedAt && html`<time datetime="${board.checkedAt}">${says.clock(board.checkedAt)}</time>`;
  if (board.notice) return html`<p class="age">Prices as they stood at ${at} that day.</p>`;
  if (!at) {
    const why = {
      starting: 'Getting the first prices.',
      error: 'Prices are not coming through. This page will try again by itself.',
      limit: "No prices yet. The day's limit on updates has been reached, and they start again after midnight.",
    };
    return html`<p class="age">${why[board.trouble]}</p>`;
  }
  if (board.trouble === 'limit') return html`<p class="age stopped"><strong>These prices are from ${at} and are no longer being updated today.</strong> The day's limit on updates has been reached. They start again after midnight.</p>`;
  if (board.trouble) return html`<p class="age stopped"><strong>These prices are from ${at} and may have changed.</strong> New ones are not coming through. This page will try again by itself.</p>`;
  return html`<p class="age">Prices checked at ${at}<span class="ago"></span>.</p>`;
}

export function page({ settings, notice, board, query = { sport: settings.sports[0], odds: settings.odds }, message, left }) {
  const detail = settings.sportDetails[query.sport], { timeZone } = board ?? settings;
  const as = options => {
    const format = new Intl.DateTimeFormat('en-GB', { timeZone, ...options });
    return at => format.format(new Date(at));
  };
  const clock = as({ timeStyle: 'short' }), day = as({ weekday: 'long', day: 'numeric', month: 'long' }), soon = as({ weekday: 'short', day: 'numeric', month: 'short' });
  const when = at => {
    const now = Date.parse(board.now), minutes = Math.ceil((Date.parse(at) - now) / 60_000);
    // Noon or so on the next date. Now plus 24 hours can miss it, as a day has 23 or 25 of them when the clocks change
    if (day(at) !== day(now)) return day(at) === day(now + (36 - clock(now).slice(0, 2)) * 3_600_000) ? 'tomorrow' : soon(at);
    return minutes < 60 ? `in ${minutes} min` : `in ${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
  };
  const says = { clock, day, when };
  const events = board ? picked(board, query) : [];
  const title = message ? 'Nothing here' : query.event ? `${clock(events[0].startsAt)} ${events[0].name}` : query.group || `Next ${detail.events}`;
  const count = board && Object.keys(board.bookmakers).length;
  const lacks = board?.notRecorded?.map(key => key.replace(/_/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase())) ?? [];
  const stale = !notice && board?.trouble && board.checkedAt;
  const refresh = board && !notice && Math.max(15, Math.min(60, detail.lookEverySeconds / 2));
  return `<!doctype html>\n${html`<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${notice && `${notice}: `}${title}, ${detail.title} odds, ${settings.name}</title>
<meta name="theme-color" content="${settings.colour}">
${notice && html`<meta name="robots" content="noindex">`}
${refresh && html`<noscript><meta http-equiv="refresh" content="${refresh}"></noscript>`}
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="4" fill="${settings.colour}"/><path d="M7 10h18M7 16h18M7 22h11" stroke="${palette(settings.colour, false)['sign-ink']}" stroke-width="4"/></svg>`)}">
<style>${new Safe(css(settings))}</style>
</head>
<body class="${notice ? (board ? 'recorded' : 'bare') : stale && 'stale'}">
<div class="tape">${stale && html`<p><strong>Prices from ${clock(stale)}, not updating.</strong></p>`}${notice && html`
  <p><strong>${notice.split('. ')[0]}.</strong> ${notice.split('. ')[1]}</p>
  ${board && html`<form method="get">
    <input type="hidden" name="sport" value="${query.sport}"><input type="hidden" name="odds" value="${query.odds}">
    <button type="button" class="play" hidden>Play</button>
    <input type="range" name="at" min="0" max="${board.times.length - 1}" value="${board.times.indexOf(clock(board.now))}" aria-label="Time of day" data-times="${board.times.join(' ')}">
    <output>${clock(board.now)}</output>
    <noscript><button>Go</button></noscript>
  </form>`}`}</div>
<header>
  <a class="name" href="${address(query, { sport: null })}">${settings.name}</a>
  <nav aria-label="Sports">${settings.sports.map(sport => html`<a href="${address(query, { sport })}"${sport === query.sport && html` aria-current="page"`}>${settings.sportDetails[sport].title}</a>`)}</nav>
  <p><span>Odds as</span> ${['fractional', 'decimal'].map(odds => html`<a href="${address(query, { odds, event: query.event, group: query.group })}"${odds === query.odds && html` aria-current="true"`}>${odds === 'decimal' ? 'decimals' : 'fractions'}</a>`)}</p>
</header>
<main${board && html` data-now="${board.now}"`}${refresh && html` data-refresh="${refresh}"`}>
  <div class="intro">
    <h1${query.event && !message && html` class="aside"`}>${title}</h1>
    ${message ? html`<p>${message}</p>` : age(board, detail, says)}
    ${left && html`<p class="note">The one you were watching is no longer on the board. Each one leaves it at its start time.${events.length > 0 && ` These are the next ${detail.events}${query.group ? ' here' : ''}.`}</p>`}
    ${board && html`
    <p class="key">${events.length > 0 && count > 1 && html`<span class="sample">${show(3.5, query.odds)}</span> The longest price.`}${lacks.length > 0 && ` Not in the recording: ${and(lacks)}.`}
      ${(query.event || query.group) ? html`<a href="${address(query)}">Next ${detail.events}</a>` : board.events.length > 0 && html`<a href="#all">All ${detail.events}</a>`}</p>`}
  </div>
  ${board && html`<div class="events">${events.map(event => card(event, board, query, says))}
    ${!board.events.length && board.checkedAt && !board.trouble && html`<p class="note">${notice ? `No more ${detail.events} in the recording at the courses or in the leagues that settings.json names.` : `No ${detail.events} in the next ${detail.hoursAhead} hours. They appear here when these bookmakers price them.`}</p>`}</div>
  ${board.events.length > 0 && index(board, query, detail, says)}`}
</main>
<footer>
  ${settings.age && html`<p class="adults">${settings.age}</p>`}
  <p>Prices are the bookmakers' own and can change at any time. Check with the bookmaker.</p>
  ${notice && html`<p>Recording from <a href="https://oddsrelay.io">OddsRelay</a></p>`}
  <p>${settings.help && html`Worried about your gambling? <a href="${settings.help}">${new URL(settings.help).hostname.replace(/^www\./, '')}</a>`}</p>
  ${settings.terms && html`<p><a href="${settings.terms}">Terms</a></p>`}
</footer>
<script>${new Safe(SCRIPT)}</script>
</body>
</html>`.text}\n`;
}

// ---- what the browser gets besides the words ------------------------------------------------------------------------

const STYLE = `
*{box-sizing:border-box;margin:0}
html{-webkit-text-size-adjust:100%}
body{--tape:0px;--side:max(16px,calc(50vw - 604px));--condensed:"Avenir Next Condensed","Roboto Condensed",sans-serif-condensed,Bahnschrift,"Arial Narrow",system-ui,sans-serif;
  background:var(--paper);color:var(--text);font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.name,h1,h2,h3,h4,th,td,time,output,button,.sample,.group small,header nav{font-family:var(--condensed);font-stretch:condensed;font-variant-numeric:tabular-nums}
a{color:inherit;text-underline-offset:3px}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
small{font-size:inherit;font-weight:400}
.aside{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}

/* in sight all the way down the page: that this is a recording, or that the prices have stopped. A jump stops below it */
.recorded{--tape:92px}
.bare,.stale{--tape:42px}
html:has(.recorded){scroll-padding-top:104px}
html:has(.stale){scroll-padding-top:54px}
.stale main{--best:var(--shade);--best-ink:var(--text);--edge:var(--quiet);--accent:var(--text)}
.tape:empty{display:none}
.tape{position:sticky;top:0;z-index:3;height:var(--tape);padding:10px var(--side) 0;background:var(--text);color:var(--paper)}
.tape p{font-size:min(15px,3.9vw);line-height:22px;white-space:nowrap}
.tape form{display:flex;align-items:center;gap:14px;height:52px}
.tape :focus-visible{outline-color:var(--paper)}
.tape input{flex:1;min-width:0;height:44px;margin:0;accent-color:var(--paper)}
.tape output{font-size:24px;font-weight:700}
button{min-width:76px;min-height:40px;border:0;border-radius:3px;background:var(--paper);color:var(--text);font-size:19px;font-weight:700;cursor:pointer}

/* the sign: the service's name, over its board of prices */
header{display:flex;flex-wrap:wrap;align-items:flex-end;gap:0 16px;padding:20px var(--side) 0;background:var(--sign);color:var(--sign-ink)}
header :focus-visible{outline-color:var(--sign-ink)}
.name{flex:0 0 100%;padding-bottom:16px;font-size:clamp(32px,9vw,84px);font-weight:800;line-height:.92;letter-spacing:-.015em;text-decoration:none;overflow-wrap:anywhere}
header nav{display:flex;flex:1;font-size:21px;font-weight:700}
header nav a{padding:7px 14px 9px;text-decoration:none}
header nav a[aria-current]{background:var(--paper);color:var(--text)}
header p{padding-bottom:10px;font-size:15px}
header p a{display:inline-block;padding:4px 2px 4px 8px}
header p a[aria-current]{font-weight:700;text-decoration:none}

main,footer{padding:0 var(--side)}
.intro{padding-top:22px}
h1{font-size:34px;font-weight:800;line-height:1.1}
.age,.key{margin-top:6px;color:var(--quiet)}
.stopped{padding:10px 12px;border-left:6px solid var(--text);background:var(--shade);color:var(--text)}
.sample{display:inline-block;padding:0 9px;font-weight:700}
.best,.sample{background:linear-gradient(135deg,var(--edge) 7.4px,var(--best) 7.9px);box-shadow:inset 0 0 0 2px var(--edge);clip-path:polygon(8px 0,100% 0,100% 100%,0 100%,0 8px);color:var(--best-ink);font-weight:800}

.event{isolation:isolate;margin-top:30px;padding-top:12px;border-top:4px solid var(--text)}
/* the race again, small: behind its own heading until that has gone by, then above the bookmakers' names */
.here{position:sticky;top:var(--tape);z-index:2;height:26px;margin-bottom:-26px;overflow:hidden;background:var(--paper);font:700 17px/26px var(--condensed);font-stretch:condensed;text-overflow:ellipsis;white-space:nowrap}
.event h2{position:relative;z-index:3;background:var(--paper)}
h2{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 10px;font-size:min(27px,7vw);line-height:1.1}
h2 a{display:flex;align-items:baseline;gap:10px;text-decoration:none}
h2 a:hover span{text-decoration:underline}
.event time{font-size:min(44px,11.4vw);font-weight:800;line-height:1;letter-spacing:-.01em}
h2 small,.group small{margin-left:auto;font-size:17px;white-space:nowrap}
h2 small,.group{color:var(--quiet)}
.group{display:flex;align-items:baseline;gap:10px}
.note{margin-top:10px;color:var(--quiet);font-size:15px}

table{position:relative;width:100%;margin-top:8px;border-spacing:0}
th{font-weight:600;text-align:left}
td{position:relative;font-size:18px;font-weight:500;text-align:center}
thead th{background:var(--paper);color:var(--quiet);font-size:11px;font-weight:600;line-height:12px;letter-spacing:-.02em;text-align:center;vertical-align:bottom;overflow-wrap:anywhere}
.top{color:var(--accent);font-weight:800}
.top small,.slide{display:none}
.terms th,.terms td{color:var(--quiet);font-size:14px;font-weight:600;line-height:1.15}
.terms small{display:block;font-size:12px}
.extra{color:var(--text)!important;font-weight:800!important}
.moved{--mark:var(--accent);animation:moved 1.6s ease-out}
.best.moved{--mark:var(--best-ink)}
@keyframes moved{from,60%{box-shadow:inset 0 -4px 0 var(--mark)}}

thead{position:sticky;top:calc(var(--tape) + 25px)}
.across-5{--across:5}
.across-6{--across:6}
.across-7{--across:7}
.across-8{--across:8}

/* every event still to come: under the prices on a phone, beside them on a wide screen */
.index{margin-top:44px;padding-top:12px;border-top:4px solid var(--text)}
.index h3{margin-top:14px;font-size:19px}
.index h4{margin-top:12px;font-size:19px;font-weight:600}
.index ul{display:flex;flex-wrap:wrap;gap:2px 14px;padding:0;list-style:none}
.index .long{display:block}
.index li a{display:inline-block;padding:4px 0;color:var(--quiet);font-size:17px}

/* a phone: the name and its longest price, then a row of prices under it */
@media(max-width:759px){
  table,thead,tbody{display:block}
  thead{z-index:1;background:var(--paper);border-bottom:2px solid var(--text)}
  tr{position:relative;display:flex;flex-wrap:wrap}
  thead tr{align-items:flex-end;padding:6px 0 5px}
  thead .who,thead .top{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  thead th{padding:0 1px;font-size:min(11px,2.85vw)}
  thead .long{font-size:min(10.3px,2.67vw)}
  thead th,td{flex:1 1 0;min-width:0}
  tbody .who{flex:0 0 100%;padding:11px 64px 4px 0;font-size:19px;line-height:1.15}
  tbody .top{position:absolute;right:0;top:7px;font-size:23px;line-height:1.1}
  td:not(.top){height:34px;margin-right:1px;background-color:var(--shade);font-size:clamp(13px,3.85vw,16px);line-height:34px}
  td.best{background-color:transparent}
  .market .who{padding-top:18px;color:var(--quiet);font-size:16px}
  .terms{margin-top:14px;border-top:1px solid var(--rule)}
  .terms td:not(.top){height:auto;padding:4px 0;background:none;line-height:1.15}
  .terms .who{padding-bottom:0;font-size:16px}
  .terms small{font-size:11px}
  header p span{display:none}
  .many tr{display:grid;grid-template-columns:repeat(var(--across),1fr)}
  .many thead tr{gap:4px 0}
  .many tbody .who{grid-column:1/-1}
  .many td{margin-bottom:1px}
}
/* a narrow one: two sports and the odds still share a line, so the open tab meets the board */
@media(max-width:389px){
  header{gap:0 8px}
  header nav a{padding-inline:8px}
}

/* anything wider: a table */
@media(min-width:760px){
  thead{z-index:2}
  thead th{width:54px;padding:10px 3px 7px;border-bottom:2px solid var(--text);font-size:14px;line-height:15px;letter-spacing:0}
  table{table-layout:fixed}
  thead .who{width:200px}
  thead .top{width:84px;color:var(--quiet);font-weight:600}
  thead .long,.many thead th{padding-inline:2px;letter-spacing:-.02em}
  thead .long{font-size:min(14px,1.6vw)}
  .many thead .long{font-size:12px}
  tbody .who{padding:0 12px 0 0;font-size:19px;line-height:1.15}
  tbody .top{font-size:21px}
  tbody tr{background:var(--paper)}
  td,tbody th{height:38px;border-bottom:1px solid var(--rule)}
  tbody tr:hover{background:var(--shade)}
  .slide{display:block}
  .top small{display:block;color:var(--quiet);font-size:12px;font-weight:600;line-height:13px}
  .many{overflow-x:auto}
  .many thead{position:static}
  .many td{font-size:16px}
  .many .who{position:sticky;left:0;z-index:1;background:inherit}
  .many thead .who{background:var(--paper)}
  .market .who{padding-top:20px;color:var(--quiet);font-size:16px}
  .market:hover,.terms:hover{background:var(--paper)}
  .terms td,.terms th{padding-top:8px;vertical-align:top}
}
/* wide enough for all of them: 54 each, 284 for the name and the best price, and 16 at each side. From 1200 the list of
   races stands beside the table, and there is room for twelve */
${[9, 10, 11, 12, 13, 14, 15, 16].map(count => `@media(min-width:${316 + 54 * count}px)${count > 12 ? ' and (max-width:1199px)' : ''}{.of-${count}{display:none}}`).join('\n')}
@media(min-width:1200px){
  .many:not(.crowd){overflow:visible}
  .many:not(.crowd) thead{position:sticky}
  .many:not(.crowd) thead th:not(.who,.top){width:auto;font-size:13px}
  .many:not(.crowd) thead th.long{font-size:11px}
  main{display:grid;grid-template-columns:minmax(0,1fr) 250px;gap:0 44px}
  .intro{grid-column:1/-1}
  .index{position:sticky;top:calc(var(--tape) + 12px);align-self:start;max-height:calc(100vh - var(--tape) - 24px);margin-top:30px;overflow-y:auto}
}

footer{display:flex;flex-wrap:wrap;gap:8px 28px;align-items:center;margin-top:48px;padding-top:18px;padding-bottom:40px;border-top:1px solid var(--rule);font-size:15px}
.adults{flex:0 0 auto;padding:2px 8px;border:2px solid;border-radius:3px;font-weight:700}
@media(prefers-reduced-motion:reduce){.moved{animation:none}}
@media(forced-colors:active){.best,.sample{border:3px solid}}
`;

const SCRIPT = `
const tape = document.querySelector('.tape form');
let skew = 0, playing = false;

// Fetch this page again and swap in what changed, keeping the reader's place. Answers whether there was a board to show
async function load(address) {
  const reply = await fetch(address).catch(() => null);
  const next = reply && new DOMParser().parseFromString(await reply.text(), 'text/html');
  if (!next?.querySelector('main')) return lost(); // no answer, or a host's own error page, say while it restarts
  const cells = () => new Map([...document.querySelectorAll('.event td')].map(td => [[td.closest('section').id, td.parentNode.cells[0].textContent, td.closest('table').rows[0].cells[td.cellIndex].textContent].join(), td]));
  const before = cells(), here = document.activeElement?.getAttribute('href');
  const across = [...document.querySelectorAll('.many')].map(t => [t.closest('section').id, t.scrollLeft]);
  if (!tape) document.body.className = next.body.className;
  for (const part of tape ? ['header', 'main'] : ['.tape', 'header', 'main']) document.querySelector(part).replaceWith(next.querySelector(part));
  for (const [key, td] of cells()) if (before.has(key) && before.get(key).firstChild?.textContent !== td.firstChild?.textContent) td.classList.add('moved');
  for (const [id, left] of across) document.getElementById(id)?.querySelector('.many')?.scrollTo(left, 0);
  if (here) document.querySelector('a[href="' + CSS.escape(here) + '"]')?.focus({ preventScroll: true });
  settle();
  return reply.ok;
}

// The same bar as the server puts up when its prices stop. The next page that arrives takes it down
function lost() {
  const time = document.querySelector('.age time'), bar = document.querySelector('.tape');
  if (tape || !time || bar.firstChild) return;
  document.body.className = 'stale';
  bar.innerHTML = '<p><strong>Prices from ' + time.textContent + ', not updating.</strong></p>';
}

// The server's clock is the one that counts, whatever this device thinks the time is
function settle() {
  skew = Date.now() - Date.parse(document.querySelector('main').dataset.now);
  age();
}

function age() {
  const said = document.querySelector('.ago'), time = document.querySelector('.age time');
  if (!said || !time) return;
  const seconds = Math.max(0, Math.round((Date.now() - skew - Date.parse(time.dateTime)) / 1000));
  said.textContent = seconds < 90 ? ', ' + seconds + (seconds === 1 ? ' second ago' : ' seconds ago') : ', ' + Math.round(seconds / 60) + ' minutes ago';
}

if (tape) {
  const slider = tape.elements.at, button = tape.querySelector('.play'), times = slider.dataset.times.split(' ');
  const show = async () => {
    const at = times[slider.value], address = new URL(location);
    tape.querySelector('output').textContent = at;
    slider.setAttribute('aria-valuetext', at);
    address.searchParams.set('at', at);
    history.replaceState(null, '', address);
    return load(address);
  };
  let waiting;
  slider.addEventListener('input', () => {
    playing = false;
    button.textContent = 'Play';
    clearTimeout(waiting);
    waiting = setTimeout(show, 80);
  });
  button.hidden = false;
  button.addEventListener('click', async () => {
    playing = !playing;
    button.textContent = playing ? 'Pause' : 'Play';
    if (playing && slider.value === slider.max) slider.value = 0;
    while (playing && slider.value !== slider.max) {
      slider.stepUp();
      if (!await show()) break; // the last one on this screen has started
      await new Promise(done => setTimeout(done, 700));
    }
    playing = false;
    button.textContent = 'Play';
  });
} else if (document.querySelector('main').dataset.refresh) {
  settle();
  setInterval(age, 1000);
  setInterval(() => document.hidden || load(location), document.querySelector('main').dataset.refresh * 1000);
  document.addEventListener('visibilitychange', () => document.hidden || load(location));
}
`;

// Nothing may run or load on the page but the style and the script above
const hash = text => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
export const policy = settings => `default-src 'none'; style-src ${hash(css(settings))}; script-src ${hash(SCRIPT)}; connect-src 'self'; img-src data:; form-action 'self'; base-uri 'none'`;
