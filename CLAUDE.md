# CLAUDE.md

## 1. Schreibregel (wichtigste Regel, gilt immer)

Geschrieben wird **ausschließlich** in `schmupu/lupusec2ha` (GitHub). Dieses Repo
ist die Quelle.

Diese Repos dürfen **nicht** verändert werden, nur gelesen:

- `schmupu/lupusec2ha-integration` (GitHub)
- `schmupu/ioBroker.lupusec` (GitHub)
- alle Gitea-Repos

Verboten sind dort Commits, Pushes, Branches, Tags, Issues und Pull Requests.
Das gilt auch, wenn eine ältere Anleitung etwas anderes sagt.

Einzige Schreibstelle außerhalb dieses Repos ist das Wiki-Kapitel
„lupusec2ha adapter“ (siehe Regel 4).

## 2. Keine Geheimnisse

Das Repo ist **öffentlich**.

- Keine Passwörter, Alarm-Codes oder Tokens in Repo, Wiki, Logs, Tests oder Fehlerberichten.
- Keine internen Adressen: keine IP-Adressen, Hostnamen oder URLs aus dem Heimnetz.
- Keine Angaben zum Haus: keine echten Gerätenamen, Entity-IDs oder Automationsnamen.
- Testdaten sind erfunden. Ausgaben von `dump` und `tools/discovery-snapshot.mjs`
  enthalten echte Geräte-IDs und Namen und werden nicht eingecheckt.
- Die Payload von Alarm-Befehlen nie loggen, sie kann den Code enthalten.

## 3. Sprache

- Deutsch: Doku (`docs/`, diese Datei), Wiki, Antworten an den Nutzer.
- Englisch: Code, Kommentare, Commit-Nachrichten, `README.md`, `DOCS.md` und
  `CHANGELOG.md` des Add-ons.
- Add-on-Optionen: Übersetzungen in Deutsch und Englisch.

## 4. Wiki-Pflicht

- Nach **jeder** Änderung das BookStack-Kapitel „lupusec2ha adapter“
  (Buch „Home Assistant“) aktualisieren: betroffene Fachseiten, Teststatus (05),
  Änderungsverlauf (13), offene Punkte (14). Vorher ist die Änderung nicht fertig.
- Andere Kapitel bleiben unverändert, auch „lupusec2ha adapter-integration“.
- Zum Einstieg die Seiten 02, 03, 10 und 14 lesen. Bei Widerspruch gilt der Code.

## 5. Aufbau des Repos

| Pfad | Inhalt |
|---|---|
| `packages/core` | Zugriff auf die Zentrale: Client, Parser, Gerätemodell, Poller, Befehle. Kennt weder MQTT noch Home Assistant |
| `packages/daemon` | MQTT-Anbindung: Konfiguration, Mapping, Discovery, Publisher, Befehlsannahme, Erwartungswerte |
| `addon/lupusec2ha` | Hülle des HA-Add-ons: `config.yaml`, `DOCS.md`, `CHANGELOG.md`, Übersetzungen |
| `docs` | `ARCHITEKTUR.md` (Mapping, MQTT-Schema), `STEUERUNG.md` (Befehle) |
| `tools` | Vergleich der Discovery zweier Stände, Schalttest an der echten Zentrale |
| `.github/workflows` | `ci.yml` (Tests), `addon-image.yml` (Image bei Tag) |

## 6. Bauen und Testen

```bash
npm ci
npx tsc -b packages/core packages/daemon
npx vitest run
```

- Vor jedem Push müssen Typprüfung und alle Tests grün sein.
- Neues oder geändertes Verhalten bekommt einen Test, besonders bei Zeitlogik.
  Die Tests laufen gegen eine simulierte Zentrale (`packages/core/test/fakepanel.ts`).
- An der echten Zentrale nur nach Zustimmung im Einzelfall schalten.
  Alarm und Schloss nur, wenn der Nutzer vor Ort ist.

## 7. Release-Ablauf und Versionen

Eine neue Version und ein Tag entstehen nur auf ausdrücklichen Wunsch.
Pull Requests ebenso.

1. Die Version `X.Y.Z` an allen Stellen gleich setzen:
   - `addon/lupusec2ha/config.yaml` (`version`)
   - `packages/daemon/src/main.ts` (`VERSION`)
   - `package.json`, `packages/core/package.json`, `packages/daemon/package.json`
     (dort auch die Abhängigkeit `@lupusec2ha/core`), danach `package-lock.json`
     mit `npm install --package-lock-only` nachziehen
   - `README.md` (Zeile „Status“)
2. `addon/lupusec2ha/CHANGELOG.md` ergänzen.
3. Entitäten vergleichen: `tools/discovery-snapshot.mjs` für den alten und den neuen
   Stand, dann `tools/discovery-diff.mjs`. Bestehende Entitäten dürfen sich nicht ändern.
4. Nach `main` auf GitHub pushen und warten, bis `ci.yml` grün ist.
5. Tag `vX.Y.Z` auf GitHub setzen. `addon-image.yml` prüft, ob der Tag zur
   Add-on-Version passt, testet und veröffentlicht
   `ghcr.io/schmupu/lupusec2ha-addon` (`X.Y.Z` und `latest`, amd64 und arm64).
6. Wiki aktualisieren (Regel 4).

## 8. Technische Leitplanken

- `unique_id`, Entitäts-Keys und Geräte-Kennungen **nie** umbenennen. Sonst verlieren
  Nutzer Namen, Bereiche und Automationen, und der Umzug auf die Integration bricht.
- Entitäten nur hinzufügen. Entfernen nur nach Freigabe durch den Nutzer und mit
  Eintrag im `CHANGELOG.md`.
- `lock` und `alarm` sind standardmäßig aus und bleiben Opt-in über `controls`.
- `packages/core` importiert nichts aus dem Daemon, aus MQTT oder Home Assistant.
- Retained Befehle werden ignoriert, zu alte Befehle verworfen, nie verspätet ausgeführt.
- Templates in `discovery.ts` nicht ungeprüft ändern: Home Assistant sendet bei
  Lichtern die Helligkeit vor „ON“.

## 9. Fehler im Protokoll oder Mapping

`schmupu/lupusec2ha-integration` bildet dieses Add-on in Python nach. Bei jedem Fehler
im Protokoll der Zentrale oder im Mapping der Geräte:

1. Dort lesend prüfen, ob derselbe Fehler auch vorkommt.
2. Den Nutzer auf das Ergebnis hinweisen, mit Datei und Stelle.
3. Dort **nichts** ändern (Regel 1).

## 10. Subagenten und Modellwahl

- Das große Modell (z. B. Opus) plant, gibt Subagenten Ziel, betroffene Dateien und
  Grenzen vor und prüft das Ergebnis.
- Subagenten mit kleinerem Modell (z. B. Sonnet) nur für unkritische, klar abgegrenzte
  Aufgaben: Suchen im Code, Doku und Übersetzungen, Testdaten, einfache Tests.
- Kleine Aufgaben direkt erledigen, ohne Subagent.
- **Nicht** an kleinere Modelle geben: Alarm, Schloss, Alarm-Code, Protokoll der
  Zentrale, Mapping, `unique_id` und Keys, Zeitlogik und Erwartungswerte, Releases.
- Subagenten pushen nicht, setzen keine Tags, ändern das Wiki nicht und schalten
  nichts an der echten Zentrale.
- Vor dem Commit liest das große Modell den Diff selbst und lässt Typprüfung und alle
  Tests laufen. Die Zusammenfassung des Subagenten reicht nicht.
