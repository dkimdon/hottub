// The Help tab.  Kept short: the You tab explains notification set-up on
// each kind of device itself, at the moment it is needed.

export default function Help() {
  return (
    <div className="help">
      <h2>Help</h2>

      <div className="paper">
        <h3>Heating the tub</h3>
        <p>
          Tap a temperature under <strong>Heat to</strong>; tap <strong>Off</strong> to turn it off. The highlighted
          button is the current setting. The tub picks up a change within a couple of minutes. It heats about 4 °F
          an hour, and the Tub tab shows when it should be ready.
        </p>

        <h3>Scheduling for later</h3>
        <p>
          <strong>Schedule for later…</strong> lets you choose a temperature and when you want it ready. The tub
          stays off until it is time to start heating. Tapping a temperature or <strong>Off</strong> cancels the
          timer, and so does scheduling again; <strong>Cancel timer</strong> leaves the tub off.
        </p>

        <h3>Midnight</h3>
        <p>
          The tub turns itself off at midnight. If it is turned on between midnight and 1 AM, it is turned off again
          within a few minutes, and timers cannot be set for that hour.
        </p>

        <h3>The tub's own buttons</h3>
        <p>A change made at the tub replaces what was set here; the latest change wins.</p>

        <h3>The You tab</h3>
        <p>
          Set the name others see instead of your email address, and turn on notifications on this device. You will
          be told when someone else turns the tub on, or sets, starts or cancels a timer.
        </p>
      </div>
    </div>
  );
}
