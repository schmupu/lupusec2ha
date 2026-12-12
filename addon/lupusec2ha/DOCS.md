# Lupusec to Home Assistant

Connects a Lupusec alarm system (XT1 Plus, XT2, XT2 Plus, XT3) to Home Assistant. Devices appear through MQTT Discovery, one HA device per Lupusec device.

## Before you start

1. Install and start an MQTT broker (for example the Mosquitto add-on) and the MQTT integration.
2. Stop every other client of the panel. It accepts only **one web session at a time**: the ioBroker lupusec adapter, lupusec2mqtt and the Lupus app's web view must not run in parallel.

## Options

| Option | Meaning |
|---|---|
| `lupusec_host`, `lupusec_port`, `lupusec_https` | address of the panel (use its IP address, not a name that goes through a reverse proxy) |
| `lupusec_username`, `lupusec_password` | login of the web interface |
| `poll_interval` | seconds between polls (default 2) |
| `controls` | entity types that may send commands: `switch`, `light`, `cover`, `climate`, `lock`, `alarm`, `remote` (IR remote buttons). An empty list means read only |
| `exec_mode` | `latest` (default): sliders (brightness, colour, setpoint) are sent at once and, while one is under way, only the newest value is kept; `debounce`: wait `exec_delay_ms` after the last value (behaviour up to 0.4.0) |
| `exec_delay_ms` | wait before brightness, colour and setpoint commands, so quick changes merge (default 300) |
| `nuki_door_links` | optional, links a Nuki to a door contact for the state "open": `<Nuki>=<door contact>`, several separated by comma. Use the serial numbers shown on the devices in Home Assistant, for example `1-036-57=1-006-04` (panel ids like `NK:xxxx=RF:yyyy` work too) |
| `alarm_code` | optional code for disarming. Home Assistant asks for it when you disarm, the daemon checks it. It is your own code, not the one of the panel (the panel cannot check one through its interface), and it only protects the operation in Home Assistant |
| `instance` | part of the entity ids, change only if you run two panels |
| `mqtt_*` | only if you do not use the MQTT service of the Supervisor |

## Security

`lock` and `alarm` are off by default. If you enable them, do not expose these entities to Assist or the HA MCP server, otherwise a voice command or an agent can open the door or disarm the alarm. An `alarm_code` helps against a mistaken tap or an automation, but whoever can publish to the command topics (`lupusec2ha/<instance>/<device>/cmd/...`) on the broker can still send a command. The code travels in plain text in the command message, so everyone who may read these topics sees it. Allow reading and writing of `lupusec2ha/#` only to your own clients, and use TLS if the broker is not on the same machine. The code protects only disarming: arming and switching to another arm mode need no code. Use six or more characters, because five wrong codes block disarming for five minutes, which is a limit and not a lock. Write a code that starts with zero as text.

The panel's web interface is reached without a certificate check when `lupusec_https` is on, because the panel uses a self-signed certificate.

## Support

Please report your device types and what works in an issue, so the support table can grow.
