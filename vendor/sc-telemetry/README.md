# Star Citizen telemetry schema

The game's telemetry service schema (`sc.game.telemetry.v1`), copied from the
[Star Citizen SDK](https://github.com/cig-oss/starcitizen-sdk) by Cloud
Imperium Games. Tablet Deck X uses it to read live game data from the game's own
telemetry service on the gaming PC.

| item | value |
|---|---|
| SDK version | game Star Citizen Alpha 5.0.0, schema `sc.game.telemetry.v1`, crates 0.2.0 |
| files | `proto/sc/game/telemetry/v1/api.proto`, `proto/sc/game/telemetry/v1/types.proto` |

These files are covered by the **Star Citizen Developer Terms and Licence** in
[LICENSE.txt](LICENSE.txt), not by Tablet Deck X's MIT licence. The SDK's notice
is in [NOTICE.txt](NOTICE.txt). Both ship with every copy of Tablet Deck X.

## Changes

The `.proto` files here are unmodified. Tablet Deck X's own work derived from
them:

- `telemetry-schema.js`: field numbers, names and types of every message and
  enum, generated from these files by `tools/make-telemetry-schema.js`.
- `telemetry.js`: a client for the service, written from the SDK's
  documentation of the passphrase and status codes, using Node's built-in
  HTTP/2. It isn't based on the SDK's Rust code.

## Updating after a game patch

1. Copy the new `.proto` files from the SDK into `proto/`, and update the
   version table above.
2. Run `node tools/make-telemetry-schema.js` and commit the new
   `telemetry-schema.js`.
3. Check the built-in button groups in `telemetry.js` (`GROUPS`) still name
   fields that exist.
