# lupusec2ha

Lupusec alarm systems (XT1 Plus, XT2, XT2 Plus, XT3) for Home Assistant via MQTT Discovery.

**Status:** 0.4.0 (read and control, runs as a Home Assistant add-on or in Docker). All device types of the ioBroker.lupusec adapter are read and published; switches, lights (dimmer and Hue), shutters, thermostats, the Nuki lock, the alarm panel and the IR remote can be controlled. Control is opt-in per entity type, see `CONTROLS`. Scope, device mapping and MQTT schema: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md), control details: [docs/STEUERUNG.md](docs/STEUERUNG.md) (both German).

## Installation

### Home Assistant add-on

1. Install and start the **Mosquitto broker** add-on and the MQTT integration.
2. In Home Assistant open *Settings → Add-ons → Add-on Store → ⋮ → Repositories* and add `https://github.com/schmupu/lupusec2ha`.
3. Install **Lupusec to Home Assistant** and fill in the address (the IP address, not a name behind a reverse proxy), user and password of the panel. Under *Controllable entities* enable what may send commands (`lock`, `alarm` and `remote` are opt-in). Leave the MQTT fields empty when you use the Mosquitto add-on.
4. Start the add-on. The devices appear under *Settings → Devices & services → MQTT*.

The panel accepts only one web session at a time: stop the ioBroker adapter, lupusec2mqtt and the Lupus app's web view first.

### Docker

Use `docker-compose.yml` and `.env.example` as a starting point, and see the table below for all variables.

## Help us test

All device types of the ioBroker adapter are supported, but only part of them could be checked on the author's XT2 Plus (the *Test* column in [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md), section 5). If you own other devices or another panel model, please open an issue with the **Device test report** template and tell us what works, what works partly and what does not. The raw data of your panel helps a lot, see below.

## Design

- TypeScript daemon (`packages/daemon`) on a shared core (`packages/core`) derived from [ioBroker.lupusec](https://github.com/schmupu/ioBroker.lupusec).
- Runs as a Home Assistant add-on or as a Docker container, both built from the same image.
- Entities are created through MQTT device-based discovery, one HA device per Lupusec device. Technical values (type, zone, area, raw status) are not exposed.
- Not supported: webcams, SMS.

## Configuration (environment variables)

| Variable | Meaning | Default |
|---|---|---|
| `LUPUSEC_HOST`, `LUPUSEC_PORT`, `LUPUSEC_HTTPS` | panel address | port 80 / 443 |
| `LUPUSEC_USERNAME`, `LUPUSEC_PASSWORD` | web interface login | `admin` / required |
| `LUPUSEC_POLL_INTERVAL` | seconds between polls | `2` |
| `MQTT_URL` (or `MQTT_HOST`, `MQTT_PORT`) | broker | `mqtt://localhost:1883` |
| `MQTT_USERNAME`, `MQTT_PASSWORD` | broker login | |
| `MQTT_BASE_TOPIC`, `MQTT_DISCOVERY_PREFIX` | topics | `lupusec2ha`, `homeassistant` |
| `CONTROLS` | entity types that may send commands: `switch`, `light`, `cover`, `climate`, `lock`, `alarm`, `remote` (IR remote buttons); empty = read only | `switch,light,cover,climate,remote` |
| `EXEC_MODE` | how sliders (brightness, colour, setpoint) are sent: `latest` sends at once and keeps only the newest value while a command is under way, `debounce` waits `EXEC_DELAY_MS` after the last value | `latest` |
| `EXEC_DELAY_MS` | wait before sending brightness, colour and setpoint commands (merges quick changes) | `300` |
| `ALARM_CODE` | optional code that Home Assistant asks for when disarming; the daemon checks it. Not the panel's code, it only protects disarming in HA. Travels in plain text over MQTT, see [docs/STEUERUNG.md](docs/STEUERUNG.md) | |
| `NUKI_DOOR_LINKS` | optional link Nuki to door contact for the state "open": `<Nuki>=<door contact>`, several separated by comma. Use the serial numbers Home Assistant shows on the devices (`1-036-57=1-006-04`); the panel ids (`NK:xxxx=RF:yyyy`) work too | |
| `INSTANCE`, `EXPOSE_DIAGNOSTICS`, `LOG_LEVEL` | misc | `lupusec`, `true`, `info` |

An optional YAML file (`/config/config.yaml` or `CONFIG_FILE`) uses the same keys; environment variables win. See `.env.example` and `docker-compose.yml`.

**Security:** `lock` and `alarm` are off by default. If you enable them, do not expose the entities to Assist or the HA MCP server.

The panel accepts only one web session at a time: stop the ioBroker lupusec adapter before starting this daemon.

## Check the raw data of your panel

```
node packages/daemon/dist/main.js dump > dump.json   # contains device ids and names: look through it before you post it
```

prints the raw responses (passwords are not part of it). Useful for bug reports and for confirming the field names.

## Development

```
npm install
npm test
npm run build
```

## License

MIT
