// Names and notifications: the You tab, the name prompt, and admins naming
// people in the Users tab.

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as api from "./api";
import App from "./App";
import * as auth from "./auth";
import * as push from "./push";
import UsersPanel from "./UsersPanel";
import YouPanel from "./YouPanel";

vi.mock("./api");
vi.mock("./auth");
vi.mock("./push");

const KEY = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";

beforeEach(() => {
  push.pushSupport.mockReturnValue("ready");
  push.currentSubscription.mockResolvedValue(null);
  push.refresh.mockResolvedValue();
  push.platform.mockReturnValue("other");
  vi.stubGlobal("Notification", { permission: "default" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("YouPanel: name", () => {
  it("saves a name", async () => {
    api.setMyName.mockResolvedValue({ name: "Pat Smith" });
    const onName = vi.fn();
    render(<YouPanel me={{ email: "pat@example.com", name: "", push_public_key: KEY }} onName={onName} />);

    expect(screen.getByText(/Signed in as pat@example.com/)).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save.disabled).toBe(true); // nothing changed yet
    await userEvent.type(screen.getByLabelText("Name"), " Pat Smith ");
    await userEvent.click(save);

    expect(api.setMyName).toHaveBeenCalledWith(" Pat Smith ");
    expect(onName).toHaveBeenCalledWith("Pat Smith");
    expect((await screen.findByRole("status")).textContent).toMatch(/see you as Pat Smith/);
  });

  it("clears a name", async () => {
    api.setMyName.mockResolvedValue({ name: "" });
    render(<YouPanel me={{ email: "pat@example.com", name: "Pat", push_public_key: KEY }} onName={() => {}} />);
    await userEvent.clear(screen.getByLabelText("Name"));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/your email address/);
  });

  it("shows why a name was refused", async () => {
    api.setMyName.mockRejectedValue(new Error("'name' must be at most 40 characters"));
    render(<YouPanel me={{ email: "pat@example.com", name: "", push_public_key: KEY }} onName={() => {}} />);
    await userEvent.type(screen.getByLabelText("Name"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/at most 40/);
  });
});

describe("YouPanel: notifications", () => {
  const me = { email: "pat@example.com", name: "Pat", push_public_key: KEY };

  it("turns notifications on and off", async () => {
    push.turnOn.mockResolvedValue(true);
    push.turnOff.mockResolvedValue();
    render(<YouPanel me={me} onName={() => {}} />);

    const box = await screen.findByLabelText("Notify me on this device");
    await vi.waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(false);
    await userEvent.click(box);
    expect(push.turnOn).toHaveBeenCalledWith(KEY);
    expect(box.checked).toBe(true);

    await userEvent.click(box);
    expect(push.turnOff).toHaveBeenCalled();
    expect(box.checked).toBe(false);
    expect((await screen.findByRole("status")).textContent).toBe("Off for this device.");
  });

  it("ticks at once and says so while turning on is slow, then confirms", async () => {
    let finish;
    push.turnOn.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<YouPanel me={me} onName={() => {}} />);
    expect(push.prepare).toHaveBeenCalled(); // service worker started before the tap

    const box = await screen.findByLabelText("Notify me on this device");
    await vi.waitFor(() => expect(box.disabled).toBe(false));
    await userEvent.click(box);
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(true); // no second tap while it works
    expect(screen.getByRole("status").textContent).toBe("Turning on…");

    finish(true);
    await vi.waitFor(() => expect(screen.getByRole("status").textContent).toBe("On for this device."));
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(false);
  });

  it("unticks again when the person says no", async () => {
    push.turnOn.mockResolvedValue(false);
    render(<YouPanel me={me} onName={() => {}} />);
    const box = await screen.findByLabelText("Notify me on this device");
    await vi.waitFor(() => expect(box.disabled).toBe(false));
    await userEvent.click(box);
    await vi.waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(false);
  });

  it("unticks and explains when turning on fails", async () => {
    push.turnOn.mockRejectedValue(new Error("Registration failed - push service error"));
    render(<YouPanel me={me} onName={() => {}} />);
    const box = await screen.findByLabelText("Notify me on this device");
    await vi.waitFor(() => expect(box.disabled).toBe(false));
    await userEvent.click(box);
    expect((await screen.findByRole("alert")).textContent).toMatch(/push service error/);
    expect(box.checked).toBe(false);
  });

  it("shows notifications already on for this device", async () => {
    push.currentSubscription.mockResolvedValue({ endpoint: "https://fcm.googleapis.com/x" });
    vi.stubGlobal("Notification", { permission: "granted" });
    render(<YouPanel me={me} onName={() => {}} />);
    const box = await screen.findByLabelText("Notify me on this device");
    await vi.waitFor(() => expect(box.checked).toBe(true));
    expect(push.refresh).toHaveBeenCalled();
  });

  it("explains a refusal", async () => {
    push.turnOn.mockResolvedValue(false);
    render(<YouPanel me={me} onName={() => {}} />);
    const box = await screen.findByLabelText("Notify me on this device");
    await vi.waitFor(() => expect(box.disabled).toBe(false));
    push.pushSupport.mockReturnValue("blocked");
    await userEvent.click(box);
    expect(await screen.findByText(/Notifications are blocked/)).toBeTruthy();
  });

  it("gives Android steps when blocked, and notices when it is allowed", async () => {
    push.platform.mockReturnValue("android");
    push.pushSupport.mockReturnValue("blocked");
    render(<YouPanel me={me} onName={() => {}} />);
    expect(screen.getByText(/Apps → Chrome → Notifications/)).toBeTruthy();
    expect(screen.queryByLabelText("Notify me on this device")).toBeNull();

    // Allowed in the settings; the person comes back to the page.
    push.pushSupport.mockReturnValue("ready");
    window.dispatchEvent(new Event("focus"));
    expect(await screen.findByLabelText("Notify me on this device")).toBeTruthy();
    expect(screen.getByText(/possible spam/)).toBeTruthy();
  });

  it("gives iPhone steps when blocked", () => {
    push.platform.mockReturnValue("ios");
    push.pushSupport.mockReturnValue("blocked");
    render(<YouPanel me={me} onName={() => {}} />);
    expect(screen.getByText(/Allow Notifications/)).toBeTruthy();
  });

  it("does not show the spam tip off Android", async () => {
    render(<YouPanel me={me} onName={() => {}} />);
    await screen.findByLabelText("Notify me on this device");
    expect(screen.queryByText(/possible spam/)).toBeNull();
  });

  it("tells iPhone users to add the app to the Home Screen", () => {
    push.pushSupport.mockReturnValue("install");
    render(<YouPanel me={me} onName={() => {}} />);
    expect(screen.getByText(/Add to Home Screen/)).toBeTruthy();
    expect(screen.queryByLabelText("Notify me on this device")).toBeNull();
  });

  it("says when the browser cannot do it", () => {
    push.pushSupport.mockReturnValue("unsupported");
    render(<YouPanel me={me} onName={() => {}} />);
    expect(screen.getByText(/cannot show notifications/)).toBeTruthy();
  });

  it("says when notifications are not set up", () => {
    render(<YouPanel me={{ ...me, push_public_key: null }} onName={() => {}} />);
    expect(screen.getByText(/not available yet/)).toBeTruthy();
  });
});

describe("Name prompt on the Tub tab", () => {
  const config = { environment: "live", apiUrl: "https://api.example", userPoolId: "p", userPoolClientId: "c" };

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => config })));
    api.getTub.mockResolvedValue({
      setpoint: "off", current_temperature: 90, temperature_measured_at: new Date().toISOString(),
      operator_last_seen_at: new Date().toISOString(), tub_last_seen_at: new Date().toISOString(),
      allowed_setpoints: ["off", "104"], timer: null, heating_estimate: null,
    });
    auth.currentUser.mockResolvedValue({ username: "u", email: "me@example.com", isAdmin: false });
  });

  it("asks someone without a name, and leads to the You tab", async () => {
    api.getMe.mockResolvedValue({ email: "me@example.com", name: "", push_public_key: KEY });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Add my name" }));
    expect(await screen.findByRole("heading", { name: "You" })).toBeTruthy();
  });

  it("is not shown again after Not now", async () => {
    api.getMe.mockResolvedValue({ email: "me@example.com", name: "", push_public_key: KEY });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(screen.queryByText(/Add your name/)).toBeNull();
    cleanup();
    render(<App />);
    await screen.findByText("90°F");
    expect(screen.queryByText(/Add your name/)).toBeNull();
  });

  it("is not shown to someone with a name", async () => {
    api.getMe.mockResolvedValue({ email: "me@example.com", name: "Me", push_public_key: KEY });
    render(<App />);
    await screen.findByText("90°F");
    expect(screen.queryByText(/Add your name/)).toBeNull();
  });
});

describe("UsersPanel: names", () => {
  const me = { username: "u-me", email: "me@example.com", isAdmin: true };

  beforeEach(() => {
    api.listUsers.mockResolvedValue([
      { username: "u-me", email: "me@example.com", name: "", admin: true, status: "CONFIRMED" },
      { username: "u-pat", email: "pat@example.com", name: "Pat", admin: false, status: "CONFIRMED" },
    ]);
  });

  it("shows names, with the email beside them", async () => {
    render(<UsersPanel me={me} />);
    const pat = (await screen.findByText("Pat")).closest("li");
    expect(within(pat).getByText("pat@example.com")).toBeTruthy();
    expect(screen.getByText("me@example.com")).toBeTruthy(); // no name: the email
  });

  it("lets an admin set someone's name", async () => {
    api.setUserName.mockResolvedValue({});
    vi.spyOn(window, "prompt").mockReturnValue("Patricia");
    render(<UsersPanel me={me} />);
    const pat = (await screen.findByText("Pat")).closest("li");
    await userEvent.click(within(pat).getByText("Name…"));
    expect(api.setUserName).toHaveBeenCalledWith("u-pat", "Patricia");
    expect((await screen.findByRole("status")).textContent).toMatch(/now shown as Patricia/);
  });

  it("does nothing when the prompt is cancelled", async () => {
    vi.spyOn(window, "prompt").mockReturnValue(null);
    render(<UsersPanel me={me} />);
    await userEvent.click(within((await screen.findByText("Pat")).closest("li")).getByText("Name…"));
    expect(api.setUserName).not.toHaveBeenCalled();
  });
});
