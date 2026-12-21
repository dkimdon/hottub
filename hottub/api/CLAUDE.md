# CLAUDE.md — api/

The backend: one Python Lambda behind an API Gateway HTTP API (payload format
2.0), storing its state in a few DynamoDB items.  Dependencies: boto3, which
the Lambda runtime provides, and, for notifications only, `http-ece` and
`py-vapid` (and their `cryptography`), listed in `requirements.txt` and
bundled by `../scripts/deploy.py` into `build/` (not committed) as Linux
wheels.  They are imported only when a notification is sent.

## Files

```
function/handler.py   entry point: routing and who-may-call-what
function/tub.py       desired state, operator reports, nightly turn-off
function/history.py   log of setpoint changes and temperature readings
function/estimate.py  when the tub should reach its setpoint (pure functions)
function/users.py     user administration (Cognito)
function/people.py    display names; GET/PUT /me
function/notify.py    notification subscriptions, what is said, sending
function/webpush.py   one Web Push message: encryption, VAPID signature, POST
function/common.py    ApiError, JSON body parsing, responses, Pacific time
tests/test_api.py     tests; DynamoDB and Cognito faked in-process by moto
tests/test_estimate.py  the estimate's calculation, and GET /tub using it
tests/test_timer.py   the timer, and Pacific time for the turn-off hour
tests/test_notify.py  names, subscriptions, which events notify whom, and a
                      real encrypt/decrypt of a push message
requirements.txt      bundled into the Lambda (notifications)
requirements-dev.txt  for tests and deploy.py on a development machine
```

`GET /tub` includes `heating_estimate` (`ready_at`, `rate_per_hour`,
`based_on`) while the tub is below a numeric setpoint and its last reading is
recent; otherwise null.  The rate comes from the heating run in progress, else
the past week's runs (cached in the tub item for six hours), else 4 °F/hour.
See the docstring in `function/estimate.py`.  Like history, it must never
break the request: any failure gives null.

The AWS resources are in `../infra/template.yaml`; deploy with
`../scripts/deploy.py`.

## Routes

| Route | Caller | Purpose |
|---|---|---|
| `GET /tub` | signed-in user | State shown in the UI |
| `PUT /tub/setpoint` | signed-in user | `{"setpoint": "off" \| 102..106}` |
| `PUT /tub/timer` | signed-in user | `{"setpoint": 102..106, "ready_at": ISO-8601}` — have it hot by then |
| `DELETE /tub/timer` | signed-in user | Cancel the timer |
| `GET /history?hours=24\|168\|720` | signed-in user | Temperature readings (averaged down to at most 240 points), setpoint changes, and `stats` (heater hours, times used) |
| `GET /me` | signed-in user | `{email, name, push_public_key}` (key null = notifications not set up) |
| `PUT /me` | signed-in user | `{"name": "..."}` — `""` shows the email again |
| `PUT /me/push` | signed-in user | `{"subscription": <PushSubscription JSON>}` — notify this device |
| `DELETE /me/push` | signed-in user | `{"endpoint": "..."}` — stop notifying this device |
| `GET /users` | admin | List users (with `name`) |
| `POST /users` | admin | `{"email", "admin"}` — emails a temporary password |
| `PATCH /users/{username}` | admin | `{"admin": bool}` and/or `{"name": "..."}` |
| `DELETE /users/{username}` | admin | Remove a user |
| `POST /users/{username}/reset-password` | admin | Re-send invitation or send a reset code |
| `GET /operator/desired` | operator | Desired tub controls and their version |
| `PUT /operator/report` | operator | Tub state; optionally a front-panel change |

## Authorization

- **Users**: API Gateway's JWT authorizer validates the Cognito token before
  the Lambda runs.  The Lambda reads the caller from
  `requestContext.authorizer.jwt.claims`.
- **Admins**: membership of the Cognito group `admin`, checked with Cognito on
  every admin request (`users.is_admin`) rather than read from the token, so
  revoking admin rights takes effect immediately.  An admin cannot remove their
  own admin rights or delete themselves, which guarantees one admin always
  remains.
- **Operator**: `X-Operator-Key` header compared with the `OPERATOR_KEY`
  environment variable in constant time.  These routes have no API Gateway
  authorizer; the check in `handler._authorize` is the only one.
- Removing a user does not cancel a token they already hold; it stays valid for
  up to an hour (the ID token lifetime in the template).

## State and "most recent change wins"

See the docstring at the top of `function/tub.py` for every attribute.
`desired_version` increases on each change of desired state.  When the operator
reports a front-panel change it sends the version it last read; the change is
only adopted if that is still the current version.  If a user changed the
setpoint in between, the user's change stands and the response says
`"adopted": false` along with the current desired state.

**Timer**: one at a time, shared, kept in the tub item.  It starts the
heating when `GET /operator/desired` is called at or after the computed start
time (ready time minus heating time minus 20 minutes), so no extra scheduler
is needed; the change has source `"timer"`.  It never starts during the
midnight turn-off hour.  One request at a time: setting a timer turns the
tub off until then, and a setpoint from the UI or the tub's panel removes the
timer (the nightly turn-off does not).  "Off until then" is the `WAITING`
state, ready mode at 50 °F, shown to users as "off": it never heats, but the
tub keeps reporting its temperature (at rest it can go hours without one), so
the start time uses a real reading.  A reading over an hour old is not used;
80 °F is assumed instead, starting early rather than late.  Cancelling or
missing the timer puts the tub back to rest; the nightly turn-off leaves
`WAITING` alone.  See "Timer" in `function/tub.py`.

The nightly turn-off is an EventBridge schedule that invokes the same Lambda
with `{"source": "hottub.schedule"}`.

## Names and notifications

Two more items in the tub table, each holding everyone at once (a few dozen
people at most): `id = "names"` (attribute = email, value = display name) and
`id = "push"` (attribute = hash of a device's endpoint, value = the device's
subscription and owner's email).  See the docstrings of `people.py` and
`notify.py`.

- Emails stay the stored identity (tub item, timer, history).  Responses
  replace them with names (`setpoint_changed_by`, `timer.set_by`, history
  `changed_by`); without a name the email is shown.  A removed user's name is
  kept for the history; their devices are forgotten.
- Notified: someone turning the tub on in the app (off → a temperature; a
  heat request while a timer waits counts), setting a timer, a timer starting,
  someone cancelling a timer.  Never the person who did it.  Not: a new
  temperature while on, turning off, the panel, the nightly turn-off, a timer
  that expires unstarted.
- Sending is a background run of the same Lambda, invoked with
  `{"source": "hottub.notify", "text", "not_to"}`, so no request waits for it.
  Background runs are not retried (`FunctionAsyncConfig`), so a notification
  is never sent twice.  Devices the push service reports gone (404/410) are
  forgotten.  Like history, a notification failure never stops a change.
- Endpoints are only accepted at the known push services (`PUSH_HOSTS`), so
  the API cannot be made to send requests elsewhere.

## History

A second table (`hottub-history-<env>`, key `kind` + `at`) holds one item per
setpoint change and per temperature reading.  Items expire by DynamoDB TTL.
Recording history must never block control of the tub: `history.record_*`
catch and log every error.  Items are keyed to the second, so two changes in
the same second keep only the later one.

## Conventions

- Handlers take `(event, user)` and return `respond(status, body)`; they raise
  `ApiError(status, message)` for anything the caller got wrong.  Bad input
  must produce a 400, never a 500.
- Do not name a module after a standard-library module (`http`, `json`, ...):
  boto3 imports them and the Lambda breaks at start-up.
- Tests go through `handler.handler` with API Gateway-shaped events, so they
  cover routing and authorization as well as the logic.
