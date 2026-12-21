import { useCallback, useEffect, useState } from "react";
import { getTub } from "./api";
import { aboutWhen, ago, secondsSince } from "./format";
import HeatControl from "./HeatControl";
import Thermometer from "./Thermometer";
import TubArt, { artState, isCold } from "./TubArt";
import { todaysAnimal } from "./animals";

const REFRESH_MS = 30_000;
const STALE_SECONDS = 30 * 60;

function setpointSentence(setpoint) {
  if (setpoint === null) return "The tub has not reported in yet.";
  if (setpoint === "off") return "The tub is at rest (off).";
  return `The tub is set to heat to or maintain ${setpoint} °F.`;
}

// "The tub is off until about 5:20 PM, then heats to 104 °F to be ready by
// 7:00 PM."
function timerSentence(timer, now) {
  const target = `${timer.setpoint} °F`;
  const ready = aboutWhen(timer.ready_at, now);
  if (!timer.starts_at) return `The tub will be at ${target} by ${ready}.`;
  if (Date.parse(timer.starts_at) <= now) {
    return `Heating starts in the next few minutes, to reach ${target} by ${ready}.`;
  }
  return `The tub is off until about ${aboutWhen(timer.starts_at, now)}, then heats to ${target} to be ready by ${ready}.`;
}

function changedBySentence(tub, now) {
  if (tub.timer) {
    const who = tub.timer.set_by || "someone";
    return tub.timer.set_at ? `The timer was set by ${who}, ${ago(tub.timer.set_at, now)}.` : `The timer was set by ${who}.`;
  }
  if (!tub.setpoint_changed_at) return null;
  const who = {
    ui: tub.setpoint_changed_by || "someone using this page",
    panel: "someone using the buttons on the tub itself",
    schedule: "the automatic turn-off at midnight",
    timer: tub.setpoint_changed_by ? `a timer ${tub.setpoint_changed_by} set` : "a timer",
  }[tub.setpoint_source];
  if (!who) return null;
  return `The last change was made by ${who}, ${ago(tub.setpoint_changed_at, now)}.`;
}

// "It should reach 104 °F at about 9:40 PM, at the rate it has been warming
// (about 3.5 °F an hour)."  The API works out the time; see api/estimate.py.
function readySentence(tub, now) {
  const estimate = tub.heating_estimate;
  if (!estimate) return null;
  const rate = `${Math.round(estimate.rate_per_hour * 2) / 2} °F an hour`;
  const basis = {
    this_heating: `at the rate it has been warming (about ${rate})`,
    past_week: `at this past week's heating rate (about ${rate})`,
    typical: `at a typical ${rate}`,
  }[estimate.based_on];
  const target = `${tub.setpoint} °F`;
  if (Date.parse(estimate.ready_at) - now < 5 * 60_000) {
    return `It should reach ${target} within a few minutes.`;
  }
  return `It should reach ${target} at about ${aboutWhen(estimate.ready_at, now)}${basis ? `, ${basis}` : ""}.`;
}

// What the tub is set to do, beside the big temperature, so neither the
// temperature nor the picture has to say it: "Off", "Heating to 104°",
// "Holding 104°", "Timer: 104° by 7:00 PM".
function settingLabel(tub, now) {
  let text;
  let kind = "";
  if (tub.timer) text = `Timer: ${tub.timer.setpoint}° by ${aboutWhen(tub.timer.ready_at, now)}`;
  else if (!tub.setpoint) return null;
  else if (tub.setpoint === "off") text = "Off";
  else if (tub.heating) {
    text = `Heating to ${tub.setpoint}°`;
    kind = " heating";
  } else text = `Holding ${tub.setpoint}°`;
  return <span className={`badge setting${kind}`}>{text}</span>;
}

// Why the readings might not be trustworthy, or null if all is well.
function warning(tub, now) {
  const operator = secondsSince(tub.operator_last_seen_at, now);
  const reached = secondsSince(tub.tub_last_seen_at, now);
  if (operator === null || operator > STALE_SECONDS) {
    return operator === null
      ? "The tub's controller has not connected yet."
      : `Warning: the tub's controller last connected ${ago(tub.operator_last_seen_at, now)}. Changes will not reach the tub until it reconnects.`;
  }
  if (reached === null || reached > STALE_SECONDS) {
    return reached === null
      ? "Warning: the controller has not been able to reach the tub."
      : `Warning: the last communication with the tub was ${ago(tub.tub_last_seen_at, now)}. Changes will not take effect until it can be reached.`;
  }
  return null;
}

// onTub, if given, is told the tub state whenever it changes (the history
// graph uses it to draw the forecast).
export default function TubPanel({ onTub }) {
  const [tub, setTub] = useState(null);
  useEffect(() => {
    if (onTub) onTub(tub);
  }, [tub, onTub]);
  const [error, setError] = useState(null);
  const [now, setNow] = useState(Date.now());

  const refresh = useCallback(async () => {
    try {
      setTub(await getTub());
      setError(null);
    } catch (e) {
      setError(e.message);
    }
    setNow(Date.now());
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    // Refresh straight away when someone comes back to the page.
    const onVisible = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  if (!tub) {
    return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Loading…</p>;
  }

  const temperature = tub.current_temperature;
  const problem = warning(tub, now);
  const changedBy = changedBySentence(tub, now);
  const ready = problem ? null : readySentence(tub, now);

  return (
    <>
      {problem && <p className="error" role="alert">{problem}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {/* The controls come first, so nobody has to scroll past the
          pictures to change the tub. */}
      <HeatControl tub={tub} now={now} onChanged={refresh} />

      <section className="tub-status">
        <div className="tub-status-row">
          <Thermometer
            value={temperature}
            setpoint={tub.setpoint && tub.setpoint !== "off" ? Number(tub.setpoint) : null}
            heating={Boolean(tub.heating)}
            frozen={isCold(tub)}
          />
          <TubArt state={artState(tub)} animal={todaysAnimal()} />
          <div>
            <p className="temperature">
              {temperature === null ? "—" : `${temperature}°F`}
              {settingLabel(tub, now)}
            </p>
            <ul className="status-lines">
              <li>
                {tub.temperature_measured_at
                  ? `The water temperature was last measured ${ago(tub.temperature_measured_at, now)}.`
                  : "The water temperature has not been measured yet."}
              </li>
              <li>{tub.timer ? timerSentence(tub.timer, now) : setpointSentence(tub.setpoint)}</li>
              {ready && <li>{ready}</li>}
              {changedBy && <li>{changedBy}</li>}
            </ul>
          </div>
        </div>
      </section>
    </>
  );
}
