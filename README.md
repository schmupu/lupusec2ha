# lupusec2ha

Lupusec alarm systems (XT1 Plus, XT2, XT2 Plus, XT3) for Home Assistant via MQTT Discovery.

**Status:** M1 (read only). All device types of the iobroker.lupusec adapter are read and published as sensors and binary sensors; control (alarm panel, switches, lights, covers, climate, lock) follows in M2. The raw field names are derived from the adapter code and still have to be confirmed against a real panel, see `dump` below. Scope, device mapping and MQTT schema: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md) (German).

## Design

- TypeScript daemon (`packages/daemon`) on a shared core (`packages/core`) derived from [iobroker.lupusec](https://github.com/schmupu/ioBroker.lupusec).
- Runs as a Docker container, or later as a Home Assistant add-on built from the same image.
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
| `NUKI_DOOR_LINKS` | optional link Nuki to door contact, `NK:xxxx=RF:yyyy,...` | |
| `INSTANCE`, `EXPOSE_DIAGNOSTICS`, `LOG_LEVEL` | misc | `lupusec`, `true`, `info` |

An optional YAML file (`/config/config.yaml` or `CONFIG_FILE`) uses the same keys; environment variables win. See `.env.example` and `docker-compose.yml`.

The panel accepts only one web session at a time: stop the ioBroker lupusec adapter before starting this daemon.

## Check the raw data of your panel

```
node packages/daemon/dist/main.js dump > dump.json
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
