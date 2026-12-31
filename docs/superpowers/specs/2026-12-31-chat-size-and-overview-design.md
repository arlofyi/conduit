# Resizing the phone chat, and an overview to move through it

Status: DRAFT 1, 2026-12-31. Waiting for the owner to try the test page on his phone. Nothing
here is built. Items marked **(call)** were decided by the author.

## Intent

The owner's words: pinch to zoom in and out of chats, "so that if I have a lot of chat and
bubbles, I can adjust for my screen and make it easier to fly up or down", and "not just text
size, I'm hoping to adjust the UI in chat area (not top and bottom menu ribbons), so that it
opens up".

## How it was tested

Two throwaway web prototypes with the app's real sizes and colours, measured and tested with
simulated touches, and three reviews by sub-agents: interaction, visual design and
accessibility, and React Native engineering. No test has run on a phone yet.

| Same 48-message chat | At 100% | At its smallest |
|---|---|---|
| A. Only text shrinks | 13.6 screens | 7.5, text 8 dp |
| B. Whole chat shrinks | 13.6 | 5.4, text 8 dp |
| C. Whole chat shrinks, then an overview | 13.6 | 4.0, text 13 to 14 dp |

## Approaches

- **A. Text only.** Rejected: not what he asked for, and the gaps and tool rows stay large.
- **B. Whole chat, down to half size.** Rejected on its own: at 50 to 60% letters can be
  recognised but not read, and a 2,000-row chat is still about 135 screens.
- **C. Whole chat, with a readable minimum, plus an overview. CHOSEN by all three reviewers**,
  with the changes below.

Size alone does not let him fly. The overview and its drag handle do.

## Resizing

- **Sizes:** 75, 85, 100, 115, 130 and 150%, on top of the phone's own text size. One size
  for all chats, remembered.
- **What scales:** text, bubble padding, corners, gaps, tool rows, code and tables. The header
  and message box never change.
- **Minimums (dp):** body 12, times and tool rows and code 11, tables 12, bubble padding 8 by 5.
  They rise with the phone's text size when that is above normal.
- **Never smaller:** approval, question and sudo cards and their buttons; pictures; the 44 dp
  touch area of a tool row.
- **Who spoke stays clear:** his bubbles keep their 82% width; replies widen to 96% below
  100%. A fixed 16 dp gap marks each new request at every size.
- **The pinch:** starts after the fingers move 8% or 16 dp. The chat stretches slightly and a
  label shows the size; the new layout is applied once, on lifting. The message between the
  fingers stays there. At the newest message, it stays at the newest message.
- **Undo:** "85% · Undo" for 3 seconds after lifting.
- **Without pinching:** "Chat size − 100% +" in the sheet behind the chat's title.
- **No accidents:** a second finger cancels the long press.

## Overview

- **One entry per request of his**, all the same height: the request (two lines, bold), the
  time, and one line of outcome. A failure, a question to him, a denial or an unsent message
  comes first, with a word and an icon; otherwise the start of the last reply. Successful tool
  runs and replies in between are left out.
- **Opening it:** a button above "Jump to latest", shown when scrolled up; "Overview" in the
  title's sheet; or a NEW pinch in at 75%. The pinch that reached 75% never opens it. It is
  never remembered as the size.
- **The drag handle** on the right edge moves through the whole chat, with a day-and-time
  bubble. The day stays at the top while scrolling.
- **Tapping an entry** opens the chat at that request, at the size he had before.
- **Live approvals** show in the bar above the message box, as in the chat.
- **The top** says where the phone's copy of the chat starts: the phone holds the newest 2,000
  items, and older ones are on the computer.
- **Screen readers:** each entry is one button (request, outcome, time).

## Engineering decisions

- A stretched preview, then one new layout. Laying out at every step, as the test pages can,
  would rebuild 60 to 100 rows of formatted text each time.
- The overview is a second list laid over the chat, not the same list with other rows. Equal
  heights are what make its handle exact.
- **The hard part is the jump to an old message.** The chat's list cannot scroll past rows it
  has not measured. For a far target, load the chat from just below that message and add newer
  rows back as he scrolls down. "At the newest message" must then also mean the newest row is
  loaded.
- First, stop formatted text from being rebuilt from scratch when its style changes.
- Sessions and general chats share one list component.
- No new gesture or animation library.

## Order

Formatted-text fix, sizes, pinch and hold, overview with handle, far jump. Sizes and pinch can
ship before the overview.

## How it is checked

- **Automated:** step choice, hold arithmetic, the size table (100% equals today), minimums,
  the overview's words, the jump's choice of path.
- **On the owner's vivo X200 Pro, release build, 2,000 items:** under 5% slow frames in a
  pinch; settled within 250 ms of lifting; the held message within 8 dp, 20 of 20; no
  accidental copies; 20 of 20 overview taps land on the right message, including an old one.

## For the owner to settle on his phone

Whether 75% is comfortable to read, whether the overview shows the right things, and whether
the handle clashes with the phone's edge swipe.
