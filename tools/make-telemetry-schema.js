// Generates telemetry-schema.js, the message and enum tables telemetry.js decodes the
// game's telemetry frames with, from the SDK's .proto files in vendor/sc-telemetry/proto.
//
//   node tools/make-telemetry-schema.js           write telemetry-schema.js
//   node tools/make-telemetry-schema.js --check   fail if it's out of date
//
// Only the proto3 subset the schema uses is understood (messages, nested messages and
// enums, optional/repeated fields, reserved). Anything else stops the build, so a patch
// that brings in something new (a map, a oneof, sint32) gets noticed instead of decoded wrong.
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const PROTO_DIR = path.join(ROOT, "vendor", "sc-telemetry", "proto");
const OUT = path.join(ROOT, "telemetry-schema.js");
const SCALARS = new Set(["double", "float", "int32", "int64", "uint32", "uint64", "bool", "string", "bytes", "fixed32", "fixed64", "sfixed32", "sfixed64"]);

function protoFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? protoFiles(path.join(dir, e.name)) : e.name.endsWith(".proto") ? [path.join(dir, e.name)] : []).sort();
}

function tokenize(text, file) {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/gm, " ");
  const tokens = src.match(/"[^"]*"|[A-Za-z_][\w.]*|\d+|[{}=;<>,[\]()]/g) || [];
  let i = 0;
  return {
    peek: () => tokens[i],
    next: () => { if (i >= tokens.length) throw new Error(`${file}: unexpected end`); return tokens[i++]; },
    expect(t) { const got = this.next(); if (got !== t) throw new Error(`${file}: expected "${t}", got "${got}"`); },
    done: () => i >= tokens.length,
  };
}

// Parses one file into { package, messages: [{ name, fields }], enums: [{ name, values }] },
// with nested types named "Outer.Inner".
function parse(file) {
  const tk = tokenize(fs.readFileSync(file, "utf8"), path.relative(ROOT, file));
  const out = { package: "", messages: [], enums: [] };
  const skipStatement = () => { while (tk.next() !== ";"); };
  const skipBlock = () => { let depth = 0; do { const t = tk.next(); if (t === "{") depth++; else if (t === "}") depth--; } while (depth > 0); };

  function parseEnum(scope) {
    const name = scope + tk.next();
    const values = [];
    tk.expect("{");
    while (tk.peek() !== "}") {
      const t = tk.next();
      if (t === "reserved" || t === "option") { skipStatement(); continue; }
      tk.expect("=");
      values.push([t, Number(tk.next())]);
      if (tk.peek() === "[") while (tk.next() !== "]");
      tk.expect(";");
    }
    tk.next();
    out.enums.push({ name, values });
  }

  function parseMessage(scope) {
    const name = scope + tk.next();
    const msg = { name, fields: [] };
    out.messages.push(msg);
    tk.expect("{");
    while (tk.peek() !== "}") {
      const t = tk.next();
      if (t === "message") { parseMessage(`${name}.`); continue; }
      if (t === "enum") { parseEnum(`${name}.`); continue; }
      if (t === "reserved" || t === "option") { skipStatement(); continue; }
      if (t === "oneof" || t === "map" || t === "extensions" || t === "extend") throw new Error(`${name}: "${t}" isn't supported by tools/make-telemetry-schema.js`);
      let label = "", type = t;
      if (t === "optional" || t === "repeated") { label = t; type = tk.next(); }
      const field = tk.next();
      tk.expect("=");
      const number = Number(tk.next());
      if (tk.peek() === "[") while (tk.next() !== "]");
      tk.expect(";");
      msg.fields.push({ name: field, type, label, number, scope: name });
    }
    tk.next();
  }

  while (!tk.done()) {
    const t = tk.next();
    if (t === "package") { out.package = tk.next(); tk.expect(";"); }
    else if (t === "message") parseMessage("");
    else if (t === "enum") parseEnum("");
    else if (t === "service") { tk.next(); skipBlock(); }
    else if (t === "syntax" || t === "import" || t === "option") skipStatement();
    else throw new Error(`${path.relative(ROOT, file)}: unexpected "${t}"`);
  }
  return out;
}

// "VEHICLE_MASTER_MODE_SCM" -> "SCM": values lose the prefix they all share, so layouts can
// say "SCM" or "DEPLOYED".
function shortNames(values) {
  let prefix = values[0][0];
  for (const [v] of values) while (!v.startsWith(prefix)) prefix = prefix.slice(0, -1);
  prefix = prefix.slice(0, prefix.lastIndexOf("_") + 1);
  if (values.some(([v]) => v.length === prefix.length)) prefix = "";
  return values.map(([v, n]) => [v.slice(prefix.length), n]);
}

function build() {
  const files = protoFiles(PROTO_DIR);
  if (!files.length) throw new Error(`No .proto files in ${path.relative(ROOT, PROTO_DIR)}`);
  const parsed = files.map(parse);
  const pkg = parsed[0].package;
  if (parsed.some((p) => p.package !== pkg)) throw new Error("The .proto files must share one package.");
  const messages = parsed.flatMap((p) => p.messages).sort((a, b) => a.name.localeCompare(b.name));
  const enums = parsed.flatMap((p) => p.enums).sort((a, b) => a.name.localeCompare(b.name));
  const messageNames = new Set(messages.map((m) => m.name));
  const enumNames = new Set(enums.map((e) => e.name));

  // Proto scoping: a name is looked up from the innermost enclosing message outwards.
  function resolve(type, scope) {
    if (SCALARS.has(type)) return type;
    const name = type.startsWith(`${pkg}.`) ? type.slice(pkg.length + 1) : type;
    const parts = scope.split(".");
    for (let i = parts.length; i >= 0; i--) {
      const candidate = [...parts.slice(0, i), name].join(".");
      if (messageNames.has(candidate)) return candidate;
      if (enumNames.has(candidate)) return `enum:${candidate}`;
    }
    throw new Error(`${scope}: unknown type "${type}"`);
  }

  const lines = [
    "// Generated by tools/make-telemetry-schema.js from vendor/sc-telemetry/proto. Don't edit by",
    "// hand; rerun the tool. Derived from the Star Citizen SDK's telemetry schema, which is",
    "// covered by the Star Citizen Developer Terms and Licence (vendor/sc-telemetry/LICENSE.txt).",
    "//",
    "// messages: name -> { field number: [field name, type, label] }, where type is a scalar,",
    "// a message name or \"enum:<name>\", and label is \"\", \"optional\" or \"repeated\".",
    "// enums: name -> { value: name without the prefix all its values share }.",
    "\"use strict\";",
    "module.exports = {",
    `  package: ${JSON.stringify(pkg)},`,
    "  messages: {",
  ];
  for (const m of messages) {
    const fields = m.fields.sort((a, b) => a.number - b.number)
      .map((f) => `${f.number}: ${JSON.stringify([f.name, resolve(f.type, f.scope), f.label])}`);
    lines.push(`    ${JSON.stringify(m.name)}: { ${fields.join(", ")} },`);
  }
  lines.push("  },", "  enums: {");
  for (const e of enums) {
    lines.push(`    ${JSON.stringify(e.name)}: { ${shortNames(e.values).map(([v, n]) => `${n}: ${JSON.stringify(v)}`).join(", ")} },`);
  }
  lines.push("  },", "};", "");
  return lines.join("\n");
}

const text = build();
if (process.argv.includes("--check")) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, "utf8").replace(/\r\n/g, "\n") : "";
  if (current !== text) {
    console.error("telemetry-schema.js is out of date: run node tools/make-telemetry-schema.js");
    process.exit(1);
  }
  console.log("telemetry-schema.js is up to date.");
} else {
  fs.writeFileSync(OUT, text);
  console.log(`Wrote ${path.relative(ROOT, OUT)}.`);
}
