import React, { useEffect, useMemo, useRef, useState } from "react";

// Red Sea Crisis — Single-File React Game
// Lightweight, turn-based command simulation designed for low-spec PCs.
// No external assets required. Tailwind for styling.
// Controls: Click buttons or press 1–9 to choose. Export transcript as .txt.

// ------------------------------
// Types & Utilities
// ------------------------------

type Ship = {
  name: string;
  hull: number; // 0–100
  vls: number; // VLS missiles remaining (SM-2/6 abstracted)
  role: "Carrier" | "Cruiser" | "Destroyer" | "Frigate" | "Destroyer (UK)";
};

type AirAsset = {
  name: string;
  type: "F/A-18" | "E-2D" | "EA-18G" | "MH-60R" | "Tanker";
  ready: boolean;
  fuel: number; // 0–100 for CAP elements
  missiles: number; // AMRAAM/Sidewinder abstraction
};

type Decision = {
  id: string;
  label: string;
  description: string;
  apply: (g: GameState) => GameState;
};

type EventLog = {
  turn: number;
  time: string;
  text: string; // plain narrative
  comms?: string; // transcript block
};

type GameState = {
  turn: number;
  dateISO: string; // timeline anchor (sticks to real timeframe)
  threatLevel: 1 | 2 | 3 | 4 | 5;
  ships: Ship[];
  air: AirAsset[];
  transcript: string[]; // lines to show as .txt style
  events: EventLog[];
  scenarioStep: number; // drives the branching tree
  gameOver: boolean;
  victory: boolean | null;
  shippingProtected: number; // score 0–100
  coalitionReady: boolean;
  whiteHouseAware: boolean;
  rngSeed: number;
};

function seededRandom(seed: number) {
  // Mulberry32 PRNG — deterministic per save
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(n: number, min = 0, max = 100) {
  return Math.max(min, Math.min(max, n));
}

function fmttime(dateISO: string) {
  const d = new Date(dateISO);
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// ------------------------------
// Initial State
// ------------------------------

const initialState: GameState = {
  turn: 1,
  dateISO: new Date("2024-01-12T17:30:00Z").toISOString(), // aligns with real timeline escalation
  threatLevel: 2,
  ships: [
    { name: "USS Dwight D. Eisenhower (CVN-69)", hull: 100, vls: 0, role: "Carrier" },
    { name: "USS Philippine Sea (CG-58)", hull: 100, vls: 88, role: "Cruiser" },
    { name: "USS Gravely (DDG-107)", hull: 100, vls: 64, role: "Destroyer" },
    { name: "USS Mason (DDG-87)", hull: 100, vls: 64, role: "Destroyer" },
  ],
  air: [
    { name: "Eagle Eye 01", type: "E-2D", ready: true, fuel: 100, missiles: 0 },
    { name: "Raven 1", type: "EA-18G", ready: true, fuel: 100, missiles: 0 },
    { name: "Viper CAP A", type: "F/A-18", ready: true, fuel: 100, missiles: 6 },
    { name: "Viper CAP B", type: "F/A-18", ready: true, fuel: 100, missiles: 6 },
    { name: "Tanker 01", type: "Tanker", ready: true, fuel: 100, missiles: 0 },
  ],
  transcript: [
    "[Ike-CIC]: Red Sea, south of Bab el-Mandeb. Operation Prosperity Guardian. You have command.",
    "[NAVCENT Bahrain]: ROE is defensive; protect commercial traffic; minimize collateral.",
  ],
  events: [],
  scenarioStep: 0,
  gameOver: false,
  victory: null,
  shippingProtected: 100,
  coalitionReady: false,
  whiteHouseAware: false,
  rngSeed: Math.floor(Math.random() * 1e9),
};

// ------------------------------
// Scenario Engine
// ------------------------------

function advanceTime(dateISO: string, minutes: number) {
  const d = new Date(dateISO);
  d.setMinutes(d.getMinutes() + minutes);
  return d.toISOString();
}

function addComms(g: GameState, comms: string[], narrative?: string) {
  const time = fmttime(g.dateISO);
  const block = comms.join("\n");
  const newEvent: EventLog = {
    turn: g.turn,
    time,
    text: narrative || "",
    comms: block,
  };
  return {
    ...g,
    transcript: [...g.transcript, ...comms],
    events: [...g.events, newEvent],
  } as GameState;
}

function mutateShip(
  g: GameState,
  name: string,
  change: Partial<Ship>
): GameState {
  const ships = g.ships.map((s) => (s.name === name ? { ...s, ...change } : s));
  return { ...g, ships };
}

function useRNG(g: GameState) {
  const rng = seededRandom(g.rngSeed + g.turn * 97);
  return rng();
}

function consumeVLS(g: GameState, which: string, count: number) {
  const ship = g.ships.find((s) => s.name.includes(which));
  if (!ship) return g;
  const newCount = clamp(ship.vls - count, 0, 999);
  return mutateShip(g, ship.name, { vls: newCount });
}

function damageShip(g: GameState, which: string, dmg: number) {
  const ship = g.ships.find((s) => s.name.includes(which));
  if (!ship) return g;
  const newHull = clamp(ship.hull - dmg, 0, 100);
  return mutateShip(g, ship.name, { hull: newHull });
}

function setThreat(g: GameState, level: GameState["threatLevel"]) {
  return { ...g, threatLevel: level };
}

function setAir(
  g: GameState,
  name: string,
  change: Partial<AirAsset>
): GameState {
  const air = g.air.map((a) => (a.name === name ? { ...a, ...change } : a));
  return { ...g, air };
}

function endTurn(g: GameState): GameState {
  return { ...g, turn: g.turn + 1, dateISO: advanceTime(g.dateISO, 9) };
}

// Scenario steps reflect real-world phases but allow branching outcomes.
function getDecisions(g: GameState): Decision[] {
  const r = (desc: string, apply: (g: GameState) => GameState, id: string) => ({
    id,
    label: id,
    description: desc,
    apply,
  });

  const rng = () => useRNG(g);

  // Game over conditions
  if (g.gameOver) return [];

  // Step 0: Initial drone contacts (January 12, 2024)
  if (g.scenarioStep === 0) {
    const comms = [
      "[Eagle Eye 01]: Multiple slow movers detected, bearing 175, 65 NM. Likely Shahed-136.",
      "[Gravely-TAO]: AEGIS ready. Recommend intercept.",
      "[Air Wing Ops]: CAP ready with AIM-120D. Awaiting orders.",
      "[NAVCENT Bahrain]: Defensive ROE affirmed.",
    ];
    return [
      r(
        "Vector CAP forward to visually ID and engage drones (preserve VLS; pilot risk).",
        (s) => {
          let g2 = addComms(s, comms, "Initial drone wave inbound.");
          const success = rng() > 0.1; // mostly successful
          if (success) {
            g2 = addComms(g2, [
              "[Viper CAP A]: Fox-3… splash one, splash two.",
              "[Viper CAP B]: Fox-3… splashes confirmed. Drones destroyed.",
            ]);
          } else {
            g2 = addComms(g2, [
              "[Viper CAP A]: One drone got through—request ship weapons!",
              "[Gravely-TAO]: Engaging with CIWS—drone neutralized." ,
            ]);
            g2 = damageShip(g2, "Gravely", 5);
          }
          g2 = setThreat(g2, 3);
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 1 };
        },
        "1"
      ),
      r(
        "Fire ship SM-2s immediately (expend VLS; safest).",
        (s) => {
          let g2 = addComms(s, comms);
          g2 = consumeVLS(g2, "Gravely", 4);
          g2 = addComms(g2, [
            "[Gravely-TAO]: SM-2 away—multiple splashes. No leakers.",
          ]);
          g2 = setThreat(g2, 3);
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 1 };
        },
        "2"
      ),
      r(
        "Hold fire; wait for E-2D confirmation + Growler jamming (risk delay).",
        (s) => {
          let g2 = addComms(s, comms);
          const leak = rng() < 0.3;
          if (leak) {
            g2 = addComms(g2, [
              "[Eagle Eye 01]: Hostile confirmed—too close!",
              "[Mason-TAO]: CIWS engaging…",
              "[Mason-TAO]: Drone impact near-miss; minor damage.",
            ]);
            g2 = damageShip(g2, "Mason", 7);
            g2 = setThreat(g2, 4);
          } else {
            g2 = addComms(g2, ["[Raven 1]: Jamming up. Drones confused; splashed by CAP."]);
          }
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 1 };
        },
        "3"
      ),
      r(
        "Share the load with French FREMM Languedoc (coalition intercept).",
        (s) => {
          let g2 = addComms(s, [
            ...comms,
            "[Languedoc-CIC]: Aster-15 away—drone hits confirmed.",
          ]);
          g2 = { ...g2, coalitionReady: true };
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 1 };
        },
        "4"
      ),
    ];
  }

  // Step 1: Cruise missiles inbound
  if (g.scenarioStep === 1) {
    const comms = [
      "[Eagle Eye 01]: New tracks: two fast movers, sea-skimming—likely ASCMs.",
      "[Mason-TAO]: Recommend SM-6 engagement.",
    ];
    return [
      r(
        "Authorize SM-6 from USS Mason (reliable kill).",
        (s) => {
          let g2 = addComms(s, comms, "Cruise missiles detected.");
          g2 = consumeVLS(g2, "Mason", 2);
          const leak = rng() < 0.05;
          if (leak) {
            g2 = addComms(g2, [
              "[Mason-TAO]: One leaker—Gravely engaging!",
              "[Gravely-TAO]: SM-2 away… splash. Threat neutralized.",
            ]);
            g2 = consumeVLS(g2, "Gravely", 1);
          } else {
            g2 = addComms(g2, [
              "[Mason-TAO]: Four splashes… correction—two splashes. Targets destroyed.",
            ]);
          }
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 2 };
        },
        "1"
      ),
      r(
        "Vector Hornets to try AMRAAM intercepts (save VLS; risk).",
        (s) => {
          let g2 = addComms(s, comms);
          const success = rng() > 0.4;
          if (success) {
            g2 = addComms(g2, [
              "[Viper CAP A]: Fox-3 at sea-skimmer… splash!",
              "[Viper CAP B]: Second bandit down."
            ]);
          } else {
            g2 = addComms(g2, [
              "[Viper CAP A]: Miss! Miss! Shipboard intercept now!",
              "[Philippine Sea-TAO]: SM-2 away… splash."
            ]);
            g2 = consumeVLS(g2, "Philippine Sea", 1);
            g2 = damageShip(g2, "Philippine Sea", rng() < 0.2 ? 10 : 0);
          }
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 2 };
        },
        "2"
      ),
      r(
        "Layered defense: Cruiser + Destroyers split targets.",
        (s) => {
          let g2 = addComms(s, comms);
          g2 = consumeVLS(g2, "Gravely", 1);
          g2 = consumeVLS(g2, "Mason", 1);
          g2 = addComms(g2, [
            "[Gravely-TAO]: SM-2 splash.",
            "[Mason-TAO]: SM-6 splash. No leakers."
          ]);
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 2 };
        },
        "3"
      ),
      r(
        "Launch Growlers to jam seekers; hold ship fire (high risk).",
        (s) => {
          let g2 = addComms(s, comms);
          const leak = rng() < 0.35;
          if (leak) {
            g2 = addComms(g2, [
              "[Raven 1]: Jamming up, but one missile burned through!",
              "[Mason-TAO]: CIWS engaging… partial hit.",
              "[Damage Ctrl – Mason]: Superficial damage; no casualties.",
            ]);
            g2 = damageShip(g2, "Mason", 12);
            g2 = setThreat(g2, 4);
          } else {
            g2 = addComms(g2, [
              "[Raven 1]: Jamming successful. Missiles splashed short by sea state.",
            ]);
          }
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 2 };
        },
        "4"
      ),
    ];
  }

  // Step 2: Sustained attacks; CAP fuel & drones
  if (g.scenarioStep === 2) {
    const comms = [
      "[Eagle Eye 01]: Mixed raid inbound—six drones, two ASCMs.",
      "[Air Boss]: Current CAP low fuel; launch cycle in 5 minutes.",
      "[NAVCENT]: Conserve VLS if possible.",
    ];
    return [
      r(
        "Authorize Gravely to kill ASCMs; launch fresh CAP for drones.",
        (s) => {
          let g2 = addComms(s, comms, "Coordinated raid.");
          g2 = consumeVLS(g2, "Gravely", 2);
          g2 = addComms(g2, [
            "[Gravely-TAO]: Two splashes. ASCMs down.",
            "[Air Boss]: Vipers airborne.",
            "[Vipers]: Drones splashed—sector clear.",
          ]);
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 3 };
        },
        "1"
      ),
      r(
        "Hold fire; rely on air wing entirely (save VLS; risky).",
        (s) => {
          let g2 = addComms(s, comms);
          const fail = rng() < 0.25;
          if (fail) {
            g2 = addComms(g2, [
              "[Viper Lead]: We’re late to the merge—shipboard CIWS firing!",
              "[Damage Ctrl – Gravely]: Near-miss damage, flooding contained.",
            ]);
            g2 = damageShip(g2, "Gravely", 10);
            g2 = setThreat(g2, 4);
          } else {
            g2 = addComms(g2, [
              "[Viper Lead]: Bandits down. No leakers.",
            ]);
          }
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 3 };
        },
        "2"
      ),
      r(
        "Split defense: Gravely one ASCM, Mason one ASCM; fighters kill drones.",
        (s) => {
          let g2 = addComms(s, comms);
          g2 = consumeVLS(g2, "Gravely", 1);
          g2 = consumeVLS(g2, "Mason", 1);
          g2 = addComms(g2, [
            "[Gravely-TAO]: Splash one.",
            "[Mason-TAO]: Splash two.",
            "[Vipers]: Drones neutralized.",
          ]);
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 3 };
        },
        "3"
      ),
      r(
        "Launch Growlers with CAP to jam and intercept (adds safety).",
        (s) => {
          let g2 = addComms(s, comms);
          g2 = addComms(g2, [
            "[Raven 1]: Jamming initiated. Picture is clean.",
            "[Vipers]: Clean kills across the board.",
          ]);
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 3 };
        },
        "4"
      ),
    ];
  }

  // Step 3: Ballistic missile threat and coalition grid
  if (g.scenarioStep === 3) {
    const comms = [
      "[Eagle Eye 01]: Ballistic launch prep detected inland Yemen.",
      "[CIC-Ike]: Align coalition grid with HMS Diamond and FS Languedoc.",
    ];
    return [
      r(
        "Form layered defense with HMS Diamond (UK) & FS Languedoc (FR).",
        (s) => {
          let g2 = addComms(s, comms, "Coalition posture set.");
          g2 = { ...g2, coalitionReady: true };
          const leak = rng() < 0.05;
          if (leak) {
            g2 = addComms(g2, [
              "[Diamond-CIC]: One target splashed; second leaker—Mason engaging…",
              "[Mason-TAO]: SM-6 splash. Sky clear.",
            ]);
            g2 = consumeVLS(g2, "Mason", 1);
          } else {
            g2 = addComms(g2, [
              "[Languedoc-CIC]: Aster-30 splash.",
              "[Mason-TAO]: SM-6 splash. No leakers.",
            ]);
            g2 = consumeVLS(g2, "Mason", 1);
          }
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 4, whiteHouseAware: true };
        },
        "1"
      ),
      r(
        "Hold solo and rely on AEGIS only (no coalition).",
        (s) => {
          let g2 = addComms(s, comms);
          g2 = consumeVLS(g2, "Mason", 2);
          g2 = addComms(g2, [
            "[Mason-TAO]: Two SM-6 splashes; sky is clear.",
          ]);
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 4, whiteHouseAware: true };
        },
        "2"
      ),
      r(
        "Reposition CSG north to widen intercept arcs (safer for ships, less coverage south).",
        (s) => {
          let g2 = addComms(s, comms);
          g2 = addComms(g2, [
            "[NAVCENT]: Southern lanes thinly covered—merchant traffic risk elevated.",
          ]);
          g2 = endTurn(g2);
          g2 = { ...g2, shippingProtected: clamp(g2.shippingProtected - 10, 0, 100) };
          return { ...g2, scenarioStep: 4, whiteHouseAware: true };
        },
        "3"
      ),
      r(
        "Launch Growlers to degrade Houthi targeting radars pre-emptively.",
        (s) => {
          let g2 = addComms(s, comms);
          const success = rng() > 0.2;
          if (success) {
            g2 = addComms(g2, [
              "[Raven 1]: Enemy search radars degraded; ballistic launches aborted.",
            ]);
          } else {
            g2 = addComms(g2, [
              "[Raven 1]: Jamming partial. Coalition intercept still required.",
              "[Diamond-CIC]: Sea Viper splash.",
            ]);
          }
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 4, whiteHouseAware: true };
        },
        "4"
      ),
    ];
  }

  // Step 4: Political decision — limited strikes
  if (g.scenarioStep === 4) {
    const comms = [
      "[White House – SitRoom]: The President authorizes limited, proportional strikes on launch sites. Avoid escalation.",
      "[CENTCOM]: Targets Bravo & Delta confirmed. Execute at discretion.",
    ];
    return [
      r(
        "Execute limited precision strikes (JDAM + SEAD).",
        (s) => {
          let g2 = addComms(s, comms, "Retaliatory strike authorized.");
          const success = rng() > 0.1;
          if (success) {
            g2 = addComms(g2, [
              "[Raven 1]: Jamming corridor established.",
              "[Viper Strike]: JDAM away… shack on Bravo. Shack on Delta. Package egressing.",
              "[CENTCOM]: Acknowledged. Expect propaganda response; tactical picture improved.",
            ]);
            g2 = { ...g2, shippingProtected: clamp(g2.shippingProtected + 10, 0, 100) };
          } else {
            g2 = addComms(g2, [
              "[Viper Strike]: One SAM pop-up—break!",
              "[Eagle Eye]: No hits on friendlies. One target only damaged; follow-up deferred by ROE.",
            ]);
            g2 = setThreat(g2, 4);
          }
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 5 };
        },
        "1"
      ),
      r(
        "Show-of-force flyover only (signal without strikes).",
        (s) => {
          let g2 = addComms(s, comms);
          g2 = addComms(g2, [
            "[Viper]: High-speed pass along coast. No ordnance expended.",
            "[Media]: Regional reactions mixed; deterrence uncertain.",
          ]);
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 5 };
        },
        "2"
      ),
      r(
        "Hold defensive posture; no strikes (minimize escalation).",
        (s) => {
          let g2 = addComms(s, comms);
          g2 = addComms(g2, [
            "[NAVCENT]: Defensive posture maintained. Houthi capability intact but deterred tonight.",
          ]);
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 5 };
        },
        "3"
      ),
      r(
        "Request expanded coalition patrols to distribute risk and presence.",
        (s) => {
          let g2 = addComms(s, comms);
          g2 = addComms(g2, [
            "[HMS Diamond]: On station to the east.",
            "[FS Languedoc]: Western lane covered.",
          ]);
          g2 = endTurn(g2);
          return { ...g2, scenarioStep: 5, coalitionReady: true };
        },
        "4"
      ),
    ];
  }

  // Step 5: End-state evaluation & epilogue
  if (g.scenarioStep === 5) {
    const result = () => {
      const shipsIntact = g.ships.every((s) => s.hull > 0);
      const vlsAll = g.ships.filter((s) => s.role !== "Carrier").reduce((a, b) => a + b.vls, 0);
      const highProtection = g.shippingProtected >= 90;
      if (shipsIntact && highProtection) return "Strategic Deterrence Achieved";
      if (!shipsIntact) return "Pyrrhic Defense";
      if (vlsAll < 10) return "Ammunition Depletion Risk";
      return "Fragile Stability";
    };

    return [
      r(
        "Debrief & End Scenario (score + transcript export).",
        (s) => {
          let g2 = addComms(s, [
            `[* Debrief *]: Outcome — ${result()}.` ,
            "[NAVCENT]: Merchant traffic resuming under escort. Coalition posture maintained.",
          ], "Debrief initiated.");
          g2 = { ...g2, gameOver: true, victory: true };
          return g2;
        },
        "1"
      ),
      r(
        "Continue Free Play (randomized raids; sandbox).",
        (s) => {
          // Loop back to step 2 with slightly altered seed and tougher raids
          const g2 = { ...s, scenarioStep: 2, threatLevel: clamp(s.threatLevel + 1, 1, 5), rngSeed: s.rngSeed + 1337 };
          return addComms(g2, [
            "[Eagle Eye 01]: New irregular contacts forming. Free Play engaged.",
          ], "Sandbox mode.");
        },
        "2"
      ),
    ];
  }

  return [];
}

// ------------------------------
// UI Components
// ------------------------------

function StatBadge({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex items-center gap-2 bg-zinc-900/40 border border-zinc-800 px-3 py-2 rounded-2xl">
      <span className="text-zinc-400 text-xs">{label}</span>
      <span className="font-semibold text-sm">{value}</span>
    </div>
  );
}

function VLSBar({ vls }: { vls: number }) {
  const pct = Math.min(100, Math.round((vls / 96) * 100));
  return (
    <div className="w-full bg-zinc-800 rounded-full h-2 overflow-hidden">
      <div className="h-2 bg-emerald-500" style={{ width: `${pct}%` }} />
    </div>
  );
}

function ShipCard({ ship }: { ship: Ship }) {
  const icon = ship.role === "Carrier" ? "🚢" : ship.role.includes("UK") ? "🇬🇧" : ship.role === "Frigate" ? "🇫🇷" : "🛳️";
  return (
    <div className="p-3 rounded-2xl bg-zinc-900/60 border border-zinc-800 shadow-sm">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-xl">{icon}</span>
          <div>
            <div className="text-sm font-semibold leading-tight">{ship.name}</div>
            <div className="text-xs text-zinc-400">{ship.role}</div>
          </div>
        </div>
        <div className="text-right">
          <div className="text-xs text-zinc-400">Hull</div>
          <div className="text-sm font-semibold">{ship.hull}%</div>
        </div>
      </div>
      {ship.role !== "Carrier" && (
        <div className="mt-2">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>VLS</span>
            <span>{ship.vls}</span>
          </div>
          <VLSBar vls={ship.vls} />
        </div>
      )}
    </div>
  );
}

function AirCard({ a }: { a: AirAsset }) {
  const icons: Record<AirAsset["type"], string> = {
    "F/A-18": "✈️",
    "E-2D": "🛩️",
    "EA-18G": "📡",
    "MH-60R": "🚁",
    "Tanker": "🛢️",
  };
  return (
    <div className="p-3 rounded-2xl bg-zinc-900/60 border border-zinc-800">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-xl">{icons[a.type]}</span>
          <div>
            <div className="text-sm font-semibold leading-tight">{a.name}</div>
            <div className="text-xs text-zinc-400">{a.type}</div>
          </div>
        </div>
        <div className="text-right text-xs text-zinc-400">
          <div>Fuel {a.fuel}%</div>
          {a.missiles > 0 && <div>Msls {a.missiles}</div>}
        </div>
      </div>
    </div>
  );
}

// ------------------------------
// Main Game Component
// ------------------------------

export default function RedSeaCrisisGame() {
  const [g, setG] = useState<GameState>(() => {
    const saved = localStorage.getItem("redsea.save");
    return saved ? (JSON.parse(saved) as GameState) : initialState;
  });

  const decisions = useMemo(() => getDecisions(g), [g]);
  const transcriptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    localStorage.setItem("redsea.save", JSON.stringify(g));
  }, [g]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const idx = parseInt(e.key, 10);
      if (!Number.isNaN(idx)) {
        const d = decisions.find((x) => parseInt(x.id, 10) === idx);
        if (d) {
          setG((cur) => d.apply(cur));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [decisions]);

  function applyDecision(d: Decision) {
    setG((cur) => d.apply(cur));
    setTimeout(() => transcriptRef.current?.scrollTo({ top: 1e9, behavior: "smooth" }), 50);
  }

  function resetGame() {
    localStorage.removeItem("redsea.save");
    setG({ ...initialState, rngSeed: Math.floor(Math.random() * 1e9) });
  }

  function exportTranscript() {
    const content = g.transcript.join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `RedSea_Comms_Turn${g.turn}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const score = useMemo(() => {
    const hull = Math.round(
      g.ships.reduce((a, s) => a + s.hull, 0) / g.ships.length
    );
    const vls = g.ships.filter((s) => s.role !== "Carrier").reduce((a, s) => a + s.vls, 0);
    const protect = g.shippingProtected;
    const tl = g.threatLevel;
    return { hull, vls, protect, tl };
  }, [g]);

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <div className="max-w-7xl mx-auto p-4 md:p-6">
        <header className="flex flex-col md:flex-row md:items-end md:justify-between gap-3 mb-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-extrabold tracking-tight">
              Red Sea Crisis — Carrier Command
            </h1>
            <p className="text-zinc-400 text-sm">
              Timeline anchored: Jan–Feb 2024 real escalation. Your choices branch outcomes while staying plausible.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <StatBadge label="Turn" value={g.turn} />
            <StatBadge label="Time" value={fmttime(g.dateISO)} />
            <StatBadge label="Threat" value={g.threatLevel} />
            <StatBadge label="Shipping" value={`${g.shippingProtected}%`} />
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Left: Force Status */}
          <div className="space-y-3">
            <div className="p-4 rounded-2xl bg-zinc-900/60 border border-zinc-800">
              <div className="text-sm font-semibold mb-2">Task Force</div>
              <div className="grid grid-cols-1 gap-2">
                {g.ships.map((s) => (
                  <ShipCard key={s.name} ship={s} />
                ))}
              </div>
            </div>
            <div className="p-4 rounded-2xl bg-zinc-900/60 border border-zinc-800">
              <div className="text-sm font-semibold mb-2">Air Wing</div>
              <div className="grid grid-cols-1 gap-2">
                {g.air.map((a) => (
                  <AirCard key={a.name} a={a} />
                ))}
              </div>
            </div>
          </div>

          {/* Center: Map / Narrative / Decisions */}
          <div className="space-y-3 lg:col-span-2">
            <div className="p-4 rounded-2xl bg-gradient-to-br from-zinc-900/80 to-zinc-900 border border-zinc-800">
              <div className="flex items-center justify-between">
                <div className="text-sm font-semibold">Operational Picture</div>
                <div className="flex gap-2">
                  <button onClick={exportTranscript} className="px-3 py-1.5 text-sm rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700">
                    Export comms .txt
                  </button>
                  <button onClick={resetGame} className="px-3 py-1.5 text-sm rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700">
                    New game
                  </button>
                </div>
              </div>
              <div className="mt-3 text-xs text-zinc-300">
                Red Sea (south of Bab el-Mandeb). Coalition options include FS <em>Languedoc</em> (FREMM) and HMS <em>Diamond</em> (Type 45).
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2">
                <div className="p-3 rounded-xl bg-zinc-950/40 border border-zinc-800">
                  <div className="text-[10px] uppercase text-zinc-400">Avg Hull</div>
                  <div className="text-lg font-bold">{score.hull}%</div>
                </div>
                <div className="p-3 rounded-xl bg-zinc-950/40 border border-zinc-800">
                  <div className="text-[10px] uppercase text-zinc-400">VLS Total</div>
                  <div className="text-lg font-bold">{score.vls}</div>
                </div>
                <div className="p-3 rounded-xl bg-zinc-950/40 border border-zinc-800">
                  <div className="text-[10px] uppercase text-zinc-400">Protection</div>
                  <div className="text-lg font-bold">{score.protect}%</div>
                </div>
              </div>
            </div>

            <div className="grid md:grid-cols-2 gap-3">
              <div className="p-4 rounded-2xl bg-zinc-900/60 border border-zinc-800">
                <div className="text-sm font-semibold mb-2">Situation Update</div>
                <div className="text-sm text-zinc-300 min-h-[80px]">
                  {g.events.length === 0 ? (
                    <p>Initial contact reports incoming from inland Yemen. Prepare to issue your first order.</p>
                  ) : (
                    <ul className="list-disc pl-5 space-y-1">
                      {g.events.slice(-4).map((e, i) => (
                        <li key={i}>
                          <span className="text-zinc-400">[{e.time}]</span> {e.text || "Event"}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-zinc-900/60 border border-zinc-800">
                <div className="text-sm font-semibold mb-2">Decisions (Press 1–9)</div>
                {decisions.length === 0 ? (
                  <div className="text-sm text-zinc-400">No actions available.</div>
                ) : (
                  <div className="grid grid-cols-1 gap-2">
                    {decisions.map((d) => (
                      <button
                        key={d.id}
                        onClick={() => applyDecision(d)}
                        className="text-left px-3 py-2 rounded-xl bg-emerald-700/20 hover:bg-emerald-700/30 border border-emerald-800"
                      >
                        <div className="text-xs text-emerald-300">Option {d.id}</div>
                        <div className="text-sm font-semibold">{d.description}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-zinc-950/60 border border-zinc-800">
              <div className="flex items-center justify-between mb-2">
                <div className="text-sm font-semibold">Radio/Comms Transcript (.txt style)</div>
                <div className="text-xs text-zinc-400">Auto-saves locally</div>
              </div>
              <textarea
                ref={transcriptRef}
                readOnly
                value={g.transcript.join("\n")}
                className="w-full h-64 md:h-72 font-mono text-xs bg-zinc-950/90 border border-zinc-800 rounded-xl p-3 outline-none"
              />
            </div>

            {g.gameOver && (
              <div className="p-4 rounded-2xl bg-emerald-900/20 border border-emerald-800">
                <div className="text-sm font-semibold">Scenario Complete</div>
                <div className="text-sm text-zinc-300 mt-1">
                  Mission outcome calculated. You can export the transcript or start a new run, or continue in Free Play from the decision menu before debrief.
                </div>
              </div>
            )}

            <footer className="text-[11px] text-zinc-500 text-center mt-2">
              Built as a single-file React game. Uses real platforms (CVN-69, CG-58, DDG-107, DDG-87, HMS Diamond, FS Languedoc) and plausible ROE.
            </footer>
          </div>
        </div>
      </div>
    </div>
  );
}
