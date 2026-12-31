# Phone alerts that reach you

Status: approved by the owner 2026-12-31 as part of step 1 ("I want an actual notification and
alert when it needs me, or when it completes ... or failed"). Built before message delivery
(`2026-12-31-phone-message-delivery-design.md`), which does not depend on it.

## What is wrong, and why

The owner's phone shows notifications, but it neither vibrates nor makes a sound, and the only
one that is always there says "You'll be notified when one needs you". Causes, from the code:

| # | Cause | Where | Certainty |
|---|---|---|---|
| 1 | No alert channel asks for vibration. Android's default for a channel is off (`NotificationChannel.mVibrationEnabled`), and a channel without it vibrates only when the phone is in vibrate mode. | `BgWatchService.ensureChannels` | Confirmed in Android's source |
| 2 | "A session finishes" is off by default, and the phone saves the whole settings object, so an existing phone has "off" stored. | `prefs.ts` | Confirmed |
| 3 | A finish is announced after 20 s of quiet, timed by the phone. A sleeping phone's clock for this stands still, and the backup alarm may be minutes late. | `BgWatchService.scheduleWake` | Confirmed by reading; the delay is not measured |
| 4 | "Done" means the turn ended. A command or helper agent still running in the background is not known to the phone, so "finished" can be early. | `bridge_view.rs` sends no such field | Confirmed |
| 5 | A question the app had already shown is never posted once the app is put away, answered or not. | `watch.ts` `silent` | Confirmed |
| 6 | In the app, a banner is silent and gone after 5 s. | `Banner.tsx` | Confirmed |
| 7 | The permanent notification says nothing about the agents. | `ongoingNotification` | Confirmed |
| 8 | Every alert is posted together with a silent group header. Android's "notification cooldown" (15 and later) counts both: the second of two alerts within 10 s was muted, and one within a minute plays at 30%. | `BgWatchService.render` | Measured on an Android 16 emulator: in 3 of 3 runs of the old code the alert 3.5 s after another did not sound |

**Sound is only partly explained by the code.** Cause 8 silences the second of two close alerts.
A single alert on the old code did sound on the emulator, so if the owner's phone is silent for
those too, the phone's own settings are doing it: a muted channel, silent mode or Do Not Disturb.
The app cannot override those; it can read them and say so.

## What it does after this

- **Three kinds of alert make a sound and vibrate:** an agent needs you, an agent failed, an
  agent finished. Each is its own channel, so each can be tuned in Android's settings, and
  each has its own vibration (two pulses, two long pulses, one pulse).
- **"Finished" means finished.** The computer decides: the turn ended, 20 s passed, nothing is
  held for an answer, and no command or helper agent is still running. If something is still
  running after 2 minutes the alert comes anyway and says so ("Finished its turn. Something it
  started is still running."), because a dev server left running must not hide it for ever.
- **The alert says what the agent last said**, not just "Finished". Private sessions keep their
  fixed wording, and the lock screen keeps its content-free version.
- **"A session finishes" is on by default**, and is switched on once for phones already set up.
  Switching it off afterwards is kept.
- **Two alerts close together both sound.** What makes no sound itself (the group header, the
  permanent notification) waits until 10 s after the last alert.
- **A question left unanswered when you put the phone away stays in the notification list**,
  posted without sound because you have seen it.
- **In the app, a banner also vibrates** (never when the phone is on silent, never for the chat
  you are looking at).
- **The permanent notification says what is going on:** "2 working · 1 needs you", "No agents
  working", or "Reconnecting to your computer". Android requires one while the app stays
  connected; it stays silent and at the bottom.
- **Settings gets "Send a test alert"**, and a line that names what is in the way when the
  phone would stay quiet: silent mode, Do Not Disturb, or a channel that is off or muted, with a
  button that opens the right Android page.

## Approaches

- **Chosen: the computer decides "finished", the phone only presents it.** The computer has the
  process list and is awake, and its message wakes the phone.
- The phone keeps timing it, with a wake lock or exact alarms: costs battery, needs a permission
  the user must grant, and still cannot see background work.
- Google push (FCM): wakes a phone reliably even with the app stopped, but sends every alert
  through Google and needs a server. Against how Conduit works (own network, no server).

## Limits

- Android itself plays alerts that come within a minute of each other at 30%, and mutes the third
  within 10 s. That is its "Notification cooldown" setting; an app cannot switch it off (it could
  only claim to be an alarm, which would also break through Do Not Disturb).

- If the phone's maker stops the app in the background, nothing arrives. The existing battery
  row in Settings covers this; it cannot be fixed from the app.
- Someone who had changed the old channels' sound in Android's settings starts fresh, because
  Android fixes a channel's sound and vibration when it is created.
- iPhone: in-app banners only, as before.
- An older computer sends no "finished" decision; the phone then times it as it does today.

## Left to the builder

Names, file layout, exact vibration timings.
