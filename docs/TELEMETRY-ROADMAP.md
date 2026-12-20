# Tablet Deck X × Star Citizen SDK — features and roadmap

Status: in progress (phases 0–2 on `feat/sc-telemetry`). Based on a scan of `tablet-deck`
and `starcitizen-sdk` (schema `sc.game.telemetry.v1`, Alpha 5.0.0) and its Telemetry Viewer.

## 1. What each side brings

| | Tablet Deck X today | Star Citizen SDK |
|---|---|---|
| Input to game | `SendInput` scancodes via `native/keysender.cs`, only when the game is focused | `TriggerGameAction` gRPC: allowlisted game actions, hold ≤ 10 s, 200 ms repeat limit, opt-in (`server.game.telemetry.trigger.actions.enabled = 1`) |
| Output from game | none: toggle lights are *guessed* from presses (`buttonStates`, `server.js`) | `TelemetryStream` gRPC on `127.0.0.1:2942`, ~20 frames/s, Bearer passphrase |
| UI | canvas HUD renderer (`public/canvas.js`), editor, themes, i18n, voice | Telemetry Viewer widgets: gauges, segmented gauges, altitude tape, heading, annunciators, sparkline, event log |
| Formatting | n/a | `sc-field-catalog` (`fields.toml`): labels, units, limits, thresholds, enum text |

**The main gain:** the deck goes from a blind remote control to a two-way cockpit.
Button lights, readouts and pages can now follow the game's real state.

## 2. Recommended architecture

```
Star Citizen ──gRPC 127.0.0.1:2942──► server.js (telemetry.js) ──/ws (paired)──► tablets
```

- **Keep the game's gRPC port on loopback.** Do not set `grpc.client.server.external = 1`.
  The game service is unencrypted. Tablets get data through Tablet Deck X's existing
  paired WebSocket, so the passphrase never leaves the PC.
- **Decision: pure Node.** `telemetry.js` speaks gRPC over Node's built-in `http2`, with a
  small protobuf decoder driven by `telemetry-schema.js`, which
  `tools/make-telemetry-schema.js` generates from the SDK's `.proto` files (vendored in
  `vendor/sc-telemetry/` with the SDK licence). No runtime dependencies, no Rust in the
  build, and still a single exe. After a game patch: copy the new `.proto` files and rerun
  the generator.
  - Rejected: a Rust helper (`native/sc-bridge`) on the SDK crates. It would reuse the SDK's
    reconnect logic and catalog formatting, but adds Rust to the Windows release pipeline.
- **Bandwidth:** the server keeps the latest frame. It sends only the *bound* fields that
  changed, at about 10 Hz, to each tablet. Events (death, seat change, …) are sent at once.
- **Fallbacks:** without telemetry, the deck behaves exactly as today (guessed state, SendInput).

## 3. Feature list

### A. Real state for existing buttons (biggest win)
Replace guessed `buttonStates` with telemetry wherever a field exists. Add a `bind` key to `state`.

| Button group | Telemetry source |
|---|---|
| Landing gear / VTOL / transform | `flight.mechanical.{gear,vtol,transformation}` (incl. DEPLOYING/RETRACTING animation) |
| Power: ship, engines, weapons, shields, coolers, life support, … | `vehicle.power.*` |
| IFCS: coupled, ESP, G-safe, cruise, speed limiter, prox assist, … | `flight.settings.*` (`enabled` / `active`) |
| Master mode NAV / SCM / stealth (+ spool) | `vehicle.master_mode` |
| Exterior lights, doors open/locked | `vehicle.exterior_lights`, `vehicle.doors` |
| Gimbal lock, staggered fire, weapon preset | `weapons.settings.*` |
| Turret light amp, flight light amp | `turret.light_amp`, `flight.settings` |

### B. New display widgets (`public/canvas.js` renderer types)
Port the visual logic from Telemetry Viewer `src/dashboard/` and keep the HUD theme styling.

- `readout` (value + unit, threshold colours), `gauge`, `bar` (segmented), `tape` (altitude), `compass` (heading), `annunciator`, `sparkline`, `ticker` (event log), `pips` (countermeasures/weapons).
- All bound by catalog field id, for example `{ "type": "gauge", "field": "vehicle.fuel.hydrogen" }`.

### C. Panels and layouts built from the data
1. **Flight**: speed, altitude/radar altitude, vertical speed, heading, G-meter (current/max), boost reserve, atmosphere density.
2. **Ship status**: shield faces F/B/L/R + overall, hull, H₂/QT fuel, 10 annunciators (PWR WPN THR SHLD COOL QDRV RADR PROX HIT MISL).
3. **Quantum**: state (aligning/spooling/travelling/cooldown), spool and calibration %, destination, ETA, remaining distance.
4. **Combat**: weapons ready/total and powered, active preset, decoy/noise counts, lit HIT/MISL annunciators.
5. **Player**: health, O₂, hunger, thirst, body temp, heart rate, pressure, intoxication, ambient temp/radiation, breathable atmosphere.
6. **Location and law**: system, local location, jurisdiction, armistice zone, CrimeStat, UEC balance.
7. **Contract tracker**: title, giver, current objective, progress x/y, countdown to end time.
8. **Performance (optional)**: FPS, frame/GPU ms, ping, packet loss, server FPS, shard (needs `debug.displayinfo = 1`).
9. **Force feedback visual (niche)**: stick shaker and gunfire intensity. Useful for streamers.

### D. Context-aware deck (display only, allowed by the terms)
- **Automatic page switching** from `operator_mode` (flight/combat/mining/salvage/scanning/QT/turret), `locomotion` (on foot / EVA / seated) and `crew_role`. This maps directly to the existing layouts (`combat`, `mining-salvage`, `vulture`, `prospector`, on-foot panels).
- **`when` conditions on live data**: show QT controls only when a QT drive is present, or landing controls only near the ground (`radar_altitude`), and so on.
- **Vehicle profiles**: choose a layout by `vehicle.name` / `manufacturer` (for example, a Prospector opens `prospector.json`).
- **Game-state screens**: a "not in game" / loading / menu-open overlay (`GameFrame.state`, `menu_open`), and a death/downed banner from events.
- **Alerts**: flash or haptic (`navigator.vibrate` on Android) on major annunciators, low O₂, low fuel, HIT/MISL. These are display only, never an action.

### E. Official input path
- **`TriggerGameAction` backend**: a button can name `scAction` and the deck sends it through the SDK, not `SendInput`. This removes keybind syncing, works for allowlisted actions, and needs no `gameFocused()` workaround.
  Keep SendInput as the fallback for actions that are not on the allowlist.
- **Editor action picker**: fill a picker from `ListTriggerableActions` (with a holdable flag), so users choose real actions instead of typing keys.
- Respect the limits: one action per press, hold ≤ 10 s, ≥ 200 ms between repeats, no telemetry-triggered actions.

### F. Editor and launcher
- **Field browser** in the editor (from the catalog): drag a field onto the canvas to create a bound widget.
- **Live preview** with the SDK mock server, or a recorded capture replay (`sc-telemetry-mock` replays length-delimited captures).
- **Launcher**: telemetry status (connected / auth error / game not running), passphrase field (stored locally, never sent to tablets), and an "actions enabled" indicator.
- **Onboarding**: step-by-step instructions to enable *Options › Comms, FOIP, VR & Head Tracking › Game Telemetry*.

### G. Out of scope (not allowed by the terms or AGENTS.md)
Auto-actions driven by telemetry (for example, auto-gear below X m or auto-countermeasures on MISL), macros or sequences, sending telemetry off the PC/LAN, cross-player stats or leaderboards, and any use of CIG artwork or StarDeck icons.

## 4. Roadmap

| Phase | Goal | Deliverables | Size |
|---|---|---|---|
| **0. Groundwork** ✅ | Agree the rules | Update `AGENTS.md` (the SDK is an approved interface; loopback gRPC is an allowed network call). Add the SDK licence/notices and an "unofficial" statement. Pick the bridge approach (pure Node). | S |
| **1. Bridge MVP** ✅ | Data reaches tablets | `telemetry.js` (Node `http2` + generated decoder), reconnect and backoff. Passphrase in `config.json`. New WS messages `telemetry` (status), `tm` (field diffs) and `ev` (events). Mock game service for development. Build inlining. *Launcher status and passphrase field: still to do (C#, needs Windows).* | M |
| **2. Real toggle state** ✅ | Lights tell the truth | Built-in group → field map in `telemetry.js` (gear, VTOL, power, IFCS, lights, doors, locks), live-only master mode lights on SCM/NAV, `state.bind`/`is`/`guess` for custom groups. Taps don't change confirmed groups; guessed lights show dashed while live data is on and clear on respawn. *Gimbal lock and weapon presets: no buttons yet.* | M |
| **3. Display widgets** | Readouts | `readout`, `gauge`, `bar`, `annunciator`, `compass`, `tape`. Theme tokens, reduced-motion and translations (es/fr/de). | M |
| **4. Telemetry panels** | New HUD pages | Flight, Ship status, Quantum, Combat, Player, Location/Law, Contract panels in `hud.json` + phone generator. | M |
| **5. Context awareness** | The deck follows you | Auto-page by operator mode / locomotion / vehicle. Live `when` conditions. Game-state overlay. Alerts and haptics (settings toggles, off by default). | M |
| **6. Official actions** | Better input | `TriggerGameAction` backend with SendInput fallback. Editor action picker from `ListTriggerableActions`. | M |
| **7. Editor tooling** | Easy authoring | Field browser, drag-to-bind, mock/replay live preview. | M–L |
| **8. Polish** | Extras | Performance panel, event ticker, sparklines, force-feedback visual, schema-version check (warn when the game patch is newer than the bridge). | S–M |

Suggested order: 0 → 1 → 2 is the smallest change with the most value. Phases 3–4 are the
showcase. Phases 5–6 set it apart from other decks.

### Risks
- **Schema changes every patch.** Pin the SDK version, show the schema version, and keep a degraded mode.
- **RSI's own StarDeck** (the official Stream Deck plugin, referenced throughout the SDK) covers similar ground. Tablet Deck X's advantages are touch tablets/phones, a full-screen HUD, the editor and voice.
- **Decoder upkeep:** the schema is regenerated from the SDK's `.proto` files each patch; unknown fields are skipped, so an old build degrades instead of breaking.

## 5. Funding

**Decision:** Tablet Deck X stays completely free, with all features available to everyone. A donation link
will be added later. Under SDK terms §2, that link must:
- name the recipient;
- state that RSI neither collects nor endorses donations;
- give donors no benefits (no perks, early access or priority support).

**Public-release requirements:** use your own name and branding, and say "compatible with Star Citizen"
in plain text. Add: "This project is unofficial and independent. It is neither endorsed nor supported by
Roberts Space Industries or Cloud Imperium Games." Use no CIG artwork. Keep telemetry on the player's PC/LAN.
