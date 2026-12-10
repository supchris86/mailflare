# Clock for Pebble

Mailflare's Clock on your wrist: the same alarms, timer, stopwatch, Bedtime and world clocks as
`clock.williamsfyi.com`, kept in sync with your Clock on the Mailflare Worker, signed in with your Mailflare account.
The screens follow Alarmist's lead (a big next-alarm card, big time pickers, a bold ringing screen), with every
picture drawn by hand in Clock's and Mailflare's colours.

![Clock for Pebble](store/banner-720x320.png)

## What it does

| Screen | What you can do |
| --- | --- |
| Home | The next alarm, big, with its name and how long until it rings; then Alarms, Timer, Stopwatch, Bedtime and World Clock with what each is doing now |
| Alarms | Every alarm with its time, name, days and an on/off switch. Hold SELECT to switch one on or off. SELECT: turn on/off, change the time, repeat days, snooze on/off, name (by voice), delete. **New alarm**: time, then days |
| Timer | A ring that empties as the time runs out, with when it ends. Idle: UP/DOWN pick 1 min to 1 hour, SELECT starts, hold SELECT for any length. Running: SELECT pauses and resumes, UP adds a minute, DOWN cancels |
| Stopwatch | Big minutes, seconds and hundredths. SELECT starts and stops, DOWN takes a lap (or resets when stopped); laps listed newest first, fastest in green and slowest in red, like the Clock page |
| Bedtime | A 24-hour dial with the night drawn from the moon (bedtime) to the bell (wake up) and the hours of sleep. SELECT: on/off, bedtime, wake-up time, days, last night's and the average sleep. First-time setup asks for both times |
| World Clock | Each city with a little face (white by day, dark at night), its time, and its day and hours from home. **Add city** picks from 29 cities; SELECT on a city removes it |
| Ringing | Alarms, the timer and Bedtime's wake-up: a red screen with the bell, the time and the alarm's name; UP snoozes (9 minutes, like Clock), SELECT or DOWN stops. It keeps buzzing until you answer, and goes quiet after 10 minutes |

- **Sync:** the phone reads and changes your Clock through the Worker (`mail.williamsfyi.com/pebble/clock/api/…`),
  saving only the part that changed, with the revision it started from, exactly like the Clock page. If another
  device saved first, the watch takes that copy and applies its change again, so nothing is lost. The watch checks
  every 15 seconds while it is open, and the Clock page sees watch changes on its next check.
- **Snooze and Stop everywhere:** stopping or snoozing on the watch stops it on the phone, the computer and in Chrome
  notifications too, and the other way round.
- **Rings without the phone:** the watch wakes itself for what Clock will ring next (alarms, the timer and Bedtime's
  wake-up), so it rings even with the phone out of reach. Snooze and Stop then reach Clock once the phone is back.
- **Offline:** the last clock the phone sent stays on the watch.
- **Voice:** naming an alarm uses the microphone (every Pebble except the original Pebble and Pebble Steel).

### On the original Pebble and Pebble Steel

These have a quarter of the memory of later Pebbles, so the app draws them simply: clear text screens with the same
buttons in place of the dial, the timer ring and the pictures. Adding or removing world-clock cities and setting up
Bedtime for the first time are done on the Clock page; everything else works the same.

## Signing in

Open the app's **Settings** in the Pebble phone app. It opens `mail.williamsfyi.com/pebble/clock`, served by the
Mailflare Worker: sign in with your Mailflare email and password, then your 2-step code, exactly as on
mail.williamsfyi.com (the same page as Tasks & Notes for Pebble, using Mailflare's own `/api/auth/login` and
`/api/auth/mfa/verify`). Mailflare's session token goes back to the Pebble app only (`pebblejs://close`, or a Pebble
emulator on the same computer). The phone sends it in the `Authorization` header (never a cookie), and the Worker
checks it with Mailflare's own `/api/auth/me` before reading or changing your Clock. **Sign out on this watch** ends
that session and clears the clock from the watch.

## Watches

Pebble and Pebble Steel (aplite), Pebble Time and Time Steel (basalt), Pebble Time Round (chalk), Pebble 2
(diorite), Pebble Time 2 (emery), Pebble 2 Duo (flint) and Pebble Round 2 (gabbro).

## Building

```sh
cd pebble/clock
pebble build                      # build/clock.pbw
pebble install --emulator basalt
CK_DEMO=1 pebble build            # a made-up clock, touring the screens (for screenshots)
```

The **Pebble Clock** GitHub Actions workflow builds every platform on each change under `pebble/clock/` and puts the
.pbw, the screenshots from every emulator and each emulator's log (with the free memory on every screen) on the
`pebble-clock-screens` branch.

## Files

| Path | What it is |
| --- | --- |
| `src/c/main.c` | The watch app: screens, hand-drawn pictures, wake-ups, ringing, offline queue |
| `src/pkjs/index.js` | The phone side: Mailflare sign-in token, Clock sync (the Clock page's save and merge), messages to the watch |
| `store/` | Store banner and screenshots |
| `../../worker/WORKER.js` → `handleClockWatchApi`, `verifyMailflareBearer` | The watch's Clock API and its sign-in check |
| `../../worker/WORKER.js` → `pebbleTasksPage` (`/pebble/clock`) | The sign-in page |
| `../../worker/WORKER.js` → `ClockStore` (`watch`) | The clock as the watch sees it: everything, plus what rings next and each city's offset |

## Screenshots

Pebble Time (colour):

![Clock on the Pebble Time](store/screenshots/basalt.png)

Pebble Steel (black and white):

![Clock on the Pebble Steel](store/screenshots/aplite.png)

Pebble Time Round:

![Clock on the Pebble Time Round](store/screenshots/chalk.png)

Pebble 2:

![Clock on the Pebble 2](store/screenshots/diorite.png)

Pebble Time 2:

![Clock on the Pebble Time 2](store/screenshots/emery.png)

Pebble 2 Duo:

![Clock on the Pebble 2 Duo](store/screenshots/flint.png)

Pebble Round 2:

![Clock on the Pebble Round 2](store/screenshots/gabbro.png)
