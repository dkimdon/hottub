"""Display names: what the app calls each person instead of their email.

Everyone may set their own name (PUT /me); admins may set anyone's (PATCH
/users/{username}).  Someone without a name is shown by their email address.

All names live in one item of the tub table, id = "names", with one
attribute per person: the attribute's name is the email address, its value
the display name.  There are a few dozen people at most, so one read gets
them all.

The API stores emails (in the tub item and in history) and swaps in names
only when it answers, so a new name also shows on past changes.  A removed
user's name is kept, so the history still shows who made each change.
"""

import os
import re

import boto3

import notify
from common import ApiError, json_body, respond

TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
KEY = {"id": "names"}

MAX_LENGTH = 40
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")


def get_me(event, user):
    """GET /me — the signed-in person's own settings."""
    return respond(200, {
        "email": user["email"],
        "name": all_names().get(user["email"], ""),
        # The key the browser subscribes with; null = notifications are not
        # set up in this environment.
        "push_public_key": notify.public_key(),
    })


def put_me(event, user):
    """PUT /me  {"name": "..."} — "" goes back to showing the email."""
    name = clean(json_body(event).get("name"))
    set_name(user["email"], name)
    print(f"{user['email']} set their name to {name!r}")
    return respond(200, {"email": user["email"], "name": name})


def all_names() -> dict:
    """{email: name} for everyone who has set a name."""
    item = TABLE.get_item(Key=KEY, ConsistentRead=True).get("Item", {})
    return {email: name for email, name in item.items() if email != "id"}


def display(email, names: dict):
    """The name to show for `email`: their name if set, else the email.
    None stays None (a change nobody made, e.g. at the tub's panel)."""
    if email is None:
        return None
    return names.get(email) or email


def clean(raw) -> str:
    """A valid name from user input, or "" to clear it.  Raises a 400."""
    if not isinstance(raw, str):
        raise ApiError(400, "'name' must be text")
    name = " ".join(raw.split())  # trim, and no runs of spaces or line breaks
    if _CONTROL.search(name):
        raise ApiError(400, "'name' contains characters that are not allowed")
    if len(name) > MAX_LENGTH:
        raise ApiError(400, f"'name' must be at most {MAX_LENGTH} characters")
    return name


def set_name(email: str, name: str) -> None:
    """Store a cleaned name; "" removes it."""
    if name:
        TABLE.update_item(
            Key=KEY,
            UpdateExpression="SET #e = :n",
            ExpressionAttributeNames={"#e": email},
            ExpressionAttributeValues={":n": name},
        )
    else:
        TABLE.update_item(Key=KEY, UpdateExpression="REMOVE #e",
                          ExpressionAttributeNames={"#e": email})
