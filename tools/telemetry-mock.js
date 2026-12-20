// A stand-in for Star Citizen's telemetry service, to develop and test live game data
// without the game. It speaks the same gRPC as the game (through telemetry.js's encoder)
// and streams a made-up ship at 20 frames a second.
//
//   node tools/telemetry-mock.js [--port 2943] [--passphrase mock]
//
// Point a dry-run server at it: in config.json set "telemetryPort": 2943 and
// "telemetryPassphrase": "mock", then `node server.js --dry-run --port 8790`.
// Type commands here (Enter after each) to change the ship, as if done in the game:
//   gear vtol lights doors lock power engines weapons shields esp gsafe limiter
//   scm nav     master mode          exit   leave / take the pilot seat
//   die         die and respawn on foot  auto   flip something every 3 s (on/off)
//   quit
"use strict";
const http2 = require("http2");
const readline = require("readline");
const { encode, grpcFrame, SERVICE } = require("../telemetry");

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : fallback; };
const PORT = Number(arg("--port", 2943));
const PASSPHRASE = arg("--passphrase", "mock");

const ship = {
  seated: true, gear: "DEPLOYED", vtol: "RETRACTED", lights: false, doors: "CLOSED", lock: "UNLOCKED", mode: "NAVIGATION",
  power: { powerplants: true, engines: true, weapons: false, coolers: true, life_support: true, gravity_generators: true, sensors: true, shield_generators: true, shield_emitters: true },
  esp: true, gsafe: true, limiter: false,
};
let sequence = 1;
let events = [];

// Gear and VTOL take a moment to move, like in the game.
function deploy(key) {
  const down = ship[key] === "RETRACTED" || ship[key] === "RETRACTING";
  ship[key] = down ? "DEPLOYING" : "RETRACTING";
  setTimeout(() => { if (ship[key] === (down ? "DEPLOYING" : "RETRACTING")) ship[key] = down ? "DEPLOYED" : "RETRACTED"; }, 1500);
}

const COMMANDS = {
  gear: () => deploy("gear"),
  vtol: () => deploy("vtol"),
  lights: () => { ship.lights = !ship.lights; },
  doors: () => { ship.doors = ship.doors === "OPENED" ? "CLOSED" : "OPENED"; },
  lock: () => { ship.lock = ship.lock === "LOCKED" ? "UNLOCKED" : "LOCKED"; },
  power: () => { ship.power.powerplants = !ship.power.powerplants; },
  engines: () => { ship.power.engines = !ship.power.engines; },
  weapons: () => { ship.power.weapons = !ship.power.weapons; },
  shields: () => { ship.power.shield_generators = !ship.power.shield_generators; },
  esp: () => { ship.esp = !ship.esp; },
  gsafe: () => { ship.gsafe = !ship.gsafe; },
  limiter: () => { ship.limiter = !ship.limiter; },
  scm: () => { ship.mode = "SCM"; },
  nav: () => { ship.mode = "NAVIGATION"; },
  exit: () => { ship.seated = !ship.seated; events.push({ type: ship.seated ? "ACTOR_ENTER_SEAT" : "ACTOR_LEAVE_SEAT" }); },
  die: () => {
    ship.seated = false;
    events.push({ type: "ACTOR_DEAD" });
    setTimeout(() => events.push({ type: "ACTOR_RESPAWN" }), 2000);
  },
};
const AUTO = ["gear", "lights", "doors", "scm", "weapons", "esp", "gear", "lights", "doors", "nav", "weapons", "esp"];
let auto = null;
COMMANDS.auto = () => {
  if (auto) { clearInterval(auto); auto = null; console.log("auto off"); return; }
  let i = 0;
  auto = setInterval(() => { const c = AUTO[i++ % AUTO.length]; COMMANDS[c](); console.log(`auto: ${c}`); }, 3000);
  console.log("auto on");
};

const on = (active) => ({ enabled: true, active });
function frame() {
  const t = Date.now();
  const f = {
    header: { sequence: sequence++, game_time_unix_ms: t },
    game: { state: "IN_GAME", menu_open: false, game_mode: "SC_Default" },
    actor: {
      vitals: { health: { current: 100, max: 100 }, oxygen: { current: 98, max: 100 }, heart_rate: 72, gravity: ship.seated ? 0 : 1, pressure: 1 },
      state: {
        locomotion: ship.seated ? "SEATED" : "ON_FOOT",
        crew_role: ship.seated ? "PILOT" : "UNSPECIFIED",
        seat_name: ship.seated ? "Pilot" : "",
        operator_mode: ship.seated ? "FLIGHT" : undefined,
        uec_balance: 125000,
        location: { hierarchy: [{ id: "Stanton", display_name: "Stanton" }, { id: "Hurston", display_name: "Hurston" }], armistice_zone: false },
      },
      environment: { external_temperature: 21, breathable_atmosphere: true },
    },
  };
  if (ship.seated) {
    const landed = ship.gear === "DEPLOYED";
    f.vehicle = {
      state: {
        name: "Mock Cutlass Black", class_name: "MOCK_Cutlass_Black", manufacturer: "Mock Industries", type: "SPACESHIP",
        lights_enabled: ship.lights,
        doors: { open_state: ship.doors, lock_state: ship.lock },
        flight: {
          state: { is_landed: landed, gear: ship.gear, vtol: ship.vtol },
          settings: {
            ifcs_coupled: on(true), ifcs_esp: on(ship.esp), ifcs_g_safe: on(ship.gsafe), ifcs_speed_limiter: on(ship.limiter),
            ifcs_proximity_assist: on(true), ifcs_core: on(true),
          },
          instruments: {
            speed: landed ? 0 : 150 + 50 * Math.sin(t / 2000), hydrogen_fuel: 0.82, quantum_fuel: 0.64,
            boost: { output: 0, reserves: 1 }, radar_altitude: landed ? 0 : 420, heading: (t / 100) % 360,
          },
        },
        power: ship.power,
        shields: { level: 0.9, faces: [1, 0.85, 0.9, 0.95] },
        health: 0.97,
        master_mode: { mode: ship.mode, spooled: true },
        quantum_travel: { state: "IDLE" },
      },
    };
  }
  if (events.length) { f.events = { events }; events = []; }
  return encode("TelemetryStreamResponse", f);
}

const server = http2.createServer();
server.on("stream", (stream, headers) => {
  const reply = (status, message) => stream.respond({ ":status": 200, "content-type": "application/grpc", "grpc-status": String(status), "grpc-message": encodeURIComponent(message) }, { endStream: true });
  if (headers[":path"] !== `${SERVICE}/TelemetryStream`) { reply(12, "only TelemetryStream is mocked"); return; }
  if (headers.authorization !== `Bearer ${PASSPHRASE}`) { console.log("client: wrong passphrase"); reply(16, "invalid passphrase"); return; }
  console.log("client connected");
  stream.respond({ ":status": 200, "content-type": "application/grpc" });
  const timer = setInterval(() => { if (!stream.destroyed) stream.write(grpcFrame(frame())); }, 50);
  stream.on("close", () => { clearInterval(timer); console.log("client disconnected"); });
  stream.on("error", () => {});
});
server.listen(PORT, "127.0.0.1", () => {
  console.log(`Mock Star Citizen telemetry on 127.0.0.1:${PORT}, passphrase "${PASSPHRASE}".`);
  console.log(`Commands: ${Object.keys(COMMANDS).join(" ")} quit`);
});

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const cmd = line.trim().toLowerCase();
  if (!cmd) return;
  if (cmd === "quit") process.exit(0);
  if (COMMANDS[cmd]) { COMMANDS[cmd](); if (cmd !== "auto") console.log(`${cmd}: done`); } else console.log(`Unknown command. Try: ${Object.keys(COMMANDS).join(" ")} quit`);
});
