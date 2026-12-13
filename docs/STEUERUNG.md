# lupusec2ha – Steuerung (M2)

## Geräte-IDs

Ein Gerät wird in HA über `<Bereich>-<Zone, 3 Stellen>-<Typ, 2 Stellen>` erkannt, zum Beispiel `1-046-74`. Die ID der Zentrale (`ZS:2a4f01`) ändert sich, wenn ein Zigbee-Gerät sich neu im Netz anmeldet; Bereich, Zone und Typ bleiben. Die Zentralen-ID wird nur für Befehle verwendet und steht in HA als Seriennummer. Ändert man Bereich oder Zone eines Geräts in der Zentrale oder legt in einer Zone ein Gerät mit anderem Typ an, entsteht ein neues Gerät in HA. Einmalige Einträge unter einer alten ID räumt der Daemon beim Start ab. Zwei Geräte mit gleicher Kennung bekommen ein Suffix `-2`.

## Freigabe

`CONTROLS` (kommagetrennt) legt fest, welche Entitätstypen Befehle senden dürfen. Standard `switch,light,cover,climate,remote`. `lock` und `alarm` sind sicherheitsrelevant und nur auf ausdrückliche Einstellung aktiv. Leer = nur lesen. Nicht freigegebene Typen werden gar nicht erst in HA angelegt und Befehle darauf ignoriert.

## Geräte und Befehle

| Gerät | HA-Entität | Befehle |
|---|---|---|
| Funksteckdose, Power Switch, Dimmer, Hue | `switch` / `light` + `number` „Switch-on time“ | an/aus; Helligkeit; Hue: Farbe (HS) und Farbtemperatur (2200–6500 K); Einschaltdauer 0–180 min |
| Rolladenrelais | `cover` | auf, zu, stopp (Position unbekannt, Anzeige angenommen) |
| Heizkörperthermostat | `climate` + `number` „Temperature offset“ | Solltemperatur (4,5–30 °C, 0,5er-Schritte), Modus off/heat/auto, Offset −2,5 bis 2,5 °C |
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

- Topics: `lupusec2ha/<instanz>/<geräte-id>/cmd/<name>`; Namen: `power`, `brightness`, `color`, `colortemp`, `pd`, `shutter`, `setpoint`, `offset`, `thermomode`, `lock`, `ir`, `arm1`, `arm2`.
- Retained Befehle werden ignoriert.
- **Zwei Spuren (ab 0.5.0):** Die Zentrale bedient mehrere Verbindungen gleichzeitig (gemessen an der XT2 Plus, siehe unten). Statusabfragen laufen streng nacheinander auf einer Verbindung, Befehle daneben auf bis zu vier eigenen. Befehle verschiedener Geräte laufen gleichzeitig, Befehle desselben Geräts nacheinander in der Reihenfolge ihres Eingangs.
- Helligkeit, Farbe, Farbtemperatur, Solltemperatur, Offset und Ein/Aus werden sofort gesendet. Läuft für dasselbe Gerät und denselben Wert noch ein Befehl, wird nur der neueste Wert gemerkt und danach gesendet; ein gleicher wartender Wert entfällt. Das "an", das HA direkt nach einem Helligkeits- oder Farbwert schickt, entfällt, und ein "aus" verwirft wartende Helligkeits- und Farbwerte des Geräts. (Den Modus `debounce` und die Optionen `EXEC_MODE`/`EXEC_DELAY_MS` gibt es seit 0.5.0 nicht mehr.)
- **Verfall:** Ein Befehl, der nicht binnen 10 s gestartet werden konnte, wird verworfen und nicht verspätet ausgeführt (Nuki: 20 s, weil ein Schlossbefehl auf den vorigen warten muss).
- **Nuki:** Die Zentrale antwortet erst, wenn das Schloss fertig ist (gemessen 9,7 bis 13,8 s). Eine Anfrage darf 30 s dauern. Meldet die Zentrale nicht `result=1`, wird im Sekundentakt wiederholt, höchstens 10 Mal und höchstens 30 s lang.
- **Einschaltdauer (`pd`):** Die Zentrale speichert sie nicht. Der Daemon merkt sie sich je Gerät, schickt sie mit jedem "an" (auch mit Farbe und Farbtemperatur) mit und liest sie nach einem Neustart aus dem eigenen, im Broker gehaltenen Zustand wieder ein.

## Erwartungswerte (kein Flackern)

Die Zentrale liefert den neuen Wert erst kurz nach dem Befehl, ein bereits laufender Poll kann noch den alten Wert zurückgeben. Damit der Schalter nicht kurz zurückspringt:

1. Ein Befehl legt die erwarteten Werte fest und veröffentlicht sofort den erwarteten Zustand.
2. Solange der Befehl läuft, gilt nichts, was die Zentrale meldet, als Bestätigung: Sie meldet dann noch den Zustand von vor dem Befehl, und der kann zufällig dem erwarteten gleichen (läuft „an“ noch und wartet „aus“ schon, meldet sie „aus“). Danach bleibt der erwartete Wert, bis die Zentrale ihn bestätigt (mit Toleranz bei Farbe und Temperatur) oder die Haltezeit endet (10 s; Helligkeit und Farbe 15 s; Nuki 45 s). Danach gilt wieder der Wert der Zentrale.
3. Schlägt der Befehl fehl, wird die Erwartung verworfen. Hat ein neuerer Befehl dieselbe Erwartung inzwischen ersetzt, bleibt dessen Wert stehen.

Gemessen: Nach dem Schalten steht der neue Zustand in der Liste, sobald die Zentrale den Befehl beantwortet hat. Nach dem Dimmen zeigt die Liste die neue Helligkeit erst nach rund 5 s, "an" über den Dimmbefehl nach rund 7 s. Den neuen Schloss-Zustand meldet sie mehr als 6 s nach Befehlsende.

## Schloss: Zustände

Während das Schloss läuft, steht der Lock auf `locking` oder `unlocking` (auch beim Öffnen: Die HomeKit-Bridge von HA kennt `opening` und `open` nicht und zeigt dafür in Apple Home „unbekannt“; aus demselben Grund ist die Verknüpfung `NUKI_DOOR_LINKS` mit Apple Home nicht zu empfehlen). Meldet die Zentrale Erfolg, zeigt er das Ergebnis (`locked`/`unlocked`), bis die Zentrale es selbst meldet; nach "Öffnen" gilt sofort wieder der Wert der Zentrale. Bestätigt das Schloss nicht, gilt der Wert der Zentrale (`jammed` wird nicht gesetzt, weil die Zentrale keinen Grund nennt).

## Gemessene Laufzeiten

Stand 13.12.2026, XT2 Plus mit 55 Geräten:

| Messung | Ergebnis |
|---|---|
| Komplette Statusabfrage (4 Requests) | rund 150 ms |
| Schalten (`haExecutePost`) | 1,02–1,03 s |
| Schalten über `deviceSwitchPSSPost` | 1,13 s und 2,13 s, also nicht schneller |
| Dimmen (`deviceSwitchDimmerPost`) | 1,1–1,3 s, bei schnellen Folgen bis 2,3 s |
| Alarm scharf/unscharf | 0,1–0,4 s |
| Nuki verriegeln / entriegeln | 9,7 s / 12,5 s |
| Statusabfragen, während ein Befehl läuft (zweite Verbindung) | wie im Leerlauf |
| Zwei Befehle gleichzeitig auf zwei Verbindungen | beide fertig nach 1,16 s |

Die Dauer eines Befehls liegt an der Zentrale, nicht am Daemon; einen schnelleren Endpunkt gibt es nicht. Die Lese-Endpunkte antworten auch ohne Token, mit HTTPS kostet der erste Verbindungsaufbau rund 0,4 s.

## Teststatus

## Alarm-Code

`ALARM_CODE` (Add-on: `alarm_code`) ist leer, wenn kein Code gewünscht ist; dann fragt nichts danach. Mit Code fragt HA bei jedem Wechsel danach (scharf, unscharf, von einem Scharf-Modus in einen anderen); die Zentrale selbst kann über ihre Schnittstelle keinen Code prüfen. HA reicht den Code mit dem Befehl durch (`code: REMOTE_CODE`, `command_template` mit `tojson`), der Daemon vergleicht ihn. Nach fünf falschen Codes sind die Alarm-Befehle fünf Minuten gesperrt (auch mit richtigem Code); ein richtiger Code setzt den Zähler zurück, ein fehlender Code zählt nicht. Die Befehls-Payload wird bei einem Fehler nicht ins Log geschrieben. Der Code steht nicht in der Discovery-Nachricht. Ein Befehl ohne Code wird bei gesetztem Code abgelehnt. Wer oder was die Anlage über HA schaltet, muss den Code dann mitgeben: Automationen mit `code:`, die HomeKit-Bridge nur über ihre YAML-Option `entity_config` → `code` (Apple Home selbst kann keinen Code eingeben). Wer direkt auf die Befehls-Topics schreiben darf und den Code kennt, kann trotzdem schalten; deshalb gehören Befehls-Topics in die ACL des Brokers, und zwar für Lesen und Schreiben: Der Code geht im Klartext in der Befehls-Nachricht über MQTT, wer die Topics mitlesen darf, sieht ihn. Bei einem Broker auf einem anderen Rechner TLS verwenden. Bis 0.4.6 galt der Code nur für das Unscharfschalten. Mindestens sechs Zeichen verwenden, die Sperre ist eine Bremse, kein Schloss. Ein Code mit führender Null gehört in der YAML-Datei in Anführungszeichen.

## Kennungen

In HA zeigt die „Seriennummer“ eines Geräts die stabile Kennung `<Bereich>-<Zone>-<Typ>` (zum Beispiel `1-036-57`), die „Hardware-Version“ die Kennung der Zentrale (`NK:1ba3d1e4`). Die stabile Kennung bleibt beim Neuanlernen mit gleicher Zone gleich; ändert man Bereich oder Zone in der Lupusec, entsteht in HA ein neues Gerät. Für die Nuki-Verknüpfung gelten beide.

Live bestätigt (XT2 Plus): Funksteckdose, LED Helligkeit/Farbe/Farbtemperatur, Thermostat Solltemperatur, Nuki-Schloss, Alarmpanel und IR-Tasten. Rolladen: Befehle werden ohne Fehler gesendet, die Bewegung ist nicht bestätigt (nicht testbar). Bekannt: Power Switch 1/2 und der ungekoppelte Smart Switch liefern keinen verlässlichen Zustand.
