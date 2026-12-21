"""Sending one Web Push message to one browser.

Web Push (RFC 8030) with message encryption (RFC 8291, "aes128gcm") and
VAPID sender identification (RFC 8292).  The cryptography is done by
`http_ece` and `py_vapid`, the two libraries the well-known `pywebpush` is
built on; using them directly avoids its HTTP libraries (aiohttp, requests).
They are bundled into the Lambda package by scripts/deploy.py, and imported
only when a message is actually sent, so ordinary API calls do not load them.

A subscription is what the browser's PushManager.subscribe() returned:
    {"endpoint": "https://...", "keys": {"p256dh": "...", "auth": "..."}}
"""

import base64
import time
import urllib.error
import urllib.parse
import urllib.request

# Messages older than this are dropped by the push service rather than
# delivered late: "Sam turned the tub on" is no use the next morning.
TTL_SECONDS = 60 * 60
TIMEOUT_SECONDS = 5


class Gone(Exception):
    """The push service says this subscription no longer exists."""


def send(subscription: dict, data: bytes, private_key: str, subject: str) -> None:
    """Deliver `data` to one subscription.  Raises Gone if the subscription
    has expired or been withdrawn, or another exception on any other failure.

    private_key is the VAPID private key: 32 bytes, base64url.
    subject is a mailto: or https: address the push service may contact.
    """
    import http_ece
    from cryptography.hazmat.primitives.asymmetric import ec
    from py_vapid import Vapid

    endpoint = subscription["endpoint"]
    keys = subscription["keys"]

    # A fresh key pair for every message (RFC 8291); http_ece puts its public
    # half in the message header.
    body = http_ece.encrypt(
        data,
        private_key=ec.generate_private_key(ec.SECP256R1()),
        dh=_b64(keys["p256dh"]),
        auth_secret=_b64(keys["auth"]),
        version="aes128gcm",
    )

    url = urllib.parse.urlsplit(endpoint)
    claims = {
        "aud": f"{url.scheme}://{url.netloc}",
        "exp": int(time.time()) + 12 * 60 * 60,
        "sub": subject,
    }
    headers = {
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "TTL": str(TTL_SECONDS),
        "Urgency": "normal",
        **Vapid.from_string(private_key).sign(claims),
    }

    request = urllib.request.Request(endpoint, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS):
            pass
    except urllib.error.HTTPError as e:
        if e.code in (404, 410):
            raise Gone() from None
        detail = e.read(300).decode("utf-8", "replace")
        raise RuntimeError(f"push service answered {e.code}: {detail}") from None


def generate_keys() -> tuple:
    """(private, public): a new VAPID key pair, both base64url without padding.
    Used by scripts/deploy.py, once per environment."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    key = ec.generate_private_key(ec.SECP256R1())
    private = key.private_numbers().private_value.to_bytes(32, "big")
    public = key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    return _b64encode(private), _b64encode(public)


def _b64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _b64encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")

