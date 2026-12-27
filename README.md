# odds-board

An odds board and price alerts for a betting service of your own, under your own name. The board shows each bookmaker's
price for every runner and marks the longest. The alerts say which prices moved, from what to what, in your own Discord
server or Telegram channel. It runs on your own computer or host, on [Node](https://nodejs.org) 18 or later, with nothing
else to install.

![The board on the recorded Saturday](board.png)

To see it before you install anything, [try it in your browser with your own name on it][try].

- The program is free to copy and change. The recording that comes with it is one past day, Saturday 12 December 2026, and
  is not live.
- Live prices need an [OddsRelay][home] key. It is free for 14 days, with enough to run this racing board all day, every
  day. After that, £49 a month covers it for personal use.
- Showing live prices to other people, in a group or on a website, needs [Enterprise][enterprise], from £750 a month.

## Play the recording

It needs no key and no sign-up. Clone this repository, or press Code and then Download ZIP. In a terminal, in its folder:

```sh
node server.js
```

Open http://localhost:3000 and press Play. The day runs from 07:00 to 18:00, and every screen and alert says "Recording,
not live". The terminal also shows the address for a phone on the same Wi-Fi. `node alerts.js --dry-run` prints the alerts
that day would have sent.

## Put your name on it

Edit `settings.json`, stop the program with Ctrl+C and start it again. If a setting is wrong, it says which, and what it
should be.

| Setting | What it is |
|---|---|
| `name`, `colour` | Your service's name, and the one colour every other shade on the page is made from |
| `theme`, `odds` | `"light"`, `"dark"`, or `"auto"` to follow the reader's device. `"fractional"` or `"decimal"` |
| `sports` | `["racing"]`, `["football"]` or both |
| `bookmakers` | Up to 40, in the order they show: `"sky_bet"`, or `"Sky Bet"`. A name it doesn't know makes the terminal list all there are. Eight fit across a phone and more go in extra rows, so 16 is about the most that reads well there |
| `maxTokensADay` | The most to spend in a day. When a whole day would cost more, it looks less often |
| `alerts` | Where they go, how far a price must move, at how many bookmakers, how near the start, and the time between messages |
| `age`, `terms`, `help` | The foot of the page: 18+, the address of your own terms, and where to get help with gambling |
| `sportDetails` | For each sport: its markets, how often to look, how far ahead, and which courses or leagues. The recording keeps to the same courses and leagues |

Football can also show `"over_under": "Goals"` (2.5 goals only) and `"btts": "Both teams to score"`, beside `"h2h"`. To
add a league, put its key and the name to show under `competitions`, such as
`"soccer_england_championship": "Championship"`. [This guide][leagues] lists the keys.

## Use your own key

1. [Sign up][signup] and copy your key. Free gives you 50,000 tokens for 14 days, with no card, then no tokens until you
   choose a plan or, for a service, agree Enterprise. The key stays the same.
2. Copy the file `.env.example` to one called `.env`, and open it. On a Mac:

   ```sh
   cp .env.example .env
   open -e .env
   ```

   On Windows:

   ```sh
   copy .env.example .env
   notepad .env
   ```

3. Put your key after `ODDSRELAY_KEY=`, save the file and run `node server.js` again. The key never reaches a browser or
   the log. Git leaves `.env` out. If you upload files by hand, leave it out yourself.

While it runs, anybody on your network can open the page. To keep it to this computer, put `HOST=127.0.0.1` in `.env`.

## Send the alerts

Sending live alerts to other people needs Enterprise.

1. Put your webhook, or your bot and channel, in `.env`. The file says where to find them.
2. In `settings.json`, set `sendTo` to `"discord"` or `"telegram"`.
3. `node alerts.js --test` sends one message, to show that it arrives. It is an alert from the recording or, when the
   recording has none for your sports, a line that says it is a test. `node server.js --dry-run` prints live alerts
   instead of sending them.

People see the webhook's name on each message, so give it your service's name. Put 18+ in the channel's description, or
mark a Discord channel as age-restricted.

As it ships, an alert needs a move of 25% or more, the same way at two or more of your bookmakers, in the two hours before
the start. Moves among prices longer than 12/1 are left out, and so are the cuts that follow when a runner comes out.

Messages about one sport are at least half an hour apart, or a third of that, ten minutes, when a race with a move in it
starts before the half hour is up. A move that comes too late even for that is never sent: lower `everyMinutes` to hear
of more. On the recorded Saturday, with racing at five meetings, that makes 21 messages. Live, with a look every minute,
the same day would have made about 35. When no new prices have come for twenty minutes, and a start is near, a message
says so. Another says when they are back.

## Put it online

The page has no password. On the open internet anybody can read it, and with a live key that needs Enterprise (below).

**A host that runs it from a repository, such as Render.** Copy this folder into a private repository of your own and make
a web service from it. The build command is `node --test`, so a change that fails the tests doesn't go online. The start
command is `node server.js`. Add the lines of your `.env` as environment variables. Choose an instance that stays on:
Render's free one sleeps after 15 minutes without a visitor, and nobody gets an alert while it sleeps. A host like this
clears its disk at each restart, so the count towards `maxTokensADay` starts again too.

**Your own Linux server, with Node and [Caddy](https://caddyserver.com).** Put this folder and its `.env` in
`/opt/odds-board`, and give it a user of its own:

```sh
sudo useradd --system odds-board
sudo chown -R odds-board /opt/odds-board
sudo chmod 600 /opt/odds-board/.env
```

Save this as `/etc/systemd/system/odds-board.service`. If `which node` says something else, change `/usr/bin/node`:

```ini
[Service]
User=odds-board
WorkingDirectory=/opt/odds-board
Environment=HOST=127.0.0.1
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

Point your domain at the server and add it to `/etc/caddy/Caddyfile`. Caddy gets the certificate by itself, and its
[`basic_auth`](https://caddyserver.com/docs/caddyfile/directives/basic_auth) puts a password on the page:

```
odds.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

Then `sudo systemctl enable --now odds-board` and `sudo systemctl reload caddy`. `sudo journalctl -u odds-board -f` shows
each look at the prices and what it cost.

## What it costs

As it ships, a look at the prices costs 1 token when something has changed, and nothing when nothing has. It looks once a
minute, so a day can't cost more than 1,440 tokens. Plan for all of them on a busy Saturday. The free trial covers that,
with 50,000 tokens over 14 days. So does Starter, at £49 a month, with 50,000 tokens each month.

Football costs more, and so do Ladbrokes, Coral, Tote and Fitzdares. These were the tokens for one look on 25 December
2026, and what a day of looks at that price comes to. Both prices move a little through the day, and racing
costs most before a big day such as Boxing Day:

| Bookmakers | Racing, every minute | Ten Premier League matches, every 15 minutes |
|---|---|---|
| The eight it ships with | 1 a look, 1,440 a day | 12 a look, 1,152 a day |
| With Fitzdares | 1 or 2 a look, up to 2,880 a day | 21 a look, 2,016 a day |
| With Ladbrokes, Coral or Tote | 2 a look, 2,880 a day | 29 a look, 2,784 a day |
| With two of those three | 2 or 3 a look, up to 4,320 a day | 46 a look, 4,416 a day |
| With all three | 3 or 4 a look, up to 5,760 a day | 63 a look, 6,048 a day |

That is the match result alone. Goals make football cost about two and a half times as much, both teams to score about a
quarter more, and a second league about twice as much.

`maxTokensADay` is the most it will spend, and it ships at 1500. When a whole day would cost more, it looks at every sport
less often, racing too, so that the tokens last until midnight. The terminal says so when it starts, and what a whole day
would cost. For racing and football together with the eight it ships with, set it to 3000: that is 42,000 tokens over the
14 days of the trial. On Starter, set it to 1600 to make the tokens last the month. With Enterprise, raise it to suit the
tokens you agree with us.

## Open it to other people

With live prices, that needs Enterprise, from £750 a month: [talk to us][enterprise]. Starter and Pro are for one person
using the prices for themselves. Showing live prices or alerts to members, customers or the public needs Enterprise,
whether they pay or not. You can build and try all of it on the free trial first.

The recording is free to show to anybody, as long as OddsRelay is named with a link. The foot of its pages does that.

## What it doesn't do

- It takes no bets, links to no bookmaker, gives no tips, and has no accounts or payments.
- It shows bookmakers' prices only. An exchange takes a commission, so its prices can't stand beside them as they are.
- Racing is the win market, with each-way terms. There are no results, jockeys, silks or form.
- An event leaves the board at its advertised start time. A race that is put back returns with its new one. The next 50
  are listed, and later ones appear as those start.
- It isn't told about non-runners. It names a horse as a probable one when half of the bookmakers on that race, or fewer,
  still price it. With fewer than four bookmakers on a race it names none, and a withdrawn horse stays on the board for as
  long as one of them prices it. After a restart it can't name one that they had all taken down already.
- It isn't told when a meeting is abandoned. The prices go as bookmakers take them down, and one that is left up keeps its
  race on the board until the start time.
- The time on the page is when your board last asked for prices.
- The recording has a board every ten minutes. It leaves out every exchange, everything named Betfair, lay prices,
  amounts, bookmakers' links and our own update times. It also leaves out some prices we hold: any bookmaker that has
  closed or that we don't have all day, one that we have for less than half of the day on a race or match, prices far
  out of line with everybody else's, prices left up on a withdrawn horse, and what was called off, the racing at
  Doncaster and one match. In football it has no goals or both-teams-to-score prices from Unibet, and few from
  BoyleSports. So a gap doesn't mean the bookmaker had no price.

In Python, [arbitrage-betting-finder](https://github.com/oddsrelay/arbitrage-betting-finder) works out arbitrage, price drops and
extra places on the same day. [uk-horse-racing-odds](https://github.com/oddsrelay/uk-horse-racing-odds) has that day's racing as
CSV files, to open in Excel or pandas.
[odds-price-alerts](https://github.com/oddsrelay/odds-price-alerts) is for one person: it tells you when a horse you name
reaches your price.

## Change it

`server.js` reads the prices, `page.js` draws the page and `alerts.js` finds the moves. The note at the top of `server.js`
says what a board holds: start there, or tell your AI assistant to. Run `node --test` after each change. It needs no key
and spends nothing. `/board.json` gives a recorded board as data. A live board has no such address, because our terms don't
let you supply live prices to other businesses as data unless your order allows it.

## Licence

The recording (`recording/`) is licensed under [CC BY 4.0](recording/LICENSE). Anybody may use, change and share that
day's prices, as long as they name OddsRelay with a link. Attribution: OddsRelay (https://oddsrelay.io). The code (every
other file) is under the [MIT License](LICENSE). The prices you read with your own key come under your OddsRelay plan.

[try]: https://oddsrelay.io/odds-board?utm_source=github&utm_medium=readme&utm_campaign=odds-board
[home]: https://oddsrelay.io/?utm_source=github&utm_medium=readme&utm_campaign=odds-board
[enterprise]: https://oddsrelay.io/enterprise?utm_source=github&utm_medium=readme&utm_campaign=odds-board
[signup]: https://app.oddsrelay.io/signup?utm_source=github&utm_medium=readme&utm_campaign=odds-board
[leagues]: https://oddsrelay.io/docs/guides/matched-board-filters?utm_source=github&utm_medium=readme&utm_campaign=odds-board#football-in-the-uk-and-ireland
