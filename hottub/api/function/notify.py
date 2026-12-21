"""Notifications pushed to people's phones and computers (Web Push).

Each person may turn notifications on for each of their devices (the "You"
tab).  A device's subscription is stored here; when someone turns the tub on
in the app, or sets, starts or cancels a timer, everyone else with
notifications on is told.  Changes at the tub's panel and the nightly
turn-off send nothing.

All subscriptions live in one item of the tub table, id = "push", with one
attribute per device: its name is a hash of the device's endpoint, its value
{email, endpoint, p256dh, auth, at}.  One read gets them all.

Sending happens in the background: queue() starts a second, asynchronous run
of this same Lambda ({"source": "hottub.notify"}), which does the sending.
So nobody waits for it, and a slow push service cannot hold up the operator.
Notifications are a convenience: queue() never raises.

The VAPID key pair identifies us to the push services.  deploy.py creates it
once per environment; the Lambda gets it in VAPID_PRIVATE_KEY and
VAPID_PUBLIC_KEY.  Without them, nothing is sent and the UI hides the switch.
"""

import hashlib
import json
import os
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import boto3
from botocore.exceptions import ClientError

import webpush
from common import ApiError, json_body, now, pacific, respond

TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
KEY = {"id": "push"}

TITLE = "CoHo Hot Tub"
# Push services we will send to.  A subscription's endpoint is a URL the
# browser gives us; refusing other hosts stops the API being used to make
# requests to arbitrary addresses.
PUSH_HOSTS = (
    ".googleapis.com",          # Chrome, Edge on Android, Samsung Internet
    ".push.apple.com",          # Safari, and Home Screen apps on iPhone/iPad
    ".push.services.mozilla.com",  # Firefox
    ".notify.windows.com",      # Edge on Windows
)
MAX_DEVICES_PER_PERSON = 10


def public_key():
    """The VAPID public key the browser subscribes with, or None if
    notifications are not set up in this environment."""
    return os.environ.get("VAPID_PUBLIC_KEY") or None


# ---------------------------------------------------------------------------
# Routes: a person's own devices
# ---------------------------------------------------------------------------

def put_subscription(event, user):
    """PUT /me/push  {"subscription": {"endpoint", "keys": {"p256dh", "auth"}}}"""
    if not public_key():
        raise ApiError(400, "Notifications are not set up here")
    sub = json_body(event).get("subscription")
    endpoint, p256dh, auth = _validate(sub)
    devices = [d for d in _all().values() if d.get("email") == user["email"]]
    slot = _slot(endpoint)
    if len(devices) >= MAX_DEVICES_PER_PERSON and slot not in _all():
        raise ApiError(400, f"Notifications are on for {MAX_DEVICES_PER_PERSON} of your devices already")
    TABLE.update_item(
        Key=KEY,
        UpdateExpression="SET #s = :d",
        ExpressionAttributeNames={"#s": slot},
        ExpressionAttributeValues={":d": {
            "email": user["email"], "endpoint": endpoint, "p256dh": p256dh, "auth": auth, "at": now(),
        }},
    )
    print(f"{user['email']} turned notifications on for a device ({urllib.parse.urlsplit(endpoint).netloc})")
    return respond(200, {"notifications": True})


def delete_subscription(event, user):
    """DELETE /me/push  {"endpoint": "..."} — this device stops being told."""
    endpoint = json_body(event).get("endpoint")
    if not isinstance(endpoint, str) or not endpoint:
        raise ApiError(400, "'endpoint' is required")
    try:
        TABLE.update_item(
            Key=KEY,
            UpdateExpression="REMOVE #s",
            ConditionExpression="#s.email = :me",
            ExpressionAttributeNames={"#s": _slot(endpoint)},
            ExpressionAttributeValues={":me": user["email"]},
        )
        print(f"{user['email']} turned notifications off for a device")
    except ClientError as e:
        if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise
    return respond(200, {"notifications": False})


def remove_person(email: str) -> None:
    """Forget every device of someone whose account has been removed."""
    slots = [slot for slot, d in _all().items() if d.get("email") == email]
    if slots:
        _remove(slots)


def _validate(sub):
    if not isinstance(sub, dict) or not isinstance(sub.get("keys"), dict):
        raise ApiError(400, "'subscription' must be what the browser's push subscription gives")
    endpoint = sub.get("endpoint")
    p256dh = sub["keys"].get("p256dh")
    auth = sub["keys"].get("auth")
    if not all(isinstance(v, str) and 0 < len(v) <= 1024 for v in (endpoint, p256dh, auth)):
        raise ApiError(400, "'subscription' must have an endpoint and keys p256dh and auth")
    url = urllib.parse.urlsplit(endpoint)
    host = (url.hostname or "").lower()
    if url.scheme != "https" or not any(host.endswith(suffix) for suffix in PUSH_HOSTS):
        raise ApiError(400, "This browser's push service is not supported")
    try:
        if len(webpush._b64(p256dh)) != 65 or len(webpush._b64(auth)) != 16:
            raise ValueError
    except ValueError:
        raise ApiError(400, "'subscription' keys are not valid") from None
    return endpoint, p256dh, auth


def _slot(endpoint: str) -> str:
    return "d" + hashlib.sha256(endpoint.encode()).hexdigest()[:40]


def _all() -> dict:
    """{slot: device} for every subscribed device."""
    item = TABLE.get_item(Key=KEY, ConsistentRead=True).get("Item", {})
    return {slot: d for slot, d in item.items() if slot != "id" and isinstance(d, dict)}


def _remove(slots) -> None:
    names = {f"#s{i}": slot for i, slot in enumerate(slots)}
    TABLE.update_item(Key=KEY, UpdateExpression="REMOVE " + ", ".join(names),
                      ExpressionAttributeNames=names)


# ---------------------------------------------------------------------------
# What is said
# ---------------------------------------------------------------------------
#
# `who` is the person's display name (or email); times are UTC datetimes.

def turned_on(who: str, setpoint: int, ready_at) -> str:
    """ready_at: when it should be ready, "now" if it already is, or None."""
    text = f"{who} turned the hot tub on: {setpoint} °F"
    if ready_at == "now":
        return text + ", ready now."
    if ready_at is not None:
        return text + f", ready around {when(ready_at)}."
    return text + "."


def timer_set(who: str, setpoint: int, ready_at) -> str:
    return f"{who} scheduled the hot tub: {setpoint} °F by {when(ready_at)}."


def timer_started(who, setpoint: int, ready_at) -> str:
    return f"The hot tub is heating up for {who or 'a timer'}: {setpoint} °F by {when(ready_at)}."


def timer_cancelled(who: str, ready_at) -> str:
    return f"{who} cancelled the hot tub timer for {when(ready_at)}."


def when(dt_utc: datetime, now_utc: datetime = None) -> str:
    """"7:40 PM", "tomorrow at 1:10 AM" or "Sunday at 7:00 AM", Pacific time,
    rounded to five minutes, like the UI's aboutWhen()."""
    now_utc = now_utc or datetime.now(timezone.utc)
    seconds = round(dt_utc.timestamp() / 300) * 300
    local = pacific(datetime.fromtimestamp(seconds, timezone.utc))
    time = local.strftime("%I:%M %p").lstrip("0")
    days = (local.date() - pacific(now_utc).date()).days
    if days <= 0:
        return time
    if days == 1:
        return f"tomorrow at {time}"
    return f"{local.strftime('%A')} at {time}"


# ---------------------------------------------------------------------------
# Sending
# ---------------------------------------------------------------------------

def queue(text: str, not_to=None) -> None:
    """Send `text` to every subscribed device except those of `not_to` (the
    email of the person who caused it), in the background.  Never raises."""
    try:
        if not os.environ.get("VAPID_PRIVATE_KEY"):
            return
        _invoke({"source": "hottub.notify", "text": text, "not_to": not_to})
    except Exception as e:
        print(f"Could not queue a notification: {type(e).__name__}: {e}")


def _invoke(payload: dict) -> None:
    boto3.client("lambda").invoke(
        FunctionName=os.environ["AWS_LAMBDA_FUNCTION_NAME"],
        InvocationType="Event",
        Payload=json.dumps(payload).encode(),
    )


def send_all(event) -> dict:
    """The background run: deliver one notification to every device but the
    sender's, and forget devices the push service says are gone."""
    text, not_to = event.get("text"), event.get("not_to")
    if not isinstance(text, str) or not text:
        return {"sent": 0}
    data = json.dumps({"title": TITLE, "body": text}).encode()
    targets = {slot: d for slot, d in _all().items() if d.get("email") != not_to}
    if not targets:
        return {"sent": 0}

    def deliver(item):
        slot, device = item
        subscription = {"endpoint": device["endpoint"],
                        "keys": {"p256dh": device["p256dh"], "auth": device["auth"]}}
        try:
            webpush.send(subscription, data, os.environ["VAPID_PRIVATE_KEY"], _subject())
            return slot, "sent"
        except webpush.Gone:
            return slot, "gone"
        except Exception as e:
            print(f"Could not notify a device of {device.get('email')}: {type(e).__name__}: {e}")
            return slot, "failed"

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = dict(pool.map(deliver, targets.items()))
    gone = [slot for slot, result in results.items() if result == "gone"]
    if gone:
        _remove(gone)
    sent = sum(1 for r in results.values() if r == "sent")
    print(f"Notification sent to {sent} of {len(targets)} devices ({len(gone)} gone): {text}")
    return {"sent": sent, "gone": len(gone)}


def _subject() -> str:
    """Who the push services may contact about our messages (VAPID "sub")."""
    return os.environ.get("VAPID_SUBJECT") or "mailto:hottub@cohoecovillage.org"


# Used by tub.py: the heating estimate's time, or "now", for turned_on().
def ready_time(estimate_view, current_temperature, setpoint):
    if estimate_view and estimate_view.get("ready_at"):
        ready = datetime.strptime(estimate_view["ready_at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        return "now" if ready - datetime.now(timezone.utc) < timedelta(minutes=5) else ready
    if current_temperature is not None and float(current_temperature) >= int(setpoint):
        return "now"
    return None
