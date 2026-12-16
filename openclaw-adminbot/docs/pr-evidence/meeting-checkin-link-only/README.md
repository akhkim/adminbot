# Evidence: meeting check-in shows members nothing about being late

Rendered from `renderMeetingCheckin*` in `extensions/adminbot/src/api/meeting-checkin-page.ts`, on
`origin/main` (before) and on this branch (after), at a 390px phone width. Synthetic meeting and
member; no live service was called. The confirmation is captured with its Zoom redirect removed so
the page stays put for the screenshot.

| Page | Before | After |
| --- | --- | --- |
| Open, signed-in member, after the start | `mobile-before-open-member.png` ("Already started · you'll be marked late") | `mobile-after-open-member.png` |
| Checked in late | `mobile-before-checked-in.png` ("Checked in late at 09:52", "The meeting started at 09:30") | `mobile-after-checked-in.png` ("Checked in") |
| Before the window opens | `mobile-before-early.png` ("You're on time until 09:35") | `mobile-after-early.png` |
| Open, guest (types a name) | unchanged form | `mobile-after-open-guest.png` |

The on-time / late status is still computed and stored with every check-in and still shown in the
admin Meetings views; only the member-facing page stopped saying it.
