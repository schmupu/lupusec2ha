# Changelog

## 0.5.3

- Removed: the "Switch-on time" number entity of switches, dimmers and Hue lights (new in 0.5.0). It confused more than it helped; the same can be done with a Home Assistant automation. The entities disappear from Home Assistant by themselves after the update; nothing else changes.

## 0.5.2

- New add-on icon and logo in the usual sizes (128×128 and 250×100 pixels, about 30 KB each instead of 3.5 MB), without any third-party logo.

## 0.5.1

- Fixed: a tile that jumped back after quick switching. Since 0.5.0 status polls run next to commands; a poll that arrived while "on" was still under way and "off" was already waiting reported the state from before "on", which was taken for the confirmation of "off". The result of "on" then showed through until "off" was finished (seen in Home Assistant and Apple Home as on, off, on, off). While a command is under way nothing the panel reports counts as its confirmation any more.
- An expectation whose command never reports back is dropped after two minutes.
- Documentation: disclaimer in the README and in the add-on documentation (unofficial project, no affiliation with LUPUS-Electronics, Home Assistant, Apple or Nuki, no warranty, no liability for the alarm, lock and door functions).

## 0.5.0

Existing entities keep their ids and names; new ones are added. The options `exec_mode` and `exec_delay_ms` are gone (a leftover value is ignored).

**Faster**
- Commands no longer wait for status requests or for each other: the panel serves several connections at once, so commands run on connections of their own, up to four at a time (commands of one device still one after the other). A Nuki command of 10 to 14 seconds no longer holds up lights and status, and a scene with several lights takes about as long as one light.
- Poll interval 1 second by default (was 2).

**Safer**
- A command that could not be started within 10 seconds (a Nuki command: 20) is dropped instead of being carried out late (a door that opens long after the tap).
- An answer of the panel without the device list counts as a failed poll, no longer as "no devices". A device missing from the lists is removed from Home Assistant after ten minutes (was five publish rounds, which a few slider steps could reach).
- An entity whose value is missing for a while stays and shows "unknown"; before, the whole device was announced anew, which made Home Assistant forget its settings.
- The lock shows locking and unlocking while it moves, and the result afterwards, instead of "locked" at the moment of the tap. A Nuki request may take 30 seconds (was 15, with 13.8 measured).
- `alarm_code`: with a code every change of the mode needs it (arming and changing the armed mode too), without a code nothing changes.
- A token request that the panel refuses with 401 is repeated once.
- While the panel does not answer, the pause between tries grows up to 30 seconds; status requests time out after 5 seconds, so "unavailable" shows sooner.

**New**
- Switch-on time (minutes) for switches, dimmers and Hue lights, as in the ioBroker adapter (`pd`).
- Temperature offset of a radiator thermostat.
- Alarm type as text (disabled by default) and connectivity of the Nuki bridge.
- Link to the panel's web interface on every device; icon and logo for the add-on.
- With `lupusec_https` and the port left at 80, port 443 is used.

**Removed and repaired**
- `exec_mode` / `exec_delay_ms` and the `debounce` mode.
- The slow loop started over at the first device whenever a fast poll finished, and read forms nobody used. It now reads only the thermostat forms, once per round, and starts with the first device list.
- Brightness and colour are shown for 15 seconds after a command (the panel reports a new brightness only after about 5 seconds).
- `package-lock.json` is part of the repository, the image is built with `npm ci`.

## 0.4.6

- Alarm code: commands for the alarm panel are never written to the log, so a wrong or unknown payload cannot leak the code. A missing code no longer counts as a wrong guess. After five wrong codes disarming is blocked for five minutes (it was a sliding minute), and a right code resets the counter. Only strings and numbers are accepted as code.
- After a command the read-back no longer joins a read that is already under way (it may be older than the command): one more read follows it, so Home Assistant sees the new state sooner.
- `alarm_code` as a number in the YAML file (leading zeros lost) is reported in the log. A broken YAML file no longer prints the offending line (it can contain a password).
- The thermostat mode ignores payloads such as `constructor`.
- The image workflow runs only for tags (a manual run on a branch no longer publishes `latest`).
- Documentation: the code travels in plain text over MQTT (use ACLs for reading and writing, TLS for a remote broker), prefer six or more characters, the code protects only disarming.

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
