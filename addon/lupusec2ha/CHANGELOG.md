# Changelog

## 0.4.5

- New option `alarm_code`: with a code Home Assistant asks for it when disarming, the daemon checks it (five wrong codes block disarming for a minute). Empty means no code, as before.
- Dimming no longer leaves a backlog of reads at the panel: the read-back after commands is counted from the last command, and only one read runs at a time.
- A request refused with 401/403 gets a new token and is repeated once.
- The log no longer shows credentials of the MQTT URL.
- A power command with a payload other than ON or OFF is ignored.
- The image build runs the tests first and checks that the add-on version matches the tag.
- English translation of the options, maintainer in `repository.yaml`, security notes in the documentation.

## 0.4.4

- `nuki_door_links` accepts the serial numbers that Home Assistant shows on the devices (`1-036-57=1-006-04`). The panel ids still work.
- Documentation of `exec_mode` and of the Nuki states.

## 0.4.3

- The extra "on" after a brightness value is now skipped at every slider step, not only the first one (the check looks at the waiting and running slider commands of the device).

## 0.4.2

- The extra "on" that Home Assistant sends right after a brightness or colour value is skipped without any waiting. A plain "on" is sent at once.
- Commands go before waiting status polls at the panel.
- Switch on/off are summed up like sliders; "off" drops brightness values that are still waiting.
- `exec_mode: debounce` still gives the old behaviour.

## 0.4.1

- Sliders (brightness, colour, colour temperature, setpoint) are sent at once; while a command is under way only the newest value is kept and sent right after it. The pace follows the panel instead of a fixed wait.
- New option `exec_mode`: set it to `debounce` to get the behaviour of 0.4.0 back.
- The log shows how long each command took.

## 0.4.0

- The version shown in the log is correct now.
- Documentation and German translation updated (control `remote`, use the panel's IP address).
- Fixes the build of the add-on image.

## 0.3.0

- First public version: all device types of the ioBroker lupusec adapter, MQTT Discovery.
- Control of switches, lights, shutters, thermostats, the Nuki lock, the alarm panel (areas 1 and 2) and the IR remote.
- Stable device ids such as `1-046-74`; one Home Assistant device per IR appliance with one button per named key.
