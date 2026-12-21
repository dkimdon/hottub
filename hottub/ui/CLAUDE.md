# CLAUDE.md — ui/

The web app: React, built with Vite, plain JavaScript (JSX) and plain CSS.
Runtime dependencies are `react`, `react-dom` and `aws-amplify` (sign-in only).
`sharp` is a dev dependency, used only to make the WebP pictures.
Keep it that way unless there is a strong reason.

## Files

```
src/App.jsx          start-up, signed-in shell, Tub / History / Help / You / Users tabs
                     (no header); the one-time "Add your name" prompt
src/SignIn.jsx       sign in, first-time password, forgotten password
src/TubPanel.jsx     status card: temperature and status lines (nothing to tap)
src/HeatControl.jsx  "Heat to [Off] [102]…[106]" buttons, schedule button + form, Cancel timer
src/Help.jsx         Help tab: how changes and timers work
src/HistoryPanel.jsx      History tab: period buttons, graph, table of changes
                          (10 per page, newest first)
src/TemperatureChart.jsx  the graph: hand-written SVG, no chart library
src/UsersPanel.jsx   admin-only user management, including people's names
src/YouPanel.jsx     You tab: your name, and notifications on this device
src/push.js          the browser side of notifications (Web Push): support
                     check, permission, subscribe/unsubscribe
public/sw.js         service worker: shows pushed notifications, opens the app
                     when one is tapped; no caching
src/TubFooter.jsx    under the tub card: phrases about soaking with friends
                     (change every 9 s, or tap) and the only Sign out
src/Thermometer.jsx  SVG thermometer: bubbles while heating; snow cap, icicles
                     and falling snowflakes when the water is cold (below 80 °F)
src/Snowflake.jsx    snowflake shapes and placements, shared by the frozen
                     thermometer and the frozen ducklings
src/TubArt.jsx       picture of today's animals for what the tub is set to do (heating / hot /
                     waiting; when off: warm (towels on the rim), or frozen if the last reading is below
                     80 °F), beside the thermometer, with CSS animation.  The setting
                     itself is the label by the big temperature (TubPanel)
src/animals.js       which animals are in the tub today: one a day for everyone,
                     drawn from the date, changing at 3 AM, never two days running;
                     new animals arrive one a week from ARRIVALS_START (penguins
                     last).  null = all arrived; deploy.py will not deploy the UI
                     to live until it is set
src/temperatureColours.jsx  colour scale (icy white → blue → purple → red)
                     shared by the thermometer and the graph
src/preview.jsx      development only: every screen with made-up data
                     (preview.html); not part of the production build
src/auth.js          the only file that imports aws-amplify
src/api.js           the only file that calls the API
src/format.js        "5 minutes ago"
src/styles.css       all styling; light and dark from the system setting
src/ui.test.jsx      component tests (vitest + Testing Library)
src/app.test.jsx     the whole app starting up: catches a blank-page crash
src/features.test.jsx  thermometer marker/bubbles, forecast, stats, heat control timer
art/                 artwork masters (Gemini, white background; make_images.ps1
                     cuts the background away): the ducklings as tub-*.jpg, each
                     other animal as <animal>/sheet.jpg, five pictures in a 3 x 2
                     grid.  PROMPTS.md and reference-sheet.jpg make a new sheet
scripts/webp.mjs     turns the cut-out tub pictures into WebP (dev only; uses
                     the sharp dev dependency)
public/              pictures (tub-*.webp for the ducklings, <animal>/tub-*.webp
                     for the others, about 40 KB each) and icons, made from
                     art/ by ../scripts/make_images.ps1,
                     and manifest.json, for the browser tab and "Add to Home Screen"
```

## Commands

```bash
npm install
npm test          # component tests, no network
npm run build     # production build into dist/
npm run dev       # local dev server on http://localhost:5174
```

For `npm run dev`, first run `python ../scripts/deploy.py ui-config test`, which
writes `public/config.json` pointing at the test stack.  The test API allows
`http://localhost:5173` and `http://localhost:5174` as browser origins; the
live API does not.

Deploy with `python ../scripts/deploy.py ui test`.

## How it fits together

- `config.json` (API URL, user pool IDs) is fetched at start-up and written at
  deploy time, so one build serves both environments.  Nothing
  environment-specific is compiled in.
- The Cognito ID token is sent as `Authorization: Bearer ...`.  A 401 from the
  API returns the user to the sign-in page.
- Whether to show the Users tab comes from the `cognito:groups` claim.  That is
  a convenience only: the API enforces admin rights itself.
- The tub panel refreshes every 30 seconds and when the page becomes visible.
  It passes its state up to `App`, which hands it to the History tab for
  the forecast (a dashed line to the setpoint at the estimated time, day
  view only).
- The graph is one line (water temperature) on one axis.  It is drawn at the
  container's real pixel width, breaks where readings are missing, labels only
  the latest value, and shows other values on hover, touch or the arrow keys.
- The status card says what the tub is doing; the controls are below it and
  look like controls; they come first, the status card after them.  One request at a time: a "Heat to" button sets the
  setpoint (and the API drops any timer); "Schedule for later…" sets the
  shared timer (and the API turns the tub off until the timer starts it).
  The current setting's button is highlighted; while a timer waits the
  schedule button ("Scheduled: 104° by 7:00 PM") is highlighted instead.
- Every tab is a wooden card (`card wooden`), as is the "Add your name"
  prompt.  Headings sit on the wood with a cream glow; anything longer goes on
  a light `paper` panel laid on the wood (Help, You, Users), like the History
  tab's graph and table, so it stays readable.
- Explanations (changes take a few minutes, the midnight turn-off, timers,
  the tub's own buttons) live on the Help page, not the main screen.
- Names: the API already puts names in place of emails, so the panels just
  show what they get.  Someone without a name sees an "Add your name" prompt
  above the tub card until they add one or tap "Not now" (remembered per
  device in localStorage).
- Notifications: `GET /me` gives the key to subscribe with.  iPhone/iPad
  Safari cannot subscribe; the You tab then explains Add to Home Screen.
  Permission is only asked for from the checkbox tap (iOS requires a tap).
  Turning on can take several seconds on Android, so the box ticks at once
  with "Turning on…" (and cannot be tapped again meanwhile), the service
  worker is started when the tab opens, and success shows a "Notifications
  are on" notification straight away.
  When blocked, the tab gives steps for the device (Android: Chrome's own
  Android notification switch *and* the site permission; iOS; desktop) and
  re-checks by itself when the person comes back.  On Android, Chrome may hide
  a notification as "possible spam"; the tab and Help say to tap Show
  notification, then Always allow.
  Opening the You tab re-sends this device's subscription, in case the
  browser renewed it.  `sw.js` is served with `no-cache` like the other
  unfingerprinted files, so a new version is picked up.
- Users cannot register themselves.  An admin adds them; Cognito emails a
  temporary password; the first sign-in forces a new password.

## Conventions

- Function components and hooks; no router, no state library.
- Components get data through `api.js`; tests mock `./api` and `./auth`.
- Wording matters to these users: keep the status sentences plain and close to
  the old UI's ("The water temperature was last measured 3 minutes ago.").
