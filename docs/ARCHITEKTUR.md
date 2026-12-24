# lupusec2ha – Architektur (Stand v0.5.0, 2026-12-13)

Ziel: Lupusec-Alarmanlagen (XT1 Plus, XT2, XT2 Plus, XT3) in Home Assistant bringen – mit mehr Geräten und Funktionen als die HA-Core-Integration (`lupupy`: Alarmpanel, Binary-Sensoren Tür/Fenster/Wasser/Rauch, Schalter).
Basis ist der Code des ioBroker-Adapters `iobroker.lupusec` v2.0.8 (gleicher Autor, MIT).

## 1. Entscheidungen

| Thema | Entscheidung |
|---|---|
| Architektur | TypeScript-Daemon + MQTT Discovery (Variante A), zusätzlich dünne HA-Add-on-Hülle (Variante B) aus demselben Code und Image |
| Repo | GitHub `schmupu/lupusec2ha` (öffentlich) ist die Quelle; bis 24.12.2026 Gitea mit Push-Spiegel nach GitHub |
| Webcams | gestrichen (kein Stream-Transport über MQTT; Kameras direkt in HA einbinden) |
| SMS über die Zentrale | gestrichen |
| `apple_home_a1/a2` (yahka) | gestrichen (HA hat eine eigene HomeKit-Bridge) |
| Schreibbare Konfig-States der Zentrale | gestrichen (`name`, `send_notify`, `schar_latch_rpt`, `sresp_*`, `always_off`, `shutter_turn`, Rollladen-Zeiten, `factor`) – bleibt in der Lupus-App |
| Nuki ↔ Türkontakt | bleibt, als optionale Einstellung `nuki.door_sensor` (siehe 6) |
| Geräteumfang | alle Typen aus dem Adapter; Teststatus je Typ gepflegt (siehe 5) |

## 2. Komponenten

```
lupusec2ha/
  packages/core/     Lupusec-Client, Parser ({WEB_MSG_...}), Gerätemodell, Polling, Befehle
  packages/daemon/   MQTT-Anbindung: Discovery, State-Publishing, Command-Handling, Config
  docker/            Dockerfile, docker-compose.yml
  addon/             HA-Add-on-Hülle (config.yaml mit Schema, DOCS.md, Übersetzungen; Einstieg `addon.js` im Daemon) – gleiches Image
  docs/              Architektur, Mapping-Tabelle, Testbericht-Vorlage
```

`packages/core` hat keine MQTT- und keine ioBroker-Abhängigkeit. Der ioBroker-Adapter kann es später ebenfalls nutzen.

## 3. Lupusec-Protokoll (aus dem Adapter)

- HTTP(S)-Webinterface der Zentrale, Basic Auth, Token über `/action/tokenGet`, wird jede Minute erneuert und nach 401/403 einmal neu geholt. HTTPS geht ohne Einrichtung (eigenes, selbst signiertes Zertifikat der Zentrale, wird nicht geprüft).
- **Mehrere Verbindungen gleichzeitig sind möglich** (gemessen an der XT2 Plus am 13.12.2026; der Adapter nutzte `maxSockets: 1`, daher die frühere Annahme „nur eine Verbindung“). Der Daemon nutzt eine Verbindung für Statusabfragen und bis zu vier für Befehle, siehe `STEUERUNG.md`.
- Kein Push, nur Polling.
- Lesen: `panelCondGet` (Zentrale, Bereiche 1/2), `deviceListGet`, `deviceListPSSGet`, `deviceListUPICGet`; `deviceEditThermoGet` je Thermostat (Offset); `nukiGet` (Adresse der Nuki-Bridge). Die Edit-Formulare der übrigen Typen (Adapter: 4, 7, 17, 37, 46, 50, 54, 76, 81) enthalten nur Konfiguration, die in der Lupus-App bleibt, und werden nicht mehr gelesen.
- Schreiben: `panelCondPost` (Alarm-Modus je Bereich), `haExecutePost` (Schalter, Dimmer, Hue, Rollladen), `nukiCmd`, `deviceEditThermoPost`, `deviceSwitchDimmerPost`, `deviceDoUPICPost` (IR).
- Der Adapter prüft alle 10 s per TCP, ob die Zentrale erreichbar ist.

## 4. Polling-Strategie (Verbesserung gegenüber dem Adapter)

- Statusabfragen strikt seriell auf einer Verbindung, Befehle daneben auf eigenen.
- Schnelle Schleife (Standard 1 s, einstellbar): `panelCondGet` + die drei Geräte-Listen, nacheinander; der erste Fehler beendet die Runde. Eine Antwort ohne Geräteliste ist ein Fehler, kein leeres System.
- Langsame Schleife (60 s, erste Runde direkt nach der ersten Geräteliste): Thermostat-Formulare (Offset) und Erreichbarkeit der Nuki-Bridge (TCP-Verbindungstest auf die Adresse aus `nukiGet`).
- Nach jedem Schreibbefehl zwei Abfragen (nach 1 s und 4 s, gezählt ab dem letzten Befehl); nach einer Offset-Änderung zusätzlich das Thermostat-Formular.
- Bei Fehlern wächst die Pause zwischen den Versuchen bis 30 s; Statusabfragen laufen nach 5 s in den Timeout. Nach drei Fehlrunden gilt die Zentrale als nicht erreichbar (`availability` aller Entitäten).
- Entitäten nur veröffentlichen, wenn sich der Wert ändert (Diffing), States `retain: true`.

## 5. Mapping Lupusec-Typ → Home Assistant

Testsystem: XT2 Plus, 61 Geräte. Spalte „Test": ✔ = am Testsystem vorhanden, – = ungetestet (Mapping nach Adapter-Wissen).

| Typ | Gerät | HA-Plattform | Test |
|---|---|---|---|
| 4 | Türkontakt | `binary_sensor` (door/window) | ✔ (8) |
| 5 | Wassersensor | `binary_sensor` (moisture) | ✔ (7) |
| 7 | Panic Button | `binary_sensor` | ✔ (1) |
| 9 | Bewegungsmelder | `binary_sensor` (motion) | ✔ (3) |
| 11 | Rauch-/Hitzemelder | `binary_sensor` (smoke) | ✔ (7) |
| 13 | CO-Melder | `binary_sensor` (carbon_monoxide) | ✔ (1) |
| 58 | Hitzemelder | `binary_sensor` (heat) | ✔ (1) |
| 39 | Glasbruchmelder | `binary_sensor` (vibration) | ✔ (1) |
| 19 | Glasbruchsensor | `binary_sensor` | – |
| 93 | Erschütterungssensor | `binary_sensor` (vibration) | ✔ (1) |
| 54 | Raumsensor | `sensor` (Temp., Feuchte, Druck, CO₂, Wind, Lärm) | ✔ (5) |
| 20 | Temperatursensor | `sensor` (temperature) | – |
| 78 | Lichtsensor | `sensor` (illuminance) | ✔ (2) |
| 24 / 53 | Power Switch | `switch` | ✔ (2) / – |
| 48 | Power Switch Meter | `switch` + `sensor` (power, energy) | ✔ (1) |
| 50 | Electric Meter | `sensor` (power, energy) | – |
| 66 | Dimmer | `light` (brightness) | ✔ (3) |
| 74 | Hue | `light` (brightness, hs, color_temp) | ✔ (6) |
| 76 | Rollladenrelais | `cover` (open/close/stop) | ✔ (1) |
| 79 | Heizkörperthermostat | `climate` (+ Ventil, Offset als `number`) | ✔ (1) |
| 57 | Nuki | `lock` | ✔ (1) |
| 22 / 23 / 45 / 46 | Statusanzeige / Sirenen | nur Diagnose-Entitäten | ✔ (1+4) / – |
| 26 | Repeater | nur Diagnose-Entitäten | – |
| 17 / 37 | Keypad Outdoor / Keypad | nur Diagnose-Entitäten | ✔ (1+1) |
| 81 | Smart Switch | nur Diagnose-Entitäten (Tasten später als `event`) | ✔ (1) |
| 52 | Universal-IR-Fernbedienung | je Appliance ein Gerät (`<ID>-a<N>`), je benannter Taste ein `button` (Freigabe `remote`); die Tasten ergeben sich aus den Namen im Panel | ✔ (1), Tasten live bestätigt |

Gemeinsame Diagnose-Entitäten je Gerät (`entity_category: diagnostic`): Batterie (`battery_ok`), Sabotage (`tamper_ok`), Signal (`rssi`), Erreichbarkeit (`reachable`), Bedingung (`cond_ok`).

### Zentrale

- `alarm_control_panel` je Bereich (Bereich 1 und 2). Befehle als Payloads `ARM_AWAY`, `ARM_HOME`, `ARM_NIGHT`, `DISARM` an das Command-Topic.
- Vorschlag Modus-Zuordnung (`mode_pc_aN`): 0 → disarmed, 1 → armed_away, 2 (Home1) → armed_home, 3 (Home2) → armed_night, 4 (Home3) → armed_custom_bypass. **Muss am Gerät verifiziert werden.**
- Zustand `triggered`, wenn `alarm_ex` den Bereich als ausgelöst meldet.
- Diagnose-`binary_sensor`: Batterie, Sabotage, Störung (`interference_ok`), Netzspannung (`ac_activation_ok`), GSM (`sig_gsm_ok`), Türkontakte geschlossen (`dc_ex`).

### Später (nicht v1)

- Bypass je Sensor als `switch` (entity_category `config`).
- Rollladen-Position (der Adapter setzt `level` über `deviceSwitchDimmerPost`; ohne Testgerät und ohne gesicherte Richtung nicht umgesetzt).
- Alarm-Log als `event`-Entität (`logsGet`).
- Tasten von Smart Switch/Keypad als `event`.

## 6. Nuki

Rohwerte der Zentrale: `nuki_state` 1 = gesperrt, 3 = entsperrt. „Tür offen" (0) entsteht nur durch die Verknüpfung mit einem Türkontakt (Nuki entsperrt **und** Kontakt offen → 0).
Befehle (`nuki_action` → `nukiCmd`): Öffnen 0 → 3, Abschließen 1 → 2, Aufschließen 3 → 1.

Umsetzung:
- `lock`-Entität mit `payload_lock`, `payload_unlock`, `payload_open`.
- Optional `nuki.door_sensor: <Geräte-ID>`: dann meldet der Lock „open", wenn entsperrt und Kontakt offen. Ohne Angabe nur locked/unlocked.
- Später: Auswahl des Türkontakts als `select`-Entität in HA.
- Befehle werden wiederholt, solange die Zentrale nicht `result=1` meldet (höchstens 10 Versuche und 30 s). Der Lock zeigt `locking`/`unlocking`, solange das Schloss läuft; `jammed` wird nicht gesetzt.
- Erreichbarkeit der Nuki-Bridge als Diagnose-Entität `connectivity` (keine Auswirkung auf `availability`).

## 7. MQTT-Schema

- Discovery: gerätebasiert (`homeassistant/device/lupusec2ha_<instanz>_<sichere-id>/config`, ein Gerät mit mehreren Komponenten).
- Zustände: `lupusec2ha/<instanz>/<sichere-id>/state` (ein JSON mit allen Werten des Geräts, retained).
- Befehle: `lupusec2ha/<instanz>/<sichere-id>/cmd/<name>` (z. B. `power`, `lock`, `arm1`, `ir`; retained Befehle werden ignoriert).
- Bridge-Status: `lupusec2ha/<instanz>/status` (`online`/`offline`, Last Will).
- `unique_id` je Entität aus Zentrale-Instanz + Geräte-ID + Datenpunkt; Geräte-ID stabil als `<Bereich>-<Zone, 3 Stellen>-<Typ, 2 Stellen>` (z. B. `1-046-74`); sie ist in HA die Seriennummer, die Panel-ID der Zentrale steht als Hardware-Version und wird für Befehle verwendet. `<sichere-id>` ersetzt Sonderzeichen durch `_`. IR-Geräte: `<ID der Fernbedienung>-a<N>`.
- Re-Publish der Discovery bei `homeassistant/status` = `online`.

## 7a. Entitäts-Policy und Kapselung für HA

Schichten: `core` (neutrales Gerätemodell mit allen Rohdaten) → deklarative Mapping-Tabelle (pro Typ: Plattform, device_class, Kategorie) → HA-Publisher (eine gerätebasierte Discovery-Nachricht je Gerät mit mehreren Komponenten, Pflichtfeld `origin`). `core` kennt weder MQTT noch HA.

| Kategorie | Beispiele | In HA |
|---|---|---|
| Hauptentitäten | Kontakt, Temperatur, Schalter, Lock, Alarmpanel | sichtbar |
| Diagnose | Batterie, Sabotage, Erreichbarkeit | `entity_category: diagnostic` |
| Technisch, nützlich | Signalstärke (`rssi`), `cond_ok` | Diagnose, `enabled_by_default: false` |
| Nur intern | `type`, `type_name`, `area`, `zone`, `status`, `alarm_status`, `logmsg`, Rohwerte wie `status_ex` | nicht veröffentlicht |

- Geräteinfo statt Entitäten: `model` = Typname, `identifiers` = Geräte-ID, `name` aus der Lupus-App, `via_device` = Zentrale.
- Unbekannte Typen: nur Diagnose-Entitäten, kein Roh-Dump.
- Option `expose_diagnostics` (Standard: true) schaltet die Diagnose-Entitäten ab.
- Entfernen eines Geräts: leere Nachricht auf dem Config-Topic, erst wenn es zehn Minuten lang in den Listen der Zentrale fehlt. `unique_id`s müssen über Updates stabil bleiben.
- Eine einmal angemeldete Entität bleibt, auch wenn ihr Wert vorübergehend fehlt (HA zeigt „unbekannt“). Das Config-Topic wird nur geleert und neu gesendet, wenn es eine Entität gar nicht mehr gibt (z. B. Freigabe abgeschaltet), denn das Leeren löscht in HA das Gerät samt Einstellungen.
- Geräteinfo `configuration_url`: Link zur Weboberfläche der Zentrale.

## 8. Konfiguration

Ein Schema für beide Betriebsarten. Docker: Umgebungsvariablen und optionale `config.yaml`; Add-on: dieselben Felder im Add-on-Formular.

```yaml
lupusec:
  host: 192.168.x.x          # Pflicht
  port: 80
  https: false
  username: admin
  password: ...              # nie als HA-Entität
  poll_interval: 1           # Sekunden
mqtt:
  host: core-mosquitto       # im Add-on automatisch über den Supervisor
  port: 1883
  username: ...
  password: ...
  base_topic: lupusec2ha
  discovery_prefix: homeassistant
instance: lupusec            # Teil der unique_id
nuki:
  door_sensor: RF:xxxxxxxx   # optional, siehe 6
```

Laufzeit-Einstellungen (später) als Konfigurations-Entitäten in HA: Poll-Intervall (`number`), Nuki-Türkontakt (`select`), Bypass (`switch`).

## 9. Sicherheit

- Broker mit Benutzer und ACLs, kein anonymer Zugriff.
- `lock` und `alarm_control_panel` nicht für Assist/MCP freigeben.
- Zugangsdaten der Zentrale nur aus Env/Konfiguration, nicht im Log.

## 10. Meilensteine

1. **M1 – Lesen (fertig):** Client, Parser, Polling, Discovery für alle Sensor- und Zentrale-Entitäten.
2. **M2 – Schreiben (fertig):** Alarmpanel, Schalter, Dimmer, Hue, Rollladen, Thermostat, Nuki und IR-Tasten. Live bestätigt bis auf den Rollladen (Bewegung nicht prüfbar). Zusätzlich: Erwartungswerte gegen Flackern, stabile Geräte-IDs (`<Bereich>-<Zone, 3 Stellen>-<Typ, 2 Stellen>`, zum Beispiel `1-046-74`; die Panel-ID steht als Hardware-Version), Aufräumen alter Discovery-Meldungen.
3. **M3 – Verpackung (Dateien fertig):** Docker-Image und Compose laufen produktiv. Add-on-Hülle (`addon/lupusec2ha`) und Image-Workflow liegen im Repository, das Add-on läuft in HAOS (live bestätigt).
4. **M4 – Community (fertig):** öffentliches Repo `github.com/schmupu/lupusec2ha`, Add-on-Image über GitHub Actions (`ghcr.io/schmupu/lupusec2ha-addon`), CI, Issue-Vorlagen für Testberichte je Gerätetyp, MIT-Lizenz.

## 11. Offene Punkte

- Modus-Zuordnung Home1–3 → HA-Zustände am Gerät prüfen (Scharf/Unscharf ist bestätigt).
- Rollladen: Das Panel meldet keine Position, daher nur Auf/Ab/Stop mit angenommenem Zustand.
