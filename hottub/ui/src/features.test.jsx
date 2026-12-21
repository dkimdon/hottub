// Tests for the thermometer's setpoint marker and bubbles, the graph's
// forecast and stats, and the heat control's timer.

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as api from "./api";
import HistoryPanel from "./HistoryPanel";
import { timeChoices } from "./HeatControl";
import Thermometer from "./Thermometer";
import TubArt, { artState } from "./TubArt";
import { ANIMALS, animalDay, animalOn, arrived } from "./animals";
import TubPanel from "./TubPanel";

vi.mock("./api");
vi.mock("./auth");

afterEach(cleanup);

const minutesAgo = (n) => new Date(Date.now() - n * 60_000).toISOString();
const minutesAhead = (n) => new Date(Date.now() + n * 60_000).toISOString();

function tubState(overrides = {}) {
  return {
    setpoint: "104",
    setpoint_changed_at: minutesAgo(10),
    setpoint_changed_by: "pat@example.com",
    setpoint_source: "ui",
    current_temperature: 101,
    temperature_measured_at: minutesAgo(1),
    heating: true,
    tub_last_seen_at: minutesAgo(1),
    operator_last_seen_at: minutesAgo(1),
    allowed_setpoints: ["off", "102", "103", "104", "105", "106"],
    heating_estimate: null,
    timer: null,
    ...overrides,
  };
}

function history(overrides = {}) {
  return {
    hours: 24,
    from: minutesAgo(24 * 60),
    to: minutesAgo(0),
    stats: { heating_hours: 3.4, times_used: 2 },
    temperatures: [
      { at: minutesAgo(10), temperature: 98.5, heating: true },
      { at: minutesAgo(2), temperature: 101, heating: true },
    ],
    changes: [],
    ...overrides,
  };
}

describe("Thermometer", () => {
  it("marks the setpoint and bubbles while heating", () => {
    const { container } = render(<Thermometer value={101} setpoint={104} heating />);
    expect(screen.getByRole("img", { name: /101 degrees Fahrenheit, set to 104, heating/ })).toBeTruthy();
    expect(container.querySelector(".thermometer-target")).toBeTruthy();
    expect(container.querySelectorAll(".thermometer-bubble").length).toBe(8);
  });

  it("has no marker when off and no bubbles when not heating", () => {
    const { container } = render(<Thermometer value={90} setpoint={null} heating={false} />);
    expect(container.querySelector(".thermometer-target")).toBeNull();
    expect(container.querySelectorAll(".thermometer-bubble").length).toBe(0);
    expect(container.querySelector(".thermometer-icicle")).toBeNull();
  });

  it("is frozen when the water is cold", () => {
    const { container } = render(<Thermometer value={70} frozen />);
    expect(screen.getByRole("img", { name: /70 degrees Fahrenheit, cold/ })).toBeTruthy();
    expect(container.querySelector(".thermometer-snowcap")).toBeTruthy();
    expect(container.querySelectorAll(".thermometer-icicle").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".snowflake").length).toBeGreaterThan(0);
  });
});

describe("Graph forecast and stats", () => {
  const tub = tubState({
    heating_estimate: { ready_at: minutesAhead(45), rate_per_hour: 4, based_on: "typical" },
  });

  it("draws the forecast on the day view", async () => {
    api.getHistory.mockResolvedValue(history());
    const { container } = render(<HistoryPanel tub={tub} />);
    expect(await screen.findByRole("img", { name: /Expected to reach 104 degrees/ })).toBeTruthy();
    expect(container.querySelector(".chart-forecast")).toBeTruthy();
  });

  it("has no forecast without an estimate, or on longer periods", async () => {
    api.getHistory.mockResolvedValue(history());
    const { container, unmount } = render(<HistoryPanel tub={tubState()} />);
    await screen.findByRole("img");
    expect(container.querySelector(".chart-forecast")).toBeNull();
    unmount();

    api.getHistory.mockResolvedValue(history({ hours: 168, from: minutesAgo(168 * 60) }));
    const week = render(<HistoryPanel tub={tub} />);
    await userEvent.click(await screen.findByText("Week"));
    await screen.findByRole("img");
    expect(week.container.querySelector(".chart-forecast")).toBeNull();
  });

  it("shows heater time and use count", async () => {
    api.getHistory.mockResolvedValue(history());
    render(<HistoryPanel />);
    const stats = await screen.findByText(/Heater on for/);
    expect(stats.closest("p").textContent).toMatch(/Heater on for 3.4 hours in the last day/);
    expect(stats.closest("p").textContent).toMatch(/Set to a temperature 2 times/);
  });

  it("names timer changes", async () => {
    api.getHistory.mockResolvedValue(
      history({ changes: [{ at: minutesAgo(5), setpoint: "104", source: "timer", changed_by: "sam@example.com" }] })
    );
    const { container } = render(<HistoryPanel />);
    await screen.findByRole("img");
    const rows = within(container.querySelector("table.changes")).getAllByRole("row");
    expect(rows[1].textContent).toMatch(/timer set by sam@example.com/);
  });
});

describe("Heat control with a time", () => {
  it("offers half-hour times over the next day, skipping the midnight hour", () => {
    const now = new Date(2026, 10, 23, 18, 0).getTime();
    const choices = timeChoices(now);
    const first = new Date(choices[0][0]);
    expect([first.getHours(), first.getMinutes()]).toEqual([18, 30]);
    expect(choices.some(([iso]) => new Date(iso).getHours() === 0)).toBe(false);
    expect(choices.some(([, label]) => label.startsWith("tomorrow at"))).toBe(true);
    const last = new Date(choices[choices.length - 1][0]);
    expect(last.getTime() - now).toBeLessThanOrEqual(24 * 3600_000);
  });

  it("sets a timer, and shows the tub off until it starts", async () => {
    const choices = timeChoices(Date.now());
    const [readyAt] = choices[10];
    const timer = { setpoint: "105", ready_at: readyAt, set_by: "me@example.com", set_at: minutesAgo(0), starts_at: minutesAhead(90) };
    api.getTub.mockResolvedValueOnce(tubState()).mockResolvedValue(tubState({ setpoint: "off", heating: false, timer }));
    api.setTimer.mockResolvedValue({ timer });
    render(<TubPanel />);

    await userEvent.click(await screen.findByText("Schedule for later…"));
    await userEvent.selectOptions(screen.getByLabelText("Have it at"), "105");
    await userEvent.selectOptions(screen.getByLabelText("by"), readyAt);
    await userEvent.click(screen.getByText("Schedule"));

    expect(api.setTimer).toHaveBeenCalledWith(105, readyAt);
    expect(await screen.findByText(/The tub is off until about .*, then heats to 105 °F to be ready by/)).toBeTruthy();
    expect(screen.getByText(/The timer was set by me@example.com/)).toBeTruthy();
    // The form closes; while the timer waits no button is highlighted.
    expect(screen.queryByLabelText("by")).toBeNull();
    // While the timer waits, the schedule button is the highlighted one.
    const group = screen.getByRole("group", { name: "Heat to" });
    expect(within(group).queryAllByRole("button", { pressed: true })).toEqual([]);
    const scheduled = screen.getByRole("button", { name: /^Scheduled: 105° by / });
    expect(scheduled.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Cancel timer")).toBeTruthy();
  });

  it("starts the form from the timer, and can close it", async () => {
    const readyAt = minutesAhead(300);
    const timer = { setpoint: "106", ready_at: readyAt, set_by: "pat@example.com", set_at: minutesAgo(5), starts_at: minutesAhead(200) };
    api.getTub.mockResolvedValue(tubState({ setpoint: "off", heating: false, timer }));
    render(<TubPanel />);
    await userEvent.click(await screen.findByRole("button", { name: /^Scheduled: 106°/ }));
    expect(screen.getByLabelText("Have it at").value).toBe("106");
    expect(screen.getByLabelText("by").value).toBe(readyAt);
    await userEvent.click(screen.getByText("Never mind"));
    expect(screen.queryByLabelText("by")).toBeNull();
    expect(api.setTimer).not.toHaveBeenCalled();
  });

  it("cancels a timer", async () => {
    const timer = { setpoint: "104", ready_at: minutesAhead(300), set_by: "pat@example.com", set_at: minutesAgo(5), starts_at: minutesAhead(200) };
    api.getTub.mockResolvedValueOnce(tubState({ setpoint: "off", heating: false, timer })).mockResolvedValue(
      tubState({ setpoint: "off", heating: false })
    );
    api.cancelTimer.mockResolvedValue({ timer: null });
    render(<TubPanel />);

    expect(await screen.findByText(/The timer was set by pat@example.com, 5 minutes ago/)).toBeTruthy();
    await userEvent.click(screen.getByText("Cancel timer"));
    expect(api.cancelTimer).toHaveBeenCalled();
    expect(await screen.findByText("The tub is at rest (off).")).toBeTruthy();
  });

  it("shows the API's reason when a timer is refused", async () => {
    api.getTub.mockResolvedValue(tubState());
    api.setTimer.mockRejectedValue(new Error("Choose a time at least 10 minutes from now"));
    render(<TubPanel />);
    await userEvent.click(await screen.findByText("Schedule for later…"));
    await userEvent.click(screen.getByText("Schedule"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/at least 10 minutes/);
  });

  it("says when a timer started the heating", async () => {
    api.getTub.mockResolvedValue(tubState({ setpoint_source: "timer", setpoint_changed_by: "sam@example.com" }));
    render(<TubPanel />);
    expect(await screen.findByText(/made by a timer sam@example.com set/)).toBeTruthy();
  });
});

describe("Duckling picture", () => {
  it("matches the tub's state", () => {
    const base = { setpoint: "104", heating: true, timer: null };
    expect(artState(base)).toBe("heating");
    expect(artState({ ...base, heating: false })).toBe("hot");
    // Off: frozen only when the water is cold (below 80 °F), by the last reading.
    expect(artState({ ...base, setpoint: "off", heating: false, current_temperature: 106 })).toBe("warm");
    expect(artState({ ...base, setpoint: "off", heating: false, current_temperature: 80 })).toBe("warm");
    expect(artState({ ...base, setpoint: "off", heating: false, current_temperature: 79.5 })).toBe("off");
    expect(artState({ ...base, setpoint: "off", current_temperature: null })).toBe("warm");
    expect(artState({ ...base, setpoint: null, current_temperature: 60 })).toBe("off");
    expect(artState({ ...base, setpoint: "off", timer: { setpoint: "104" } })).toBe("waiting");
  });

  it("describes the picture and hides the animation from screen readers", () => {
    const { container } = render(<TubArt state="off" />);
    expect(screen.getByRole("img", { name: /frozen tub/ }).getAttribute("src")).toBe("/tub-off.webp");
    expect(container.querySelector(".art-effects").getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelectorAll(".art-snow").length).toBe(10);
  });

  it("shows another animal's picture from its folder, without the ducklings' kettle steam", () => {
    const penguins = ANIMALS.find((a) => a.id === "penguins");
    const { container } = render(<TubArt state="heating" animal={penguins} />);
    expect(screen.getByRole("img", { name: /Penguin chicks with a steaming kettle/ }).getAttribute("src")).toBe(
      "/penguins/tub-heating.webp",
    );
    expect(container.querySelectorAll(".art-steam").length).toBe(0);
  });
});

describe("Today's animals", () => {
  const ids = (list) => list.map((a) => a.id);
  const at = (y, m, d, h, min = 0) => new Date(y, m - 1, d, h, min);

  it("change at 3 AM, not midnight", () => {
    expect(animalDay(at(2027, 3, 9, 2, 59))).toBe(animalDay(at(2027, 3, 8, 12)));
    expect(animalDay(at(2027, 3, 9, 3, 0))).toBe(animalDay(at(2027, 3, 8, 12)) + 1);
  });

  it("are the same for everyone, and never the same two days running", () => {
    const start = animalDay(at(2027, 1, 1, 12));
    for (let day = start; day < start + 400; day++) {
      expect(animalOn(day)).toBe(animalOn(day));
      expect(animalOn(day + 1)).not.toBe(animalOn(day));
    }
  });

  it("give every animal an equal share once all have arrived", () => {
    const counts = {};
    const start = animalDay(at(2027, 1, 1, 12));
    for (let day = start; day < start + 7000; day++) counts[animalOn(day).id] = (counts[animalOn(day).id] || 0) + 1;
    expect(Object.keys(counts).length).toBe(7);
    for (const n of Object.values(counts)) expect(Math.abs(n - 1000)).toBeLessThan(120);
  });

  it("arrive one a week, penguins last", () => {
    const first = animalDay(at(2027, 1, 4, 12));
    expect(ids(arrived(first - 1, "2027-01-04"))).toEqual(["ducklings"]);
    expect(ids(arrived(first, "2027-01-04"))).toEqual(["ducklings", "puppies"]);
    expect(ids(arrived(first + 6, "2027-01-04"))).toEqual(["ducklings", "puppies"]);
    expect(ids(arrived(first + 7, "2027-01-04"))).toEqual(["ducklings", "puppies", "kittens"]);
    expect(arrived(first + 34, "2027-01-04").length).toBe(6);
    expect(ids(arrived(first + 35, "2027-01-04")).at(-1)).toBe("penguins");
    // Only arrived animals are drawn, and the first week alternates the two.
    for (let day = first; day < first + 35; day++) expect(animalOn(day, "2027-01-04").id).not.toBe("penguins");
    expect(ids([0, 1, 2, 3].map((i) => animalOn(first + i, "2027-01-04")))).toEqual(
      ids([0, 1, 2, 3].map((i) => (i % 2 ? animalOn(first + 1, "2027-01-04") : animalOn(first, "2027-01-04")))),
    );
  });
});
