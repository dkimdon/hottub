import { useEffect, useState } from "react";
import { configureApi, getMe } from "./api";
import { configureAuth, currentUser, signOut } from "./auth";
import Help from "./Help";
import HistoryPanel from "./HistoryPanel";
import SignIn from "./SignIn";
import TubFooter from "./TubFooter";
import TubPanel from "./TubPanel";
import UsersPanel from "./UsersPanel";
import YouPanel from "./YouPanel";

// Asked once per device: someone who taps "Not now" is not asked again here.
const NAME_PROMPT_DISMISSED = "hottub.namePromptDismissed";

function NamePrompt({ onAdd }) {
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(NAME_PROMPT_DISMISSED) === "1");
  if (dismissed) return null;
  return (
    <aside className="card wooden name-prompt" role="note">
      <p>Add your name, so others see who turned the tub on instead of your email address.</p>
      <div className="name-prompt-actions">
        <button className="primary" onClick={onAdd}>Add my name</button>
        <button
          onClick={() => {
            localStorage.setItem(NAME_PROMPT_DISMISSED, "1");
            setDismissed(true);
          }}
        >
          Not now
        </button>
      </div>
    </aside>
  );
}

// config.json is written at deploy time and says which backend to use, so
// the same build works for both the test and live environments.
async function loadConfig() {
  const response = await fetch("/config.json", { cache: "no-store" });
  if (!response.ok) throw new Error("config.json is missing");
  return response.json();
}

export default function App() {
  // undefined = still starting up, null = signed out
  const [user, setUser] = useState(undefined);
  const [config, setConfig] = useState(null);
  const [startupError, setStartupError] = useState(null);
  const [page, setPage] = useState("tub");
  // The tub panel's latest state, for the history graph's forecast (seen
  // once the Tub tab has loaded, which it does first).
  const [tub, setTub] = useState(null);
  // GET /me: name and notification key; null until loaded.
  const [me, setMe] = useState(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    getMe()
      .then((loaded) => !cancelled && setMe(loaded))
      .catch(() => {}); // the You tab says it is loading; nothing else needs it
    return () => {
      cancelled = true;
    };
  }, [user]);

  useEffect(() => {
    let cancelled = false;
    loadConfig()
      .then(async (loaded) => {
        configureAuth(loaded);
        configureApi(loaded, { sessionExpired: () => setUser(null) });
        const signedIn = await currentUser({ forceRefresh: true });
        if (!cancelled) {
          setConfig(loaded);
          setUser(signedIn);
        }
      })
      .catch(() => {
        if (!cancelled) setStartupError("The app could not start. Please try again later.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (startupError) return <main className="card wooden"><p className="error">{startupError}</p></main>;
  if (user === undefined) return <main className="card wooden"><p className="muted">Loading…</p></main>;
  if (user === null) return <SignIn onSignedIn={async () => setUser(await currentUser())} />;

  const current = page === "users" && !user.isAdmin ? "tub" : page;
  const tabs = [
    ["tub", "Tub"],
    ["history", "History"],
    ["help", "Help"],
    ["you", "You"],
    ...(user.isAdmin ? [["users", "Users"]] : []),
  ];
  async function leave() {
    await signOut();
    setUser(null);
    setMe(null);
    setPage("tub");
  }

  return (
    <>
      <nav className="tabs" aria-label="Sections">
        {tabs.map(([id, label]) => (
          <button key={id} aria-current={current === id ? "page" : undefined} onClick={() => setPage(id)}>
            {label}
          </button>
        ))}
        {config.environment !== "live" && <span className="badge">{config.environment}</span>}
      </nav>

      {current === "tub" && (
        <>
          {me && !me.name && <NamePrompt onAdd={() => setPage("you")} />}
          <main className="card wooden">
            <TubPanel onTub={setTub} />
          </main>
          <TubFooter onSignOut={leave} />
        </>
      )}
      {current === "history" && (
        <main className="card wooden">
          <HistoryPanel tub={tub} />
        </main>
      )}
      {current === "help" && (
        <main className="card wooden">
          <Help />
        </main>
      )}
      {current === "you" && (
        <main className="card wooden">
          {me ? (
            <YouPanel me={me} onName={(name) => setMe({ ...me, name })} />
          ) : (
            <p className="muted">Loading…</p>
          )}
        </main>
      )}
      {current === "users" && (
        <main className="card wooden">
          <UsersPanel me={user} />
        </main>
      )}
    </>
  );
}
