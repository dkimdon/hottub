# CLAUDE.md

Guidance for Claude Code when working in this directory.

## What this is

A hot tub control system for about a dozen users.  

Priorities, in order: simple, easy to maintain, few dependencies.  It will
never be more than a small application.

## Layout

```
api/            Python Lambda behind an API Gateway HTTP API
operator-ruby/  Ruby operator — the one deployed on the device by the tub
operator/       Python operator and Balboa protocol library — the intended
                replacement, once the device has Python
ui/             React web app (Vite)
infra/          CloudFormation: template.yaml (one stack per environment),
                certificate.yaml and email.yaml (shared by both)
scripts/        deploy.py (deploy everything), manage_users.py (bootstrap admins),
                make_images.ps1 (the animal pictures and app icons into ui/public/)
```

`api/`, `operator/`, `operator-ruby/` and `ui/` each have their own `CLAUDE.md`.

There are two operators with the same behaviour.  The device by the tub has
Ruby but not Python, so `operator-ruby/` is what runs.  Any change to the
control logic must be made in both, with tests in both.

## Architecture

```
[React UI] ──► [HTTP API + Lambda] ──► [DynamoDB: one item]
  Cognito            ▲      ▲
                     │      └── EventBridge schedule (nightly turn-off)
                [Operator] ──► [Tub, Balboa wifi module, TCP 4257]
```

- **Users** sign in with Cognito (email + password).  There is no
  self-registration.  Members of the Cognito group `admin` can add and remove
  users and grant admin rights, from the Users tab of the same web UI.
- **Desired state** is stored as the tub's three controls (heating mode,
  temperature range, set temperature).  "Off" means rest mode, low range, 50°F.
  The UI has "Heat to [Off] [102]…[106]" buttons and "Schedule for later…"
  ("have it at [102–106 °F] by [a time]"); there is one request at a time (a timer turns the tub off
  until it starts the heating).  While a timer waits, the tub is in ready
  mode at 50°F rather than rest: it never heats, but it reports the water
  temperature every cycle, which at rest it may not do for hours.
- **The most recent change wins.**  A change can come from the web UI, from
  the buttons on the tub (the operator notices and reports it; it becomes the
  desired state until someone next uses the UI), or from the nightly turn-off.
  `desired_version` in DynamoDB makes this safe when changes race.
- **The operator** authenticates with a shared key (`X-Operator-Key`), kept in
  SSM Parameter Store at `/hottub/<env>/operator-key`.
- **The nightly turn-off** runs every five minutes between midnight and 1am
  Pacific, as the old system did: the tub cannot be left on during that hour.
- **History**: every setpoint change (kept 400 days) and temperature reading
  (kept 35 days) is logged to a second DynamoDB table and shown in the UI.
- **Names**: each person may set a display name (You tab; admins can set
  anyone's in the Users tab).  The API stores emails and shows names in their
  place; someone without a name is shown by email.
- **Notifications** (Web Push): each person may turn them on per device (You
  tab).  Turning the tub on in the app, and setting, starting or cancelling a
  timer, notify everyone else who has them on; the panel and the nightly
  turn-off do not.  On iPhone/iPad this needs the app added to the Home Screen
  (iOS 16.4+).  The signing key pair (VAPID) is in SSM at
  `/hottub/<env>/vapid-private-key` and `vapid-public-key`.  See
  `api/function/notify.py`.
- **Domain names**: live only, `hottub.cohoecovillage.org`; test is a sandbox
  at its CloudFront address.  CloudFront will not attach the name while public
  DNS points at another distribution, so the `hottub` CNAME must point at
  live's distribution before a deploy can add the name.  **Email** is sent
  through SES from `hottub@cohoecovillage.org` once the domain is verified;
  before that Cognito's built-in sender is used.

## Environments

Two independent stacks, `hottub-test` and `hottub-live`, from the same
template, in us-west-2.  Always deploy and check `test` first.

There is only one tub, so only one stack can have the operator.  `live` is the
one with the tub and the real users; `test` is a sandbox with no operator (its
tub page says the controller is not connected), for trying changes and
user-admin emails safely.

```bash
python scripts/deploy.py shared test                    # certificate + SES; prints DNS records
python scripts/deploy.py all test                       # stack, then UI
python scripts/manage_users.py create test you@example.com --admin   # first admin
python scripts/deploy.py operator-key test              # key for the operator
```

`deploy.py` asks for confirmation before changing `live`.  Never deploy unless
the user has asked for it in this session and said which AWS credentials to use.

## Tests

```bash
cd operator && python -m unittest discover -s tests -p "test_[cm]*.py"   # no hardware needed
cd operator-ruby && ruby test_operator.rb           # needs the balboa_worldwide_app gem (see its CLAUDE.md)
cd api && python -m unittest discover -s tests       # needs: pip install -r requirements-dev.txt (deploy.py needs it too)
cd ui && npm test
```

To see the UI without AWS: `npm run dev` in `ui/`, then open
`http://localhost:5174/preview.html` (made-up data).

`operator/tests/test_live.py` talks to the real tub and changes its settings;
run it only on request.

## Rules

- Edit files with the editor tools, not by reading and rewriting them in
  PowerShell: Windows PowerShell corrupts the non-ASCII characters (°, —).
- No AWS IoT, AppSync or MySQL.  DynamoDB is the only store.
- All AWS resources are declared in `infra/template.yaml`; nothing is created
  by hand in the console.
- `operator/` uses the Python standard library only — it runs on a small
  device.  The Lambda uses only boto3, which AWS provides.
- When adding an API route, change three places together: `ROUTES` in
  `api/function/handler.py`, the route resources in `infra/template.yaml`, and
  `ui/src/api.js`.
