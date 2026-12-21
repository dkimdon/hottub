// The "You" tab: your name, and notifications on this device.

import { useEffect, useState } from "react";
import { setMyName } from "./api";
import { currentSubscription, platform, pushSupport, refresh, turnOff, turnOn } from "./push";

// me: what GET /me returned ({email, name, push_public_key});
// onName: told the new name after it is saved.
export default function YouPanel({ me, onName }) {
  return (
    <>
      <h2>You</h2>
      <NameForm me={me} onName={onName} />
      <Notifications publicKey={me.push_public_key} />
    </>
  );
}

function NameForm({ me, onName }) {
  const [name, setName] = useState(me.name || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = (await setMyName(name)).name;
      setName(saved);
      onName(saved);
      setNotice(saved ? `Saved. Others will see you as ${saved}.` : "Saved. Others will see your email address.");
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  }

  return (
    <form className="you-section paper" onSubmit={save}>
      <p className="hint">Signed in as {me.email}.</p>
      <h3>Your name</h3>
      <p className="hint">
        Shown instead of your email address: on the Tub and History tabs, and in notifications when you turn the
        tub on.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      <label>
        Name
        <input value={name} maxLength={40} autoComplete="name" onChange={(e) => setName(e.target.value)} />
      </label>
      <button className="primary" disabled={busy || name.trim() === (me.name || "")}>
        Save
      </button>
    </form>
  );
}

// How to unblock, for the device in hand.  This tab notices the change by
// itself when the person comes back to it.
function Blocked() {
  const steps = {
    android: (
      <ol>
        <li>
          In Android's <strong>Settings → Apps → Chrome → Notifications</strong>, make sure notifications are on.
          (If you use this app from a Home Screen icon: long-press the icon → <strong>App info → Notifications</strong>.)
        </li>
        <li>
          In Chrome, tap the icon to the left of the address bar → <strong>Permissions → Notifications</strong> →{" "}
          <strong>Allow</strong>. Or: Chrome's <strong>⋮ → Settings → Site settings → Notifications</strong>, find
          this site under Blocked, and allow it.
        </li>
      </ol>
    ),
    ios: (
      <p>
        In <strong>Settings → Notifications → CoHo Hot Tub</strong>, turn on <strong>Allow Notifications</strong>.
        If it is not listed, remove the app from your Home Screen, add it again from Safari, and try again.
      </p>
    ),
    other: (
      <p>
        Click the icon to the left of the address bar, set <strong>Notifications</strong> to{" "}
        <strong>Allow</strong>, and reload the page. Your computer's own settings may also need to allow
        notifications from your browser.
      </p>
    ),
  }[platform()];
  return (
    <>
      <p>Notifications are blocked for this app on this device. To get them:</p>
      {steps}
    </>
  );
}

function Notifications({ publicKey }) {
  const [support, setSupport] = useState(() => pushSupport());
  // null = still finding out
  const [on, setOn] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    // Check again whenever the person comes back: they may have just
    // allowed (or blocked) notifications in their settings.
    function check() {
      setSupport(pushSupport());
      currentSubscription()
        .then((subscription) => !cancelled && setOn(Boolean(subscription) && Notification.permission === "granted"))
        .catch(() => !cancelled && setOn(false));
    }
    check();
    refresh();
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    let status = null;
    navigator.permissions
      ?.query({ name: "notifications" })
      .then((s) => {
        if (cancelled) return;
        status = s;
        status.onchange = check;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
      if (status) status.onchange = null;
    };
  }, []);

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      if (on) {
        await turnOff();
        setOn(false);
      } else if (await turnOn(publicKey)) {
        setOn(true);
      } else {
        setSupport(pushSupport());
      }
    } catch (e) {
      setError(e.message || "Notifications could not be changed on this device.");
    }
    setBusy(false);
  }

  let body;
  if (!publicKey) {
    body = <p className="muted">Notifications are not available yet.</p>;
  } else if (support === "install") {
    body = (
      <p>
        On iPhone and iPad, notifications only work in the app on your Home Screen. In Safari, tap{" "}
        <strong>Share</strong>, then <strong>Add to Home Screen</strong>. Open CoHo Hot Tub from your Home Screen,
        sign in, and come back to this tab. (It needs iOS 16.4 or later.)
      </p>
    );
  } else if (support === "unsupported") {
    body = <p className="muted">This browser cannot show notifications.</p>;
  } else if (support === "blocked") {
    body = <Blocked />;
  } else {
    body = (
      <>
        {error && <p className="error" role="alert">{error}</p>}
        <label className="inline">
          <input type="checkbox" checked={Boolean(on)} disabled={busy || on === null} onChange={toggle} />
          Notify me on this device
        </label>
        {platform() === "android" && (
          <p className="hint">
            If Chrome hides a notification as "possible spam", tap <strong>Show notification</strong>, and then{" "}
            <strong>Always allow</strong>. (Not Unsubscribe: that blocks notifications again.)
          </p>
        )}
      </>
    );
  }

  return (
    <section className="you-section paper">
      <h3>Notifications</h3>
      <p className="hint">
        A notification when someone else turns the tub on or sets, starts or cancels a timer. Each phone or
        computer is turned on separately.
      </p>
      {body}
    </section>
  );
}
