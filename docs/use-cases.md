# Use cases

What koke is for, who uses it, and what each of them does with it. This is the reference for scoping issues; anything not listed here is out of scope until it is added.

## Actors

- **Learner**: someone who studies and wants to watch their own patch of moss grow. Several learners can share one deployment; each one sees only their own records.
- **Admin**: whoever runs the server. Approves who may use koke and can read every record directly in the database. There is no admin screen in v1.

## Ground rules

- koke exists to motivate the learner, not to manage them. It never nags: no reminders to study, no prompts to fill in missing data.
- The learner's records are private to the learner within the app. The admin can read them as the operator of the database; the app makes no promise either way.
- Only people the admin has approved can use koke. Anyone can ask for access by signing in with Google; the admin decides. There is no self-signup.

## Learner use cases

### L1. Set up on the phone

The learner opens koke on their iPhone. Signed out, koke shows how to sign in and how to add it to the home screen (L11). The learner adds koke to the home screen, signs in with their Google account and allows notifications. Nothing else is required: no shortcuts, no NFC tags, no app install. On a new phone the learner does the same and the records carry on, without the admin. The learner can sign out of a device from koke itself, for example before handing an old phone on; the records stay.

### L2. Start studying

The learner opens koke. Because no session is running, the screen shows one large "start" button, with the subject buttons below it. "Start" begins an uncategorized session. Tapping a subject only selects it, and "start" then begins a session for that subject; tapping the selected subject again clears the choice. Every session begins from the "start" button. The subject buttons follow the learner's own order, as set in the subjects tab. Starting never requires choosing a subject.

### L3. Pick or switch subject mid-session

While an uncategorized session is running, the learner can pick a subject for it. The subject applies to the whole session from its start; nothing is split. koke never asks the learner to pick one.

While a session is running, the learner taps "switch subject" and picks another subject. The current session ends at that moment and a new one starts for the new subject. No time is split retroactively.

### L4. End studying

While a session is running, the learner taps "stop". The session ends at that moment.

### L5. Come back after the phone was away

Locking the phone or switching to another app does not end a session. Studying on paper with the phone locked on the desk is the normal case, and the session simply keeps running.

What koke does is notice when the phone comes back. When the learner reopens koke after it was away for at least a fixed threshold, it asks "You were away for N minutes. Were you still studying?" The default is yes: answering "yes" (or dismissing the question) keeps the session running as if nothing happened. Only answering "no" ends the session, and then the end time is the moment the phone went away, so time spent elsewhere is not counted. Shorter absences are never asked about.

### L6. Forget to stop

The learner leaves a session running and never comes back. After a fixed interval, the server sends a push notification asking "still studying?". Tapping it opens koke and extends the session. If the learner does not respond, the session is ended at the time the notification was sent.

### L7. Look at the moss

The learner opens koke on the iPhone or in a browser on a PC (the first time on a PC, they sign in with Google, or type a short pairing code that koke shows on the iPhone) and sees:

- one view at a time, switched between three periods: **year** (a GitHub-style heatmap of 53 weeks, one cell per day; tapping it opens that month), **month** (the month as a calendar heatmap whose days can be tapped to show their minutes) and **week** (the seven days as bars with their minutes). Shades use the same fixed steps in every period.
- a subject filter (all subjects, a subject group, or a single subject) that changes what the view counts; choosing a group counts its sub-subjects too
- weekly and monthly totals, and the current run of consecutive study days, for the same filter

Uncategorized sessions count toward the "all subjects" view and the totals, but do not appear under any subject or group.

A session belongs to the day it started, even if it ran past midnight.

Only records count: sessions that have ended and lasted at least the fixed minimum length (see Fixed in v1). A running session is not a record yet and joins the view and the totals when it ends. A session that ended sooner, such as a start tapped by mistake, never becomes a record and counts nowhere; it stays in the database as an event.

### L8. Fix a record

The learner opens a record (L7: an ended session of at least the minimum length) and changes its start time, end time or subject, or deletes it. A running session is not listed and cannot be fixed here until it ends. This is done on the iPhone. Corrections are self-reported and accepted as given; koke never asks the learner to justify or revisit them. A session's start time can be moved at most 7 days from when the session was recorded. Fixing a record so it lasts less than the minimum takes it out of the list and the moss, and nothing else is needed to undo a mistaken start.

### L9. Manage subjects

The learner adds subjects, renames them, reorders them and hides the ones they no longer use. Hidden subjects keep their past records. A subject that no current record uses, such as one made by mistake, can be deleted; a used one can only be hidden. Names are unique among siblings. Each learner has their own subject list.

Subjects can be grouped one level deep: a subject may sit under a parent subject (for example Math > Math I). A session has at most one subject, either a parent or a child; it may have none.

### L10. Ask for access

Someone without an account signs in with Google. koke says the account is not registered and offers to send a request. Sending it records the request with the Google account's address and emails the admin. Until the admin decides, koke says the request is waiting and shows nothing else. A declined Google account cannot send another request.

### L11. Read the guide

Signed out, koke's first screen explains how to ask for access, sign in and add koke to the home screen. Signed in, the same guide is a help link away. koke shows it only when the learner opens it; it never pops up on its own.

## Admin use cases

### A1. Approve a learner

The admin gets an email about a new request (L10) and approves it by creating an account linked to that Google account, or declines it. The admin may also register a Google address before any request. When creating the account, the admin may give a starting list of subjects; otherwise the list starts empty. Either way it is the learner's own list from then on (L9). Replacing a phone needs nothing from the admin (L1).

### A2. Read the records

The admin reads sessions and their revision history directly in the database. There is no admin screen in v1.

## Fixed in v1

These are constants in the code, not settings. Changing them means a deploy.

- The absence threshold before koke asks "were you still studying?" (L5)
- The interval before the "still studying?" notification (L6), and how long to wait for a response
- The fewest minutes an ended session needs to become a record (L7, L8); a start tapped by mistake stays below it

## Out of scope for v1

- Shortcuts automations, NFC tags, Focus mode triggers
- A native iOS app
- Starting or stopping sessions from a PC browser (PC is view-only)
- Scheduling or reserving study time
- An admin screen
- Per-learner settings for thresholds and intervals
- Sharing a heatmap with anyone

## Open decisions

None at the moment. Google sign-in inside the iPhone home-screen app was verified on a real device (`docs/spikes/google-signin-pwa.md`, #14).

Hosting is decided in ADR 1, learner identity in ADR 2 and Google sign-in in ADR 4 (`docs/adr/`).
