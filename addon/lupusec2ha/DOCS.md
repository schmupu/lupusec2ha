# Lupusec to Home Assistant

Connects a Lupusec alarm system (XT1 Plus, XT2, XT2 Plus, XT3) to Home Assistant. Devices appear through MQTT Discovery, one HA device per Lupusec device.

## Before you start

1. Install and start an MQTT broker (for example the Mosquitto add-on) and the MQTT integration.
2. Stop the ioBroker lupusec adapter and lupusec2mqtt if you used them. The panel does serve several connections at once (measured on an XT2 Plus), but every client polls it once a second or more, and two bridges that switch the same devices get in each other's way.

## Options

| Option | Meaning |
|---|---|
| `lupusec_host`, `lupusec_port`, `lupusec_https` | address of the panel (use its IP address, not a name that goes through a reverse proxy). `lupusec_https` works out of the box: the panel brings its own certificate, and with the port left at 80 port 443 is used |
| `lupusec_username`, `lupusec_password` | login of the web interface |
| `poll_interval` | seconds between polls (default 1; one poll takes about 0.2 s) |
| `controls` | entity types that may send commands: `switch`, `light`, `cover`, `climate`, `lock`, `alarm`, `remote` (IR remote buttons). An empty list means read only |
| `nuki_door_links` | optional (note: Home Assistant's HomeKit bridge shows a lock in the state "open" as "unknown" in Apple Home), links a Nuki to a door contact for the state "open": `<Nuki>=<door contact>`, several separated by comma. Use the serial numbers shown on the devices in Home Assistant, for example `1-036-57=1-006-04` (panel ids like `NK:xxxx=RF:yyyy` work too) |
| `alarm_code` | optional code for the alarm panel. With a code Home Assistant asks for it at every change of the mode (arming, disarming, switching from one armed mode to another) and the daemon checks it; without one nothing asks. It is your own code, not the one of the panel (the panel cannot check one through its interface), and it only protects the operation in Home Assistant. Whatever switches the panel through Home Assistant has to pass the code then: automations with `code:`, the HomeKit bridge only through its YAML option `entity_config` → `code` |
| `instance` | part of the entity ids, change only if you run two panels |
| `mqtt_*` | only if you do not use the MQTT service of the Supervisor |

## Security

`lock` and `alarm` are off by default. If you enable them, do not expose these entities to Assist or the HA MCP server, otherwise a voice command or an agent can open the door or disarm the alarm. An `alarm_code` helps against a mistaken tap or a stray automation, but whoever can publish to the command topics (`lupusec2ha/<instance>/<device>/cmd/...`) on the broker can still send a command. The code travels in plain text in the command message, so everyone who may read these topics sees it. Allow reading and writing of `lupusec2ha/#` only to your own clients, and use TLS if the broker is not on the same machine. With a code every change needs it. Use six or more characters, because five wrong codes block the alarm commands for five minutes, which is a limit and not a lock. Write a code that starts with zero as text.

With `lupusec_https` the connection to the panel is encrypted, so the password of the panel no longer crosses your network in plain text. The certificate is not checked, because the panel uses a self-signed one: this protects against listening in, not against a device that pretends to be the panel.

## What you get besides the devices

- **Switch-on time** (number, in minutes) on every switch, dimmer and Hue light: with a value above 0 the device switches off by itself that long after it was switched on through Home Assistant. 0 means it stays on.
- **Temperature offset** (number) on a radiator thermostat.
- **Alarm type** (sensor, disabled by default) on detectors: the kind of alarm as text, for example `doorbell` for a motion detector that only rings.
- **Connectivity** of a Nuki: whether the Nuki bridge the panel uses answers.
- The lock shows *locking* and *unlocking* while it moves; a Nuki command takes 10 to 14 seconds.
- Every device page has a *Visit* link to the web interface of the panel.

A device that vanishes from the panel is removed from Home Assistant after ten minutes, not at once.

## Disclaimer

lupusec2ha is an unofficial, private open-source project. It is not affiliated with, endorsed by or supported by LUPUS-Electronics, Home Assistant, Apple or Nuki. Product names and trademarks belong to their owners and are used only to say what the software works with.

The software talks to the panel through its web interface. That is not a documented or guaranteed interface: a firmware update of the panel can break it at any time.

**No warranty, no liability.** The software is provided "as is" under the MIT license. It is not a certified alarm or alarm transmission system. It must not be the only way you learn about a burglary, fire, gas, water or medical alarm, and not the only way you arm, disarm, lock or open. States can be late, wrong or missing; commands can fail or arrive late. You use the alarm, lock and door functions at your own risk. To the extent permitted by law the author accepts no liability for damage that arises from the use of this software, for example from an alarm that was not reported, an alarm system that was disarmed, or a door that was unlocked or opened.

**Deutsch:** Inoffiziell, keine Verbindung zu LUPUS-Electronics, Home Assistant, Apple oder Nuki, ohne Gewähr. Die Software ist keine zertifizierte Alarm- oder Alarmübertragungsanlage und darf nicht der einzige Weg sein, über den ein Alarm gemeldet oder die Anlage, das Schloss oder die Tür bedient wird. Zustände können verspätet, falsch oder gar nicht ankommen, Befehle können scheitern. Die Nutzung der Alarm-, Schloss- und Türfunktionen geschieht auf eigenes Risiko; soweit gesetzlich zulässig, haftet der Autor nicht für Schäden aus der Nutzung, etwa durch einen nicht gemeldeten Alarm, eine unscharf geschaltete Anlage oder eine entriegelte oder geöffnete Tür.

## Support

Please report your device types and what works in an issue, so the support table can grow.
