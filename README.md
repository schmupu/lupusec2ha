# lupusec2ha

Lupusec alarm systems (XT1 Plus, XT2, XT2 Plus, XT3) for Home Assistant via MQTT Discovery.

**Status:** planning. No code yet. See [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md) (German) for scope, device mapping, MQTT schema and configuration.

## Plan

- TypeScript daemon (`packages/daemon`) on a shared core (`packages/core`) derived from [iobroker.lupusec](https://github.com/schmupu/ioBroker.lupusec).
- Runs as a Docker container, or as a Home Assistant add-on built from the same image.
- Entities are created through MQTT Discovery. Not supported: webcams, SMS.

## License

MIT
