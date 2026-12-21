"""Tests for display names and notifications."""

import base64
import json
import os
import sys
import time
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

import boto3

from test_api import ApiTestCase


def b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def in_minutes(minutes):
    return (datetime.now(timezone.utc) + timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")


def browser_subscription(host="fcm.googleapis.com", n=0):
    """A subscription shaped like a browser's, with valid-looking keys."""
    return {
        "endpoint": f"https://{host}/fcm/send/device-{n}",
        "keys": {"p256dh": b64(b"\x04" + bytes([n]) * 64), "auth": b64(bytes([n]) * 16)},
    }


class NotifyTestCase(ApiTestCase):

    def setUp(self):
        import webpush
        private, public = webpush.generate_keys()
        os.environ["VAPID_PRIVATE_KEY"] = private
        os.environ["VAPID_PUBLIC_KEY"] = public
        self.addCleanup(os.environ.pop, "VAPID_PRIVATE_KEY", None)
        self.addCleanup(os.environ.pop, "VAPID_PUBLIC_KEY", None)
        super().setUp()
        self.notify = sys.modules["notify"]
        self.tub = sys.modules["tub"]
        patcher = mock.patch.object(self.tub, "_quiet_hour", return_value=False)
        patcher.start()
        self.addCleanup(patcher.stop)

        # The background run happens straight away, and nothing is really
        # sent: each delivery is recorded as (endpoint, text).
        self.sent = []
        self.gone = set()

        def fake_send(subscription, data, private_key, subject):
            if subscription["endpoint"] in self.gone:
                raise sys.modules["webpush"].Gone()
            self.sent.append((subscription["endpoint"], json.loads(data)["body"]))

        for patcher in (
            mock.patch.object(self.notify, "_invoke", side_effect=lambda payload: self.handler(payload, None)),
            mock.patch.object(sys.modules["webpush"], "send", side_effect=fake_send),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def subscribe(self, user, n=0, host="fcm.googleapis.com"):
        sub = browser_subscription(host, n)
        status, _ = self.call("PUT /me/push", {"subscription": sub}, user=user)
        self.assertEqual(status, 200)
        return sub["endpoint"]

    def texts(self):
        return [text for _, text in self.sent]

    def report_temperature(self, temperature):
        self.report(tub={"current_temperature": temperature, "heating_mode": "rest",
                         "temperature_range": "low", "set_temperature": 50, "heating": False})


class TestNames(NotifyTestCase):

    def test_set_and_read_own_name(self):
        self.assertEqual(self.call("GET /me", user=self.bob)[1]["name"], "")
        status, body = self.call("PUT /me", {"name": "  Bob   Smith "}, user=self.bob)
        self.assertEqual(status, 200)
        self.assertEqual(body["name"], "Bob Smith")
        me = self.call("GET /me", user=self.bob)[1]
        self.assertEqual(me["name"], "Bob Smith")
        self.assertEqual(me["email"], "bob@example.com")

    def test_clearing_a_name_goes_back_to_the_email(self):
        self.call("PUT /me", {"name": "Bob"}, user=self.bob)
        self.call("PUT /me", {"name": ""}, user=self.bob)
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.bob)
        self.assertEqual(self.call("GET /tub", user=self.bob)[1]["setpoint_changed_by"], "bob@example.com")

    def test_invalid_names(self):
        for bad in (5, None, "x" * 41, "Bob\x00", ["Bob"]):
            with self.subTest(bad=bad):
                self.assertEqual(self.call("PUT /me", {"name": bad}, user=self.bob)[0], 400)

    def test_names_are_shown_instead_of_emails(self):
        self.call("PUT /me", {"name": "Bob"}, user=self.bob)
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.bob)
        self.assertEqual(self.call("GET /tub", user=self.alice)[1]["setpoint_changed_by"], "Bob")
        changes = self.call("GET /history", user=self.alice)[1]["changes"]
        self.assertEqual(changes[0]["changed_by"], "Bob")

        self.call("PUT /tub/timer", {"setpoint": 104, "ready_at": in_minutes(300)}, user=self.alice)
        self.assertEqual(self.call("GET /tub", user=self.bob)[1]["timer"]["set_by"], "alice@example.com")

    def test_a_new_name_shows_on_past_changes(self):
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.bob)
        self.call("PUT /me", {"name": "Robert"}, user=self.bob)
        self.assertEqual(self.call("GET /history", user=self.alice)[1]["changes"][0]["changed_by"], "Robert")

    def test_admin_sets_a_name(self):
        status, body = self.call("PATCH /users/{username}", {"name": "Bobby"}, self.alice,
                                 username=self.bob["username"])
        self.assertEqual(status, 200)
        self.assertEqual(body["name"], "Bobby")
        users = {u["email"]: u for u in self.call("GET /users", user=self.alice)[1]["users"]}
        self.assertEqual(users["bob@example.com"]["name"], "Bobby")
        self.assertEqual(users["alice@example.com"]["name"], "")
        self.assertEqual(self.call("GET /me", user=self.bob)[1]["name"], "Bobby")

    def test_only_admins_set_other_peoples_names(self):
        status, _ = self.call("PATCH /users/{username}", {"name": "Al"}, self.bob,
                              username=self.alice["username"])
        self.assertEqual(status, 403)

    def test_admin_name_and_admin_rights_together(self):
        status, body = self.call("PATCH /users/{username}", {"name": "Bob", "admin": True}, self.alice,
                                 username=self.bob["username"])
        self.assertEqual(status, 200)
        self.assertEqual(body, {"username": self.bob["username"], "admin": True, "name": "Bob"})

    def test_admin_invalid_update(self):
        bob = self.bob["username"]
        self.assertEqual(self.call("PATCH /users/{username}", {}, self.alice, username=bob)[0], 400)
        self.assertEqual(self.call("PATCH /users/{username}", {"name": 7}, self.alice, username=bob)[0], 400)
        missing = "00000000-0000-0000-0000-000000000000"
        self.assertEqual(self.call("PATCH /users/{username}", {"name": "X"}, self.alice, username=missing)[0], 404)

    def test_a_removed_users_name_stays_in_the_history(self):
        self.call("PUT /me", {"name": "Bob"}, user=self.bob)
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.bob)
        self.call("DELETE /users/{username}", user=self.alice, username=self.bob["username"])
        self.assertEqual(self.call("GET /history", user=self.alice)[1]["changes"][0]["changed_by"], "Bob")

    def test_unreadable_names_do_not_stop_the_tub(self):
        with mock.patch.object(sys.modules["people"], "all_names", side_effect=RuntimeError("boom")):
            self.assertEqual(self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.bob)[0], 200)
            body = self.call("GET /tub", user=self.bob)[1]
            self.assertEqual(body["setpoint_changed_by"], "bob@example.com")
            self.assertEqual(self.call("GET /history", user=self.bob)[0], 200)


class TestSubscriptions(NotifyTestCase):

    def test_public_key_is_given(self):
        self.assertEqual(self.call("GET /me", user=self.bob)[1]["push_public_key"],
                         os.environ["VAPID_PUBLIC_KEY"])

    def test_requires_sign_in(self):
        self.assertEqual(self.call("PUT /me/push", {"subscription": browser_subscription()})[0], 401)
        self.assertEqual(self.call("GET /me")[0], 401)

    def test_not_set_up(self):
        os.environ.pop("VAPID_PUBLIC_KEY")
        self.assertIsNone(self.call("GET /me", user=self.bob)[1]["push_public_key"])
        self.assertEqual(self.call("PUT /me/push", {"subscription": browser_subscription()}, user=self.bob)[0], 400)

    def test_invalid_subscriptions(self):
        good = browser_subscription()
        bad_cases = [
            None, "x", {}, {"endpoint": good["endpoint"]},
            {**good, "endpoint": "http://fcm.googleapis.com/x"},
            {**good, "endpoint": "https://evil.example.com/x"},
            {**good, "endpoint": "https://fcm.googleapis.com.evil.example/x"},
            {**good, "keys": {"p256dh": "short", "auth": good["keys"]["auth"]}},
            {**good, "keys": {"p256dh": good["keys"]["p256dh"], "auth": "@@@"}},
        ]
        for bad in bad_cases:
            with self.subTest(bad=bad):
                self.assertEqual(self.call("PUT /me/push", {"subscription": bad}, user=self.bob)[0], 400)

    def test_every_supported_push_service(self):
        for n, host in enumerate(["fcm.googleapis.com", "web.push.apple.com",
                                  "updates.push.services.mozilla.com", "wns2-by3p.notify.windows.com"]):
            self.subscribe(self.bob, n, host)

    def test_turning_off_a_device(self):
        endpoint = self.subscribe(self.bob)
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        self.assertEqual(len(self.sent), 1)
        self.call("PUT /tub/setpoint", {"setpoint": "off"}, user=self.alice)
        status, _ = self.call("DELETE /me/push", {"endpoint": endpoint}, user=self.bob)
        self.assertEqual(status, 200)
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        self.assertEqual(len(self.sent), 1)

    def test_cannot_turn_off_someone_elses_device(self):
        endpoint = self.subscribe(self.bob)
        self.assertEqual(self.call("DELETE /me/push", {"endpoint": endpoint}, user=self.alice)[0], 200)
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        self.assertEqual(len(self.sent), 1)

    def test_limit_on_devices(self):
        for n in range(10):
            self.subscribe(self.bob, n)
        self.subscribe(self.bob, 3)  # the same device again is fine
        status, _ = self.call("PUT /me/push", {"subscription": browser_subscription(n=10)}, user=self.bob)
        self.assertEqual(status, 400)

    def test_removed_users_devices_are_forgotten(self):
        self.subscribe(self.bob)
        self.call("DELETE /users/{username}", user=self.alice, username=self.bob["username"])
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        self.assertEqual(self.sent, [])

    def test_gone_devices_are_forgotten(self):
        gone = self.subscribe(self.bob, 1)
        self.subscribe(self.bob, 2)
        self.gone.add(gone)
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        self.assertEqual(len(self.sent), 1)
        self.gone.clear()
        self.call("PUT /tub/setpoint", {"setpoint": "off"}, user=self.alice)
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        self.assertEqual(len(self.sent), 2)  # the gone one was not tried again

    def test_a_failing_device_does_not_stop_the_others(self):
        self.subscribe(self.bob, 1)
        self.subscribe(self.bob, 2)
        original = sys.modules["webpush"].send.side_effect

        def flaky(subscription, *args):
            if subscription["endpoint"].endswith("-1"):
                raise RuntimeError("push service answered 500")
            return original(subscription, *args)

        sys.modules["webpush"].send.side_effect = flaky
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        self.assertEqual(len(self.sent), 1)


class TestWhatIsSent(NotifyTestCase):

    def setUp(self):
        super().setUp()
        self.call("PUT /me", {"name": "Alice"}, user=self.alice)
        self.call("PUT /me", {"name": "Bob"}, user=self.bob)
        self.bob_phone = self.subscribe(self.bob, 1)
        self.alice_phone = self.subscribe(self.alice, 2)

    def to_bob(self):
        return [text for endpoint, text in self.sent if endpoint == self.bob_phone]

    def test_turning_on(self):
        self.report_temperature(96)
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        [text] = self.texts()  # not to Alice, who did it
        self.assertTrue(text.startswith("Alice turned the hot tub on: 104 °F, ready around "), text)
        self.assertEqual(self.to_bob(), [text])

    def test_turning_on_when_already_hot(self):
        self.report_temperature(104)
        self.call("PUT /tub/setpoint", {"setpoint": 102}, user=self.alice)
        self.assertEqual(self.texts(), ["Alice turned the hot tub on: 102 °F, ready now."])

    def test_turning_on_with_no_temperature_known(self):
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        self.assertEqual(self.texts(), ["Alice turned the hot tub on: 104 °F."])

    def test_someone_without_a_name_is_shown_by_email(self):
        self.call("PUT /me", {"name": ""}, user=self.alice)
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        self.assertEqual(self.texts(), ["alice@example.com turned the hot tub on: 104 °F."])

    def test_no_notification_for_a_new_temperature_or_turning_off(self):
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        self.sent.clear()
        self.call("PUT /tub/setpoint", {"setpoint": 106}, user=self.bob)
        self.call("PUT /tub/setpoint", {"setpoint": "off"}, user=self.bob)
        self.assertEqual(self.sent, [])

    def test_no_notification_from_the_panel_or_the_nightly_turn_off(self):
        self.report(tub={"heating_mode": "ready", "set_temperature": 104}, panel_change=True, desired_version=None)
        self.handler({"source": "hottub.schedule"}, None)
        self.assertEqual(self.sent, [])

    def test_setting_a_timer(self):
        with mock.patch.object(self.notify, "when", return_value="7:00 PM"):
            self.call("PUT /tub/timer", {"setpoint": 105, "ready_at": in_minutes(300)}, user=self.bob)
        self.assertEqual(self.texts(), ["Bob scheduled the hot tub: 105 °F by 7:00 PM."])
        self.assertEqual(self.to_bob(), [])

    def test_cancelling_a_timer(self):
        self.call("PUT /tub/timer", {"setpoint": 105, "ready_at": in_minutes(300)}, user=self.bob)
        self.sent.clear()
        with mock.patch.object(self.notify, "when", return_value="7:00 PM"):
            self.call("DELETE /tub/timer", user=self.alice)
        self.assertEqual(self.texts(), ["Alice cancelled the hot tub timer for 7:00 PM."])
        self.assertEqual(self.to_bob(), self.texts())

    def test_cancelling_when_there_is_no_timer(self):
        self.call("DELETE /tub/timer", user=self.alice)
        self.assertEqual(self.sent, [])

    def test_timer_starting(self):
        self.report_temperature(90)
        self.call("PUT /tub/timer", {"setpoint": 104, "ready_at": in_minutes(60)}, user=self.bob)
        self.sent.clear()
        with mock.patch.object(self.notify, "when", return_value="7:00 PM"):
            self.operator("GET /operator/desired")
            self.operator("GET /operator/desired")  # starts only once
        self.assertEqual(self.texts(), ["The hot tub is heating up for Bob: 104 °F by 7:00 PM."])
        self.assertEqual(self.to_bob(), [])  # Bob set it

    def test_heating_now_while_a_timer_waits_counts_as_turning_on(self):
        self.call("PUT /tub/timer", {"setpoint": 104, "ready_at": in_minutes(300)}, user=self.bob)
        self.sent.clear()
        self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        self.assertEqual(self.texts(), ["Alice turned the hot tub on: 104 °F."])

    def test_a_notification_failure_does_not_stop_the_change(self):
        with mock.patch.object(self.notify, "_invoke", side_effect=RuntimeError("lambda down")):
            self.assertEqual(self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)[0], 200)
        self.assertEqual(self.call("GET /tub", user=self.bob)[1]["setpoint"], "104")

    def test_nothing_is_queued_when_not_set_up(self):
        os.environ.pop("VAPID_PRIVATE_KEY")
        with mock.patch.object(self.notify, "_invoke") as invoke:
            self.call("PUT /tub/setpoint", {"setpoint": 104}, user=self.alice)
        invoke.assert_not_called()


class TestWhen(unittest.TestCase):

    def setUp(self):
        sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "function"))
        os.environ.setdefault("TABLE_NAME", "unused")
        os.environ.setdefault("AWS_DEFAULT_REGION", "us-west-2")
        import notify
        self.when = notify.when

    def test_today_tomorrow_and_later(self):
        now = datetime(2026, 12, 20, 20, 0, tzinfo=timezone.utc)                 # 12:00 PST
        self.assertEqual(self.when(datetime(2026, 12, 21, 3, 41, tzinfo=timezone.utc), now), "7:40 PM")
        self.assertEqual(self.when(datetime(2026, 12, 21, 9, 10, tzinfo=timezone.utc), now), "tomorrow at 1:10 AM")
        self.assertEqual(self.when(datetime(2026, 12, 22, 15, 0, tzinfo=timezone.utc), now), "Tuesday at 7:00 AM")

    def test_summer_time(self):
        now = datetime(2026, 7, 1, 16, 0, tzinfo=timezone.utc)                   # 9:00 PDT
        self.assertEqual(self.when(datetime(2026, 7, 2, 2, 0, tzinfo=timezone.utc), now), "7:00 PM")


class TestWebPush(unittest.TestCase):
    """The real encryption and signing, checked by decrypting what is sent."""

    def test_message_can_be_read_by_the_browser(self):
        sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "function"))
        import http_ece
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
        import webpush

        # The browser's side of a subscription.
        browser_key = ec.generate_private_key(ec.SECP256R1())
        auth = os.urandom(16)
        p256dh = browser_key.public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        subscription = {"endpoint": "https://fcm.googleapis.com/fcm/send/abc",
                        "keys": {"p256dh": b64(p256dh), "auth": b64(auth)}}
        private, public = webpush.generate_keys()

        captured = {}

        class Response:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        def fake_urlopen(request, timeout):
            captured["request"] = request
            return Response()

        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
            webpush.send(subscription, b'{"body": "hello"}', private, "mailto:test@example.com")

        request = captured["request"]
        headers = {k.lower(): v for k, v in request.header_items()}
        self.assertEqual(request.full_url, subscription["endpoint"])
        self.assertEqual(headers["content-encoding"], "aes128gcm")
        self.assertEqual(headers["ttl"], str(webpush.TTL_SECONDS))

        # The browser can decrypt it.
        plain = http_ece.decrypt(request.data, private_key=browser_key, auth_secret=auth, version="aes128gcm")
        self.assertEqual(plain, b'{"body": "hello"}')

        # The VAPID token is signed by our key, for this push service.
        scheme, params = headers["authorization"].split(" ", 1)
        self.assertEqual(scheme, "vapid")
        fields = dict(part.split("=", 1) for part in params.split(","))
        self.assertEqual(fields["k"], public)
        header, payload, signature = fields["t"].split(".")
        claims = json.loads(unb64(payload))
        self.assertEqual(claims["aud"], "https://fcm.googleapis.com")
        self.assertEqual(claims["sub"], "mailto:test@example.com")
        self.assertGreater(claims["exp"], time.time())
        raw = unb64(signature)
        der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
        key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64(public))
        key.verify(der, f"{header}.{payload}".encode(), ec.ECDSA(hashes.SHA256()))  # raises if wrong

    def test_gone_subscription(self):
        sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "function"))
        import io
        import urllib.error
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        import webpush

        key = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        subscription = {"endpoint": "https://web.push.apple.com/x",
                        "keys": {"p256dh": b64(key), "auth": b64(os.urandom(16))}}
        private, _ = webpush.generate_keys()
        for code, expected in ((410, webpush.Gone), (404, webpush.Gone), (500, RuntimeError)):
            error = urllib.error.HTTPError(subscription["endpoint"], code, "x", {}, io.BytesIO(b"no"))
            with self.subTest(code=code), mock.patch("urllib.request.urlopen", side_effect=error):
                with self.assertRaises(expected):
                    webpush.send(subscription, b"x", private, "mailto:a@b.c")


if __name__ == "__main__":
    unittest.main()
