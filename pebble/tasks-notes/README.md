# Tasks & Notes for Pebble

Mailflare's Tasks & Notes on your wrist: the same reminders lists and notes as `notes.williamsfyi.com`, kept in
sync through Mailflare Drive, signed in with your Mailflare account.

![Tasks & Notes for Pebble](store/banner-720x320.png)

## What it does

| Screen | What you can do |
| --- | --- |
| Home | Scheduled, Completed, every list with its open count and a progress bar (family lists marked), Notes. Hold SELECT: sync now, new list, new note |
| A list | SELECT ticks a reminder off (a repeating one rolls on to its next date, as in the web app). Hold SELECT: details, delete. **+ Add reminder** by voice, **Clear completed** at the end |
| Scheduled | Every reminder with a due date, soonest first, with its list |
| Completed | Ticked-off reminders; SELECT puts one back |
| Notes | Newest first, with the time / Yesterday / weekday / date like the web app. SELECT reads a note; hold SELECT deletes it; **+ New note** by voice |
| Details | A reminder's due date, priority (! !! !!!), list, repeat and notes |
| Alerts | At a reminder's due time the watch buzzes and shows it: SELECT marks it done, DOWN snoozes 10 minutes |

- **Sync:** the phone reads and writes the same `Notes.json` and `Reminders.json` in the **Tasks & Notes** and
  **Tasks & Notes (Family)** Drive folders as the web app, with the same item-by-item merge (newest edit wins), so
  neither side overwrites the other. Changes on the watch reach Drive within seconds; the web app picks them up on
  its next check (every 30 seconds), and the watch picks up web changes every 30 seconds while it is open.
- **Offline:** the lists and notes stay on the watch. Ticks, deletes and snoozes made without the phone wait and are
  sent when it is back.
- **Voice:** adding reminders, lists and notes uses the watch's microphone (every Pebble except the original
  Pebble and Pebble Steel, which have none).
- **Icons:** every icon is drawn by the watch from the Tasks & Notes web app's own icon set (list, family, calendar,
  done, notes, note, plus); the launcher icon is the web app's green note icon.

## Signing in

Open the app's **Settings** in the Pebble phone app. It opens `mail.williamsfyi.com/pebble/tasks`, served by the
Mailflare Worker: sign in with your Mailflare email and password, then your 2-step code, exactly as on
mail.williamsfyi.com (it uses Mailflare's own `/api/auth/login` and `/api/auth/mfa/verify`). Mailflare's session
token goes back to the Pebble app only (`pebblejs://close`, or a Pebble emulator on the same computer), and the
phone uses it with Mailflare's API (`Authorization: Bearer …`), like Mailflare's own app. **Sign out on this watch**
ends that session. If the session expires, the watch says so and asks you to sign in again.

## Watches

Pebble and Pebble Steel (aplite), Pebble Time and Time Steel (basalt), Pebble Time Round (chalk), Pebble 2
(diorite), Pebble Time 2 (emery), Pebble 2 Duo (flint) and Pebble Round 2 (gabbro).

## Building

```sh
cd pebble/tasks-notes
pebble build                      # build/tasks-notes.pbw
pebble install --emulator basalt
TN_DEMO=1 pebble build            # sample lists and notes, touring the screens (for screenshots)
```

The **Pebble Tasks & Notes** GitHub Actions workflow builds every platform on each change under
`pebble/tasks-notes/` and puts the .pbw and screenshots from every emulator on the `pebble-tasks-notes-screens`
branch.

## Files

| Path | What it is |
| --- | --- |
| `src/c/main.c` | The watch app: screens, drawn icons, offline queue, alerts |
| `src/pkjs/index.js` | The phone side: Mailflare sign-in token, Drive sync (the web app's merge), messages to the watch |
| `store/` | Store banner and screenshots |
| `../../worker/WORKER.js` → `pebbleTasksPage` | The sign-in page at `mail.williamsfyi.com/pebble/tasks` |

## Screenshots

Pebble Time (colour):

![Tasks & Notes on the Pebble Time](store/screenshots/basalt.png)

Pebble Steel (black and white):

![Tasks & Notes on the Pebble Steel](store/screenshots/aplite.png)

Pebble Time Round:

![Tasks & Notes on the Pebble Time Round](store/screenshots/chalk.png)

Every watch's screens are in [`store/screenshots`](store/screenshots).
