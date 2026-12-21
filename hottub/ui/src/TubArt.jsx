// The picture in the status card, to the right of the thermometer, one per
// state, of today's animals (see animals.js), with a little animation on top:
// kettle steam and ripples while heating (ducklings only), bubbles when hot,
// nothing when off but still warm, snow when off and cold, floating z's while
// a timer waits.  The pictures are in public/ (ducklings) and
// public/<animal>/ (made by ../scripts/make_images.ps1); the animation is CSS
// and stops for people who ask their phone for reduced motion.

import { ANIMALS } from "./animals";
import { FlakeShape, TUB_FLAKES } from "./Snowflake";

const ART = {
  heating: ["tub-heating.webp", "A duckling pours a steaming kettle into the tub"],
  hot: ["tub-hot.webp", "Ducklings relaxing in a warm, bubbly wooden tub"],
  // Off, but the water is still warm.  An off tub cools slowly, so this is
  // common after a soak.
  warm: ["tub-warm.webp", "Ducklings wrapped in towels on the rim of a still, steaming tub"],
  off: ["tub-off.webp", "Ducklings in hats and scarves in a frozen tub with icicles"],
  waiting: ["tub-waiting.webp", "Ducklings asleep in the tub, an alarm clock on the rim"],
};

// Below this the water counts as cold: frozen ducklings and thermometer.
export const COLD_BELOW = 80;

// Is the water cold?  Uses the last reading, however old: at rest the tub
// can go hours without one.  Unknown temperature is not called cold.
export function isCold(tub) {
  const t = tub.current_temperature;
  return typeof t === "number" && t < COLD_BELOW;
}

// The picture shows what the tub is set to do and, when it is off, whether
// the water is still warm.  The thermometer beside it shows the temperature.
export function artState(tub) {
  if (tub.timer) return "waiting";
  if (!tub.setpoint || tub.setpoint === "off") return isCold(tub) ? "off" : "warm";
  return tub.heating ? "heating" : "hot";
}

const EFFECTS = {
  heating: (
    <>
      {[0, 1, 2].map((i) => (
        <span key={i} className="art-steam" style={{ "--i": i }} />
      ))}
      {[0, 1].map((i) => (
        <span key={`r${i}`} className="art-ripple" style={{ "--i": i }} />
      ))}
    </>
  ),
  hot: [0, 1, 2, 3, 4].map((i) => <span key={i} className="art-bubble" style={{ "--i": i }} />),
  // The picture's own steam is enough: still water, nothing moving.
  warm: null,
  // The same snowflakes as the frozen thermometer beside it.
  off: TUB_FLAKES.map(([across, size, kind, duration, delay]) => {
    const box = size * 2 + 4;
    return (
      <span
        key={across}
        className="art-snow"
        style={{ left: `${across * 100}%`, animationDuration: `${duration}s`, animationDelay: `${delay}s` }}
      >
        <svg className="snowflake" width={box} height={box} viewBox={`${-box / 2} ${-box / 2} ${box} ${box}`}>
          <FlakeShape kind={kind} size={size} />
        </svg>
      </span>
    );
  }),
  waiting: [0, 1, 2].map((i) => (
    <span key={i} className="art-z" style={{ "--i": i }}>
      z
    </span>
  )),
};

// The other animals' pictures, described the same way for each.
const OTHER_ALT = {
  heating: "with a steaming kettle pouring into the tub",
  hot: "in a warm, bubbly wooden tub",
  warm: "by a still, steaming tub, the heater off",
  off: "in a frozen tub with icicles",
  waiting: "asleep in the tub, an alarm clock on the rim",
};

export default function TubArt({ state, animal = ANIMALS[0] }) {
  const ducklings = animal.dir === "";
  const [file, duckAlt] = ART[state];
  const alt = ducklings ? duckAlt : `${animal.plural} ${OTHER_ALT[state]}`;
  // The kettle steam and ripples are placed for the ducklings' kettle; the
  // other animals' pictures draw their own steam.
  const effects = state === "heating" && !ducklings ? null : EFFECTS[state];
  return (
    <div className={`tub-art tub-art-${state}`} data-state={state} data-animal={animal.id}>
      <img
        key={`${animal.id}-${state}`}
        src={`/${animal.dir}${file}`}
        alt={alt}
        width="500"
        height="443"
        // A missing picture falls back to the ducklings'.
        onError={(e) => {
          if (!ducklings && !e.currentTarget.dataset.fallback) {
            e.currentTarget.dataset.fallback = "1";
            e.currentTarget.src = `/${file}`;
          }
        }}
      />
      <div className="art-effects" aria-hidden="true">
        {effects}
      </div>
    </div>
  );
}
