# Third-party software

Tablet Deck X itself is [MIT licensed](LICENSE). This page lists the third-party
software it ships or uses, and where their licences are.

## Shipped with Tablet Deck X

| software | where | licence |
|---|---|---|
| [Node.js](https://nodejs.org) | inside `TabletDeckServer.exe`, which packs the Node.js runtime with the server | [Node.js licence](https://github.com/nodejs/node/blob/main/LICENSE): MIT, plus the licences of the libraries Node.js bundles (OpenSSL, V8, ICU, libuv, zlib and others) |
| [Star Citizen SDK](https://github.com/cig-oss/starcitizen-sdk) telemetry schema (`sc.game.telemetry.v1`) | the `.proto` files in `vendor/sc-telemetry/`; the decoder tables generated from them (`telemetry-schema.js`) inside `TabletDeckServer.exe` | [Star Citizen Developer Terms and Licence](vendor/sc-telemetry/LICENSE.txt), with the SDK's [notice](vendor/sc-telemetry/NOTICE.txt) |

The installer puts the full licence text of the exact Node.js version it
contains, and the Star Citizen SDK's licence and notice, in `THIRD-PARTY-NOTICES.txt`, next to `LICENSE.txt` in Tablet Deck X's
install folder. The build writes that file from the Node.js it packs (see
[Building the installer](docs/DEVELOPMENT.md#building-the-installer)).

The key sender, voice listener and app window (`native/*.cs`) contain no
third-party code. They use parts of Windows (`SendInput`, the .NET Framework
and its speech recognition), which come with Windows and aren't shipped.

## Used, but not shipped

- **Theme fonts:** Black Ops One, Chakra Petch, Cinzel, Comfortaa, Exo 2,
  Marcellus, Montserrat, Oxanium, Rajdhani, Saira Condensed and Saira Stencil One,
  under the [SIL Open Font License](https://openfontlicense.org). The tablet
  loads them from [Google Fonts](https://fonts.google.com); Tablet Deck X doesn't
  include the font files.
- **Build tools:** [postject](https://github.com/nodejs/postject) and
  [rcedit](https://github.com/electron/rcedit) (the `devDependencies` in
  `package.json`) and [Inno Setup](https://jrsoftware.org/isinfo.php) are used
  to build the installer, but aren't part of it.
