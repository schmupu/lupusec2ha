# lupusec2ha – Steuerung (M2)

## Geräte-IDs

Ein Gerät wird in HA über `<Bereich>-<Zone, 3 Stellen>-<Typ, 2 Stellen>` erkannt, zum Beispiel `1-046-74`. Die ID der Zentrale (`ZS:2a4f01`) ändert sich, wenn ein Zigbee-Gerät sich neu im Netz anmeldet; Bereich, Zone und Typ bleiben. Die Zentralen-ID wird nur für Befehle verwendet und steht in HA als Seriennummer. Ändert man Bereich oder Zone eines Geräts in der Zentrale oder legt in einer Zone ein Gerät mit anderem Typ an, entsteht ein neues Gerät in HA. Einmalige Einträge unter einer alten ID räumt der Daemon beim Start ab. Zwei Geräte mit gleicher Kennung bekommen ein Suffix `-2`.

## Freigabe

`CONTROLS` (kommagetrennt) legt fest, welche Entitätstypen Befehle senden dürfen. Standard `switch,light,cover,climate,remote`. `lock` und `alarm` sind sicherheitsrelevant und nur auf ausdrückliche Einstellung aktiv. Leer = nur lesen. Nicht freigegebene Typen werden gar nicht erst in HA angelegt und Befehle darauf ignoriert.

## Geräte und Befehle

| Gerät | HA-Entität | Befehle |
|---|---|---|
| Funksteckdose, Power Switch, Dimmer, Hue | `switch` / `light` | an/aus; Helligkeit; Hue: Farbe (HS) und Farbtemperatur (2200–6500 K) |
| Rolladenrelais | `cover` | auf, zu, stopp (Position unbekannt, Anzeige angenommen) |
| Heizkörperthermostat | `climate` | Solltemperatur (4,5–30 °C, 0,5er-Schritte), Modus off/heat/auto |
| Nuki | `lock` + Button "Open door" | verriegeln, entriegeln, Tür öffnen |
| Zentrale | `alarm_control_panel` je Bereich | Disarm, Away, Home, Night, Custom Bypass |
| IR-Fernbedienung | je Appliance ein Gerät (`<ID>-a1` bis `-a5`), je Taste ein `button` (Freigabe `remote`) | Taste senden |

## IR-Fernbedienung

Die Fernbedienung hat bis zu 5 Appliances mit je 8 Tasten. Jede Appliance, die mindestens eine Taste mit Namen hat, wird ein eigenes HA-Gerät unterhalb der Fernbedienung (Seriennummer `<ID der Fernbedienung>-a<N>`). Die Tasten sind nicht fest einprogrammiert: Jede Taste mit einem Namen im Panel ist ein Button, Tasten ohne Namen oder mit `-` werden weggelassen. Vergibt man im Panel einen neuen Namen, entsteht beim nächsten Abruf ein neuer Button, ein geänderter Name benennt den Button um. Hat die Appliance keinen Namen, heißt sie `Appliance <N>`. Der Befehl ist `deviceDoUPICPost` mit der Tastennummer (Appliance N, Taste 1–8 = 16·N + Taste).

Hue-Farbmodus: Die Zentrale meldet, ob zuletzt Farbe oder Farbtemperatur gesetzt wurde. Das wird an HA als `color_mode` weitergegeben.

## Nuki-Status "open"

`NUKI_DOOR_LINKS=<Schloss>=<Kontakt>` verknüpft das Schloss mit einem Türkontakt, z. B. `1-036-57=1-006-04`. Als Kennung dient die Seriennummer, die HA am Gerät zeigt; die Panel-IDs (`NK:1ba3d1e4=RF:025b2510`) werden ebenfalls akzeptiert, mehrere Paare mit Komma. Ist das Schloss entriegelt und der Kontakt offen, steht der Lock auf `open`. Ohne Verknüpfung gibt es nur locked/unlocked.

Bedeutung der drei Zustände und Befehle: `locked` = verriegelt (Befehl Verriegeln), `unlocked` = entriegelt, die Tür ist aber noch zu (Befehl Entriegeln), `open` = Tür steht offen (nur mit Kontakt; der Befehl Öffnen zieht die Falle, damit die Tür aufgeht). Der Name des Geräts ist der Name, den das Schloss in der Lupusec hat.

## Befehlsfluss

- Topics: `lupusec2ha/<instanz>/<geräte-id>/cmd/<name>`; Namen: `power`, `brightness`, `color`, `colortemp`, `shutter`, `setpoint`, `thermomode`, `lock`, `arm1`, `arm2`.
- Retained Befehle werden ignoriert.
- Alle Schreibzugriffe laufen über dieselbe serielle Queue wie das Lesen (die Zentrale erlaubt nur eine Verbindung).
- `EXEC_MODE=latest` (Standard): Helligkeit, Farbe, Farbtemperatur, Solltemperatur und Ein/Aus werden sofort gesendet. Läuft für dasselbe Gerät und denselben Wert noch ein Befehl, wird nur der neueste Wert gemerkt und danach gesendet; ein gleicher wartender Wert entfällt. Das "an", das HA direkt nach einem Helligkeits- oder Farbwert schickt, entfällt, und ein "aus" verwirft wartende Helligkeits- und Farbwerte des Geräts. Geräte sind voneinander unabhängig, hängen aber an derselben Verbindung zur Zentrale (Befehle gehen vor wartenden Statusabfragen).
- `EXEC_MODE=debounce` (Verhalten bis 0.4.0): Werte werden `EXEC_DELAY_MS` nach dem letzten Wert gesendet.
- Nuki-Befehle werden bis zu 10 Mal im Sekundentakt wiederholt, bis die Zentrale `result=1` meldet.

## Erwartungswerte (kein Flackern)

Die Zentrale liefert den neuen Wert erst kurz nach dem Befehl, ein bereits laufender Poll kann noch den alten Wert zurückgeben. Damit der Schalter nicht kurz zurückspringt:

1. Ein Befehl legt die erwarteten Werte fest und veröffentlicht sofort den erwarteten Zustand.
2. Der erwartete Wert bleibt, bis die Zentrale ihn bestätigt (mit Toleranz bei Farbe und Temperatur) oder die Haltezeit endet (10 s, Nuki 30 s). Danach gilt wieder der Wert der Zentrale.
3. Schlägt der Befehl fehl, wird die Erwartung verworfen.

## Gemessene Laufzeiten

Drei Gerätelisten lesen: ca. 210 ms. Ein Dimmer- oder Hue-Befehl: ca. 1,2 s, ein Schaltbefehl ca. 1,1 s. Die Dauer liegt an der Zentrale, nicht am Daemon.

## Teststatus

## Alarm-Code

`ALARM_CODE` (Add-on: `alarm_code`) ist leer, wenn kein Code gewünscht ist. Mit Code fragt HA beim Unscharfschalten danach (Scharfschalten ohne Code); die Zentrale selbst kann über ihre Schnittstelle keinen Code prüfen. HA reicht den Code mit dem Befehl durch (`code: REMOTE_CODE`, `command_template` mit `tojson`), der Daemon vergleicht ihn. Nach fünf falschen Codes ist das Unscharfschalten fünf Minuten gesperrt (auch mit richtigem Code); ein richtiger Code setzt den Zähler zurück, ein fehlender Code zählt nicht. Die Befehls-Payload wird bei einem Fehler nicht ins Log geschrieben. Der Code steht nicht in der Discovery-Nachricht. Ein reiner `DISARM`-Befehl ohne Code wird bei gesetztem Code abgelehnt. Wer direkt auf die Befehls-Topics schreiben darf und den Code kennt, kann trotzdem unscharf schalten; deshalb gehören Befehls-Topics in die ACL des Brokers, und zwar für Lesen und Schreiben: Der Code geht im Klartext in der Befehls-Nachricht über MQTT, wer die Topics mitlesen darf, sieht ihn. Bei einem Broker auf einem anderen Rechner TLS verwenden. Der Code schützt nur das Unscharfschalten; Scharfschalten und der Wechsel in einen anderen Scharf-Modus brauchen keinen Code. Mindestens sechs Zeichen verwenden, die Sperre ist eine Bremse, kein Schloss. Ein Code mit führender Null gehört in der YAML-Datei in Anführungszeichen.

## Kennungen

In HA zeigt die „Seriennummer“ eines Geräts die stabile Kennung `<Bereich>-<Zone>-<Typ>` (zum Beispiel `1-036-57`), die „Hardware-Version“ die Kennung der Zentrale (`NK:1ba3d1e4`). Die stabile Kennung bleibt beim Neuanlernen mit gleicher Zone gleich; ändert man Bereich oder Zone in der Lupusec, entsteht in HA ein neues Gerät. Für die Nuki-Verknüpfung gelten beide.

Live bestätigt (XT2 Plus): Funksteckdose, LED Helligkeit/Farbe/Farbtemperatur, Thermostat Solltemperatur, Nuki-Schloss, Alarmpanel und IR-Tasten. Rolladen: Befehle werden ohne Fehler gesendet, die Bewegung ist nicht bestätigt (nicht testbar). Bekannt: Power Switch 1/2 und der ungekoppelte Smart Switch liefern keinen verlässlichen Zustand.
