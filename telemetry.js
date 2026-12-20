// Live game data from Star Citizen's own telemetry service (the Star Citizen SDK's
// GameTelemetryService, schema sc.game.telemetry.v1), with Node's built-in HTTP/2 only.
//
// The game serves gRPC on 127.0.0.1:2942 while Options > Comms, FOIP, VR & Head Tracking >
// Game Telemetry is on, and every call carries "authorization: Bearer <passphrase>".
// This file only reads the TelemetryStream: it never calls TriggerGameAction, so nothing
// here can press anything in the game. The schema tables come from telemetry-schema.js,
// generated from the SDK's .proto files (see vendor/sc-telemetry/README.md).
"use strict";
const http2 = require("http2");
const { EventEmitter } = require("events");
const SCHEMA = require("./telemetry-schema");

const SERVICE = `/${SCHEMA.package}.GameTelemetryService`;
const MAX_MESSAGE = 1 << 20; // frames are a few KB; anything this big is broken

// ---------- protobuf wire format ----------

const VARINT = new Set(["int32", "int64", "uint32", "uint64", "bool"]);
const FIXED32 = new Set(["float", "fixed32", "sfixed32"]);
const FIXED64 = new Set(["double", "fixed64", "sfixed64"]);
const wireType = (type) => (VARINT.has(type) || type.startsWith("enum:") ? 0 : FIXED64.has(type) ? 1 : FIXED32.has(type) ? 5 : 2);
// Small value messages that read as all-defaults when left out, like proto3 getters do: a
// settings block without ifcs_speed_limiter means it's off. Other messages keep "not sent"
// (a frame without "vehicle" means you're not in one).
const VALUE_MESSAGES = new Set(["Availability", "Gauge"]);

// Up to 7 bytes fit a Number exactly; longer ones (negative ints, huge uint64) go through BigInt.
function readVarint(r) {
  const start = r.pos;
  let x = 0, mul = 1, b;
  do {
    if (r.pos >= r.end || r.pos - start >= 10) throw new Error("bad varint");
    b = r.buf[r.pos++];
    x += (b & 0x7f) * mul;
    mul *= 128;
  } while (b & 0x80);
  if (r.pos - start <= 7) return x;
  let big = 0n;
  for (let i = r.pos - 1; i >= start; i--) big = (big << 7n) | BigInt(r.buf[i] & 0x7f);
  return BigInt.asUintN(64, big);
}

function scalarDefault(type) {
  if (type === "bool") return false;
  if (type === "string") return "";
  if (type === "bytes") return Buffer.alloc(0);
  if (type.startsWith("enum:")) return enumName(type, 0);
  return 0;
}

function enumName(type, n) {
  const names = SCHEMA.enums[type.slice(5)];
  return names && names[n] !== undefined ? names[n] : n;
}

function readScalar(r, type) {
  const { buf } = r;
  let v;
  switch (type) {
    case "float": v = +buf.readFloatLE(r.pos).toPrecision(7); r.pos += 4; return v; // float32 without the noise digits
    case "fixed32": v = buf.readUInt32LE(r.pos); r.pos += 4; return v;
    case "sfixed32": v = buf.readInt32LE(r.pos); r.pos += 4; return v;
    case "double": v = buf.readDoubleLE(r.pos); r.pos += 8; return v;
    case "fixed64": v = Number(buf.readBigUInt64LE(r.pos)); r.pos += 8; return v;
    case "sfixed64": v = Number(buf.readBigInt64LE(r.pos)); r.pos += 8; return v;
  }
  v = readVarint(r);
  const big = typeof v === "bigint";
  if (type === "bool") return big ? v !== 0n : v !== 0;
  if (type === "int32") return big ? Number(BigInt.asIntN(32, v)) : v | 0;
  if (type === "int64") return big ? Number(BigInt.asIntN(64, v)) : v;
  if (type === "uint32") return big ? Number(BigInt.asUintN(32, v)) : v >>> 0;
  if (type.startsWith("enum:")) return enumName(type, big ? Number(BigInt.asIntN(32, v)) : v | 0);
  return Number(v); // uint64
}

function skipField(r, wire) {
  if (wire === 0) readVarint(r);
  else if (wire === 1) r.pos += 8;
  else if (wire === 5) r.pos += 4;
  else if (wire === 2) r.pos += readVarint(r);
  else throw new Error(`unsupported wire type ${wire}`);
  if (r.pos > r.end) throw new Error("truncated field");
}

// Decodes a message into a plain object with the .proto field names. Like proto3, missing
// plain fields get their default (0, false, "", the enum's 0 name) and missing repeated
// fields []; missing optional and message fields stay undefined, so "not sent" is visible.
// Unknown fields are skipped, so a newer game still works with this schema.
function decode(type, buf, start = 0, end = buf.length) {
  const fields = SCHEMA.messages[type];
  if (!fields) throw new Error(`unknown message ${type}`);
  const out = {};
  const r = { buf, pos: start, end };
  while (r.pos < end) {
    const key = readVarint(r);
    const number = Math.floor(Number(key) / 8), wire = Number(key) & 7;
    const f = fields[number];
    if (!f) { skipField(r, wire); continue; }
    const [name, ftype, label] = f;
    if (wire === 2 && wireType(ftype) !== 2) {
      // A packed repeated scalar.
      const len = readVarint(r), stop = r.pos + len;
      if (stop > end) throw new Error("truncated field");
      const list = out[name] || (out[name] = []);
      const sub = { buf, pos: r.pos, end: stop };
      while (sub.pos < stop) list.push(readScalar(sub, ftype));
      r.pos = stop;
      continue;
    }
    if (wire !== wireType(ftype)) { skipField(r, wire); continue; }
    let value;
    if (wire === 2) {
      const len = readVarint(r), stop = r.pos + len;
      if (stop > end) throw new Error("truncated field");
      value = SCHEMA.messages[ftype] ? decode(ftype, buf, r.pos, stop)
        : ftype === "string" ? buf.toString("utf8", r.pos, stop) : Buffer.from(buf.subarray(r.pos, stop));
      r.pos = stop;
    } else {
      value = readScalar(r, ftype);
      if (r.pos > end) throw new Error("truncated field");
    }
    if (label === "repeated") (out[name] || (out[name] = [])).push(value);
    else out[name] = value;
  }
  for (const [name, ftype, label] of Object.values(fields)) {
    if (out[name] !== undefined) continue;
    if (label === "repeated") out[name] = [];
    else if (label === "" && VALUE_MESSAGES.has(ftype)) out[name] = decode(ftype, Buffer.alloc(0));
    else if (label !== "optional" && !SCHEMA.messages[ftype]) out[name] = scalarDefault(ftype);
  }
  return out;
}

function writeVarint(bytes, v) {
  let big = BigInt.asUintN(64, BigInt(v));
  do {
    let b = Number(big & 0x7fn);
    big >>= 7n;
    if (big) b |= 0x80;
    bytes.push(b);
  } while (big);
}

function encodeScalar(bytes, type, v) {
  const fixed = (size, write) => { const b = Buffer.alloc(size); write(b); bytes.push(...b); };
  switch (type) {
    case "float": return fixed(4, (b) => b.writeFloatLE(v));
    case "fixed32": return fixed(4, (b) => b.writeUInt32LE(v));
    case "sfixed32": return fixed(4, (b) => b.writeInt32LE(v));
    case "double": return fixed(8, (b) => b.writeDoubleLE(v));
    case "fixed64": return fixed(8, (b) => b.writeBigUInt64LE(BigInt(v)));
    case "sfixed64": return fixed(8, (b) => b.writeBigInt64LE(BigInt(v)));
  }
  if (type === "bool") return writeVarint(bytes, v ? 1 : 0);
  if (type.startsWith("enum:")) {
    if (typeof v === "number") return writeVarint(bytes, v);
    const names = SCHEMA.enums[type.slice(5)];
    const n = Object.keys(names).find((k) => names[k] === v);
    if (n === undefined) throw new Error(`${type}: no value ${v}`);
    return writeVarint(bytes, Number(n));
  }
  return writeVarint(bytes, Math.trunc(v));
}

const isDefault = (type, v) => v === 0 || v === false || v === "" || (type.startsWith("enum:") && enumName(type, 0) === v);

// The reverse of decode(), for the mock game service and tests. Like proto3, plain fields
// that hold their default aren't written; optional ones are written whenever they're set.
function encode(type, obj) {
  const fields = SCHEMA.messages[type];
  if (!fields) throw new Error(`unknown message ${type}`);
  const bytes = [];
  for (const [number, [name, ftype, label]] of Object.entries(fields)) {
    const v = obj[name];
    if (v === undefined || v === null) continue;
    const sub = SCHEMA.messages[ftype];
    const wire = wireType(ftype);
    const key = (w) => writeVarint(bytes, Number(number) * 8 + w);
    const lengthDelimited = (data) => { key(2); writeVarint(bytes, data.length); bytes.push(...data); };
    if (label === "repeated") {
      if (!v.length) continue;
      if (wire !== 2) { const packed = []; for (const x of v) encodeScalar(packed, ftype, x); lengthDelimited(packed); }
      else for (const x of v) lengthDelimited(sub ? encode(ftype, x) : Buffer.from(String(x)));
      continue;
    }
    if (sub) { lengthDelimited(encode(ftype, v)); continue; }
    if (label !== "optional" && isDefault(ftype, v)) continue;
    if (wire === 2) { lengthDelimited(Buffer.isBuffer(v) ? v : Buffer.from(String(v))); continue; }
    key(wire);
    encodeScalar(bytes, ftype, v);
  }
  return Buffer.from(bytes);
}

// One gRPC message on the wire: uncompressed flag, big-endian length, then the bytes.
function grpcFrame(message) {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(message.length, 1);
  return Buffer.concat([head, message]);
}

// { "vehicle.state.lights_enabled": true, ... }: every leaf of a frame by its path, the
// same paths the SDK's field catalog uses. Lists stay whole values. Events and the header
// are left out: events are passed on separately, and the header changes every frame.
function flatten(frame) {
  const out = {};
  (function walk(obj, prefix) {
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || (!prefix && (k === "events" || k === "header"))) continue;
      if (v && typeof v === "object" && !Array.isArray(v) && !Buffer.isBuffer(v)) walk(v, `${prefix}${k}.`);
      else out[`${prefix}${k}`] = v;
    }
  })(frame, "");
  return out;
}

// ---------- button groups ----------

// Built-in lit-button groups (the "state" groups in the layouts) that live game data can
// confirm: group -> [field, the values that mean on]. Without values, a true field is on.
// A button's own "state": { "bind": field, "is": [values] } covers any other group.
const GROUPS = {
  gear: ["vehicle.state.flight.state.gear", ["DEPLOYED", "DEPLOYING"]],
  vtol: ["vehicle.state.flight.state.vtol", ["DEPLOYED", "DEPLOYING"]],
  power: ["vehicle.state.power.powerplants"],
  "weapons-power": ["vehicle.state.power.weapons"],
  "thruster-power": ["vehicle.state.power.engines"],
  "shield-power": ["vehicle.state.power.shield_generators"],
  "speed-limiter": ["vehicle.state.flight.settings.ifcs_speed_limiter.active"],
  esp: ["vehicle.state.flight.settings.ifcs_esp.active"],
  "g-safety": ["vehicle.state.flight.settings.ifcs_g_safe.active"],
  lights: ["vehicle.state.lights_enabled"],
  doors: ["vehicle.state.doors.open_state", ["OPENED"]],
  "door-lock": ["vehicle.state.doors.lock_state", ["LOCKED"]],
  "master-scm": ["vehicle.state.master_mode.mode", ["SCM"]],
  "master-nav": ["vehicle.state.master_mode.mode", ["NAVIGATION"]],
};

// true or false from a flattened frame, or undefined when the game doesn't say (no vehicle,
// a ship without doors, an UNSPECIFIED value).
function groupOn(values, [field, on]) {
  const v = values[field];
  if (v === undefined || v === "UNSPECIFIED") return undefined;
  return on ? on.includes(v) : Boolean(v);
}

// ---------- the client ----------

// gRPC status codes the game uses (see the SDK's docs/telemetry-service.md).
const GRPC = { OK: 0, RESOURCE_EXHAUSTED: 8, UNIMPLEMENTED: 12, UNAVAILABLE: 14, UNAUTHENTICATED: 16 };

// Streams frames from the game and reconnects by itself. Events:
//   "status" (state, detail): "connecting", "no-game" (nothing listening: the game isn't
//     running or Game Telemetry is off), "no-passphrase" (the game has none yet), "auth"
//     (wrong passphrase), "busy" (too many wrong tries), "error", "live" or "off".
//   "frame" (frame): every decoded TelemetryStreamResponse, about 20 a second.
class TelemetryClient extends EventEmitter {
  constructor({ host = "127.0.0.1", port = 2942, passphrase }) {
    super();
    this.url = `http://${host}:${port}`;
    this.passphrase = passphrase;
    this.state = "off";
    this.attempt = null;
    this.timer = null;
    this.backoff = 1000;
    this.contract = null;
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.end(this.attempt);
    this.setStatus("off");
  }

  setStatus(state, detail = "") {
    if (state === this.state && detail === this.detail) return;
    this.state = state;
    this.detail = detail;
    this.emit("status", state, detail);
  }

  end(attempt) {
    if (!attempt || attempt.ended) return;
    attempt.ended = true;
    clearInterval(attempt.watchdog);
    attempt.req?.close();
    attempt.session.destroy();
  }

  // Ends this attempt and tries again after `delay`; later errors from it are ignored.
  retry(attempt, state, detail, delay) {
    if (attempt.ended || this.stopped) return;
    this.end(attempt);
    this.setStatus(state, detail);
    if (delay === undefined) { delay = this.backoff; this.backoff = Math.min(this.backoff * 2, 5000); }
    this.timer = setTimeout(() => this.connect(), delay);
  }

  onGrpcStatus(attempt, code, message) {
    code = Number(code);
    message = message ? decodeURIComponent(message) : "";
    if (code === GRPC.UNAUTHENTICATED) this.retry(attempt, "auth", message, 30000);
    else if (code === GRPC.RESOURCE_EXHAUSTED) this.retry(attempt, "busy", message, 2000);
    else if (code === GRPC.UNAVAILABLE) this.retry(attempt, "no-passphrase", message, 3000);
    else if (code === GRPC.OK) this.retry(attempt, "connecting", "the game ended the stream", 1000);
    else this.retry(attempt, "error", `gRPC status ${code}${message ? `: ${message}` : ""}`);
  }

  connect() {
    if (this.stopped) return;
    // After a failure, keep showing why it failed until this try gets somewhere.
    if (this.state === "off" || this.state === "live") this.setStatus("connecting");
    const session = http2.connect(this.url);
    const attempt = { session, ended: false, lastData: Date.now() };
    this.attempt = attempt;
    session.on("connect", () => { attempt.connected = true; });
    session.on("error", (err) => this.retry(attempt, err.code === "ECONNREFUSED" ? "no-game" : "error", err.code || err.message));
    session.on("close", () => this.retry(attempt, "connecting", "connection closed"));
    session.on("goaway", () => this.retry(attempt, "connecting", "the game closed the connection", 1000));

    const req = session.request({
      ":method": "POST",
      ":path": `${SERVICE}/TelemetryStream`,
      "content-type": "application/grpc",
      te: "trailers",
      authorization: `Bearer ${this.passphrase}`,
    });
    attempt.req = req;
    req.on("response", (headers) => {
      if (headers[":status"] !== 200) { this.retry(attempt, "error", `HTTP ${headers[":status"]}`); return; }
      // A trailers-only answer (e.g. a wrong passphrase) puts the status in the headers.
      if (headers["grpc-status"] !== undefined) this.onGrpcStatus(attempt, headers["grpc-status"], headers["grpc-message"]);
    });
    req.on("trailers", (trailers) => this.onGrpcStatus(attempt, trailers["grpc-status"] ?? 2, trailers["grpc-message"]));
    // Until the session connects, its own error (e.g. nothing listening) says more than the
    // stream's cancel that comes first.
    req.on("error", (err) => { if (attempt.connected) this.retry(attempt, "error", err.code || err.message); });
    req.on("close", () => { if (attempt.connected) this.retry(attempt, "connecting", "the stream closed"); });

    let pending = Buffer.alloc(0);
    req.on("data", (chunk) => {
      attempt.lastData = Date.now();
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= 5) {
        const len = pending.readUInt32BE(1);
        if (pending[0] !== 0 || len > MAX_MESSAGE) { this.retry(attempt, "error", pending[0] ? "compressed message" : "message too big"); return; }
        if (pending.length < 5 + len) break;
        const message = pending.subarray(5, 5 + len);
        pending = pending.subarray(5 + len);
        let frame;
        try { frame = decode("TelemetryStreamResponse", message); } catch (err) {
          this.retry(attempt, "error", `unreadable frame (${err.message})`);
          return;
        }
        this.backoff = 1000;
        this.setStatus("live");
        this.emit("frame", this.keepContract(frame));
      }
    });
    req.end(grpcFrame(Buffer.alloc(0)));

    // Frames come about 20 times a second, so 5 s of silence means the game hung or went away.
    attempt.watchdog = setInterval(() => {
      if (Date.now() - attempt.lastData > 5000) this.retry(attempt, "connecting", "no data for 5 seconds", 1000);
    }, 1000);
  }

  // The game sends the tracked contract's details only once per revision; fill them in
  // on the frames between, as the SDK's docs ask.
  keepContract(frame) {
    const tracked = frame.actor?.state?.tracked_contract;
    if (!tracked) { if (frame.actor) this.contract = null; return frame; }
    if (tracked.details) this.contract = { revision: tracked.revision, details: tracked.details };
    else if (this.contract && this.contract.revision === tracked.revision) tracked.details = this.contract.details;
    return frame;
  }
}

module.exports = { TelemetryClient, decode, encode, grpcFrame, flatten, GROUPS, groupOn, SERVICE };
