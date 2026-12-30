# ADR 0004 – Datenmodell, Zeitreihen und Migrationen

- **Status:** Akzeptiert (18.10.2026)
- **Datum:** 17.10.2026
- **Bezug:** Auftrag §6.3, ADR 0001 §6 (Probe-Historie migrieren), ADR 0003, `docs/analysis/legacy-core.md` §4

## Kontext

Widgets wie „Status gesamt“ oder „Was braucht Aufmerksamkeit“ funktionieren
nur plugin-übergreifend, wenn alle Plugins in ein gemeinsames Modell
schreiben. Zeitreihen müssen in SQLite passen (kein externer DB-Server) und
nach Auftrag abgestuft aufbewahrt werden: Rohdaten 48 h, 5-Minuten-Mittel
30 Tage, Stundenmittel 1 Jahr, einstellbar.

## Optionen

| Option | Bewertung |
|---|---|
| **Eine Entitätstabelle mit `kind` + JSON-Attributen, getrennte Tabellen für Metriken, Alarme, Audit** | ein Modell für alle Plugins, einfache Abfragen über alle Plugins; Plugin-Details in `attrs` (per Zod typisiert) |
| Eine Tabelle je Kern-Entität | strenger typisiert, aber zehn fast gleiche Tabellen und Joins für jede Übersicht |
| Zeitreihen in separater DB (InfluxDB, Prometheus) | mehr Betrieb, widerspricht „kein externer DB-Server“ |

## Entscheidung

**Eine SQLite-Datei** (`/data/rxf-admin-v2.db`, WAL, `foreign_keys = ON` auf
jeder Verbindung – Lehre #5) mit diesen Bereichen:

### Konten und Sitzungen (Details ADR 0005)

`users`, `user_passwords`, `user_totp`, `user_webauthn_credentials`,
`user_backup_codes`, `sessions`, `login_attempts`, `setup_state`.

### Instanz und Plugins

| Tabelle | Wichtige Spalten |
|---|---|
| `settings` | `key`, `value_json` (Instanzname, Zeitzone, Sprache, Aufbewahrung) |
| `plugin_instances` | `id` (UUID), `plugin_id`, `name`, `status` (`draft`/`active`/`paused`), `config_json` (ohne Secrets), `actions_json` (freigeschaltete Aktionen), `tls_pins_json`, `created_by`, `created_at`, `updated_at` |
| `secrets` | `instance_id`, `slot`, `field`, `ciphertext`, `iv`, `tag`, `key_id`, `updated_at` (ADR 0006) |
| `p_<plugin>_*` | plugin-eigene Tabellen, immer mit `instance_id` und `ON DELETE CASCADE` |

### Normalisierte Entitäten

| Tabelle | Spalten |
|---|---|
| `entities` | `id` (INTEGER), `instance_id`, `kind`, `external_id`, `name`, `status`, `status_reason`, `last_seen`, `parent_id`, `attrs_json`, `updated_at`; eindeutig `(instance_id, kind, external_id)` |
| `entity_links` | `from_id`, `to_id`, `relation` (`runs-on`, `backed-up-by`, `exposes`, `same-as`), `source` (`auto`/`user`) |

- `kind` ∈ `Host`, `Guest`, `NetworkDevice`, `Client`, `Service`
  (`attrs.endpoint` für Endpunkte), `Backup`, `Certificate`, `StoragePool`.
  `Alert` und `Metric` aus dem Auftrag sind eigene Tabellen (unten), weil sie
  andere Zugriffsmuster haben.
- `status` ∈ `ok`, `warn`, `crit`, `unknown`, `paused`. Jede Entität trägt
  über die Instanz `pluginId`, dazu `externalId` und `lastSeen` (Auftrag §6.3).
- `attrs_json` folgt einem Zod-Schema je `kind` (Kern-Felder) plus einem
  optionalen Plugin-Teil; der Kern validiert beim Schreiben.
- `entity_links` verbindet Plugins ohne harte Abhängigkeit: PBS-Gruppe ↔
  PVE-Gast, Cloudflare-Ingress ↔ Uptime-Check, Docker-Host ↔ PVE-Gast.
  `auto`-Links werden über stabile Merkmale (VMID, MAC, Hostname)
  vorgeschlagen, `user`-Links setzt der Admin.

### Zeitreihen

| Tabelle | Inhalt | Standard-Aufbewahrung |
|---|---|---|
| `metric_series` | `id`, `entity_id`, `name` (`cpu.util`, `uptime.response_ms` …), `unit` | – |
| `metric_raw` | `series_id`, `ts` (Unix-ms), `value` – `WITHOUT ROWID`, PK `(series_id, ts)` | 48 h |
| `metric_5m` | `series_id`, `bucket`, `avg`, `min`, `max`, `count` | 30 Tage |
| `metric_1h` | dto. | 365 Tage |

- Ein Hintergrundjob aggregiert alle 5 min abgeschlossene Buckets
  (idempotent über `INSERT … ON CONFLICT DO UPDATE`) und löscht danach
  abgelaufene Zeilen in kleinen Batches. Aufbewahrung je Stufe ist in
  `settings` einstellbar.
- Abfragen wählen die Stufe nach Zeitfenster (≤ 48 h roh, ≤ 30 Tage 5 min,
  sonst 1 h) und liefern höchstens ~1.000 Punkte je Serie.
- Schreiben gebündelt in einer Transaktion je Collector-Lauf.

**Größenabschätzung** für 300 Serien mit 30-s-Takt: roh 300 × 5.760 ≈ 1,7 Mio.
Zeilen (~40 MB), 5 min 300 × 8.640 ≈ 2,6 Mio. (~90 MB), 1 h 300 × 8.760 ≈
2,6 Mio. (~90 MB), zusammen ~220 MB. Das war mit ~25–35 Byte je Zeile
gerechnet; der Lasttest unten hat die Annahme ersetzt.

**Gemessen (D11, 23.12.2026):** 25 Byte je Zeile in `metric_raw`, 46 Byte in
`metric_5m` und `metric_1h`. Das sind bei voller Aufbewahrung und 60-s-Takt
rund 0,9 MB je Serie; wird eine Proxmox-Instanz dauernd angesehen (10-s-Takt),
rund 1,2 MB. 500 Gäste mit fünf Plugins (1.824 Serien, 32 Mio. Zeilen) belegen
1,4 GB. Weitere Werte in ADR 0009.

### Alarme

| Tabelle | Inhalt |
|---|---|
| `alert_rules` | Regel (Schwellwert, Ausfall, Ablauf), Ziel (Entitäts-Filter), Dauer, Schwere, Ruhezeiten, Wiederholung, Kanäle; Herkunft (`template:<plugin>/<id>` oder `user`) |
| `alert_state` | je Regel × Entität: `state` (`ok`/`pending`/`firing`), `since`, `last_notified_at`, `ack_by` – **persistiert**, damit ein Neustart weder doppelt noch gar nicht alarmiert (Befund in `legacy-core.md` §3) |
| `alert_events` | Historie: ausgelöst, bestätigt, behoben |

### Audit-Log

`audit_events`: `ts`, `actor_user_id`, `actor_ip`, `event`
(`auth.login`, `instance.updated`, `action.run` …), `target_type`,
`target_id`, `instance_id`, `details_json` (nie Secrets), `result`.
Persistent (Unterschied zum Ringpuffer im Altcode), Aufbewahrung Standard
365 Tage, Filter und Export als CSV/JSON.

### Boards

`boards`: `id`, `user_id`, `name`, `position`, `layouts_json`
(`{ lg: […], md: […], sm: […] }`, je Eintrag Widget-Typ, Instanz,
Position, Größe S/M/L/XL, Einstellungen), `version`, `updated_at`.
Vorlagen liegen im Code; Export/Import nutzt dasselbe JSON-Schema.

### Migrationen

- Kern: `drizzle-kit generate` erzeugt versionierte SQL-Dateien, die beim
  Start in einer Transaktion laufen. Jede Migration hat einen Test, der eine
  Datenbank im Vorgängerstand anlegt und hochmigriert.
- Plugins: eigene SQL-Dateien im Plugin-Paket, ausgeführt vom Kern-Migrator
  mit eigener Versionsspalte je Plugin; Tabellennamen müssen mit `p_<id>_`
  beginnen (geprüft).
- Vor jeder Migration legt der Kern eine Sicherung per SQLite-`VACUUM INTO`
  an (`/data/backups/pre-migration-<version>.db`).

### Import aus v1 (Phase 9)

Ein Kommando `rxf import-v1 --db <pfad> --env <pfad>` liest die alte Datei
**nur lesend** (`?mode=ro`), überführt ENV und `app_settings` in
Plugin-Instanzen (Secrets verschlüsselt) und `probe_history`/
`service_incidents` in Uptime-Serien und Alarmhistorie (Abbildung in
`docs/integrations/uptime.md`). Konten werden nicht übernommen (ADR 0001).

## Folgen

- Plugin-Daten, die nicht ins Kernmodell passen (z. B. PBS-Snapshots,
  Anruflisten), liegen in `attrs_json` oder in `p_<id>_*`-Tabellen.
- Die Datenbankdatei heißt anders als in v1 (`rxf-admin-v2.db`), damit eine
  Verwechslung beim Backup ausgeschlossen ist.
- `docs/OPERATIONS.md` beschreibt Backup (`.backup`/`VACUUM INTO` plus
  separater Sicherung des Master-Schlüssels, ADR 0006) und Restore.

## Nachtrag: Umsetzung in Phase 4.4b (17.11.2026)

- **`entities`** hat zusätzlich `collector_id`. Ein Schnappschuss betrifft nur die Entitäten
  seines eigenen Collectors.
- **Fehlende Entitäten** werden nach 2 × Hintergrundintervall des Collectors `unknown` mit
  Grund `MISSING`. Gelöscht werden sie nicht. Eine Aufräumregel, etwa für entfernte
  Uptime-Checks, ist noch offen.
- **Links** stehen im Nachtrag „Entitäts-Links“. `parent_id` ist nicht umgesetzt.
- **Schreiben:** Der Kern prüft jeden Schnappschuss vor dem Schreiben:
  - Art und Status (`paused` setzt nur der Kern)
  - Längen und Code-Format von `statusReason`
  - `attrs` höchstens 16 KB
  - keine doppelten Entitäten
  - Metriken nur für Entitäten desselben Schnappschusses

  Ein ungültiger Schnappschuss schreibt nichts und zählt als fehlgeschlagener Lauf. Schemas je
  `kind` für `attrs` kommen mit den Widgets, die sie lesen.
- **Zeitreihen:** Auch `metric_5m` und `metric_1h` sind `WITHOUT ROWID`. Der
  Primärschlüssel `(series_id, …)` deckt alle Abfragen. drizzle kennt die Option nicht, sie
  steht deshalb von Hand in `0003_metrics.sql`. Gelöscht wird je Serie über den
  Primärschlüssel, ohne zusätzlichen Index auf `ts`.
- **Verdichtung** ohne eigenen Zustand: Sie rechnet ab dem neuesten gespeicherten Bucket neu.
  Das ist idempotent und holt nach einem Neustart Lücken nach, solange die Rohdaten noch da
  sind.
- **Aufbewahrung:** 48 h / 30 Tage / 365 Tage, einstellbar seit Schritt B6 (unten).
- **Abfrage** `GET /api/metrics/series/:id/points`: Die Stufe richtet sich nach dem
  Zeitfenster. Das Ergebnis hat höchstens ~1.000 Punkte mit Mittel, Minimum und Maximum je
  Punkt. **Ersetzt** durch den Nachtrag vom 30.12.2026.

## Nachtrag: Audit-Ansicht, Umsetzung in Schritt B5 (23.12.2026)

- **Lesen** (`GET /api/audit`, nur `admin`): 50 Einträge je Seite, neueste zuerst, Fortsetzung über die Id. Filter
  nach Bereich (erster Teil des Ereignisnamens), Ergebnis, Konto und Zeit.
- **Export** (`GET /api/audit/export`): dieselben Filter, CSV (Komma, UTF-8 mit BOM, Zeiten in ISO 8601 UTC) oder
  JSON, in Blöcken gelesen. Text, den eine Tabellenkalkulation als Formel ausführen würde, bekommt ein Hochkomma
  davor, auch hinter `;`, weil Excel auf Deutsch dort trennt. Jeder Export steht selbst im Log und bricht ab,
  sobald die Sitzung endet.
- **Unbekannte Benutzernamen** stehen nicht im Log, nur `unknownUser`: Im Namensfeld landet auch mal ein Passwort.
- **Aufbewahrung:** 365 Tage fest im Code, gelöscht im selben 5-Minuten-Lauf wie die Zeitreihen. Sie bleibt
  fest, damit niemand über die Einstellungen eigene Spuren löscht. Springt die Uhr des Hosts um mehr
  als ein Jahr vor, löscht der nächste Lauf zu viel. Das ist akzeptiert, die Sicherung (`docs/OPERATIONS.md`) fängt es auf.

## Nachtrag: Instanz-Einstellungen, Umsetzung in Schritt B6 (23.12.2026)

- **Tabelle `settings`** (`0007_settings`): ein Schlüssel je Einstellung (`name`, `timeZone`, `retentionDays`), Wert
  als JSON. Fehlt ein Schlüssel, gilt der Standard aus dem Code. Die Sprache folgt mit der englischen Oberfläche.
  Secrets gehören nicht hierher (ADR 0006).
- **Ändern** (`PUT /api/settings`): nur `admin`, mit Re-Auth, weil eine kürzere Frist Verlauf endgültig löscht. Im
  Audit-Log stehen alter und neuer Wert.
- **Aufbewahrung in Tagen:** Rohwerte 1–14, 5-Minuten-Werte 14–90, Stundenwerte 90–1095. Die Bereiche berühren
  sich nur, damit eine gröbere Stufe immer mindestens so weit zurückreicht wie die feinere.
- **Löschen** in Scheiben je Serie und Lauf, damit eine stark verkürzte Frist den Server nicht blockiert.
- **Verdichtung** jetzt je Serie über den Primärschlüssel statt über die ganze Tabelle. Buckets in der Zukunft
  (die Uhr lief kurz vor) halten sie nicht mehr an: Bisher lief dann nur das Löschen weiter, und Rohwerte gingen
  unverdichtet verloren. Ein Bucket wird nie durch einen aus weniger Werten ersetzt.
- **Abfrage:** Sind die Zeilen einer Stufe am Anfang des Fensters schon abgelaufen, antwortet die nächstgröbere.
- **Zeitzone:** gilt für die Zeitangaben der Oberfläche; ohne Angabe die des Geräts. Der CSV-Export bleibt in UTC,
  Plugin-Widgets zeigen Datumsangaben weiter in der Zone des Geräts.
- **Anmeldeseite:** zeigt den Namen der Instanz nicht, er geht erst nach dem Passwort an den Browser.

## Nachtrag: Alarm-Kern, Umsetzung in Schritt B7 (23.12.2026)

- **Tabellen** (`0008_alerts`): Bedingung und Dauer einer Regel stehen als JSON in `alert_rules.config_json`.
  Ruhezeiten, Wiederholung und Kanäle (B8) passen dort ohne weitere Migration hinein. `alert_state` hat nur Zeilen,
  solange eine Bedingung gilt (`pending` oder `firing`); `ok` heißt: keine Zeile. `last_notified_at` folgt mit den
  Kanälen. Ohne `entity_id` gilt ein Alarm der Instanz selbst (für B9).
- **Auswertung** nach jedem Schnappschuss einer Instanz und nach jeder Regeländerung, ohne eigenen Zeitgeber. Ein
  Alarm löst aus, wenn die Bedingung über die ganze Dauer **beobachtet** wurde: Bei „> 180 s“ und einem Takt von 60 s
  (±10 %) ist das die vierte oder fünfte Abfrage in Folge. Er endet mit der ersten Abfrage, die die Bedingung nicht mehr zeigt.
- **Regelarten:**
  - *Ausfall:* Entitäten der gewählten Arten sind `crit`. `unknown` lässt den Alarm, wie er ist. Fehlende
    (`MISSING`), pausierte und entfernte Ziele beenden ihn. Gründe auf `_EXPIRING` und `_EXPIRED` zählen nicht mit,
    die meldet die Ablaufregel.
  - *Schwellwert:* neuester Wert einer Metrik. Meldet das Gerät sie nicht mehr, endet der Alarm.
  - *Ablauf:* Metriken, deren Name auf `days_left` endet. Der Alarm bleibt, wenn das Ziel nicht erreichbar ist.
- **Mitgelieferte Regeln** mit den Werten aus v1: Ausfall > 180 s (kritisch), Ablauf < 14 Tage (Warnung). Admins
  können sie ändern und abschalten, nicht entfernen. Vorlagen je Plugin folgen in B9.
- **Rechte:** Alarme und Verlauf lesen alle, übernehmen ab `operator`, Regeln nur `admin` (im Audit-Log). Wer einen
  Alarm übernommen hat, steht im Verlauf (`alert_events`, 365 Tage).
- **Grenze:** Ist ein Gerät nicht erreichbar, bleiben seine Alarme stehen, und es entsteht kein neuer. Den Alarm
  „Instanz nicht erreichbar“ bringt B9. Wird eine Integration entfernt, enden ihre Alarme ohne Eintrag im Verlauf.

## Nachtrag: Zustellung an Kanäle, Umsetzung in Schritt B8 (23.12.2026)

- **Tabelle** `alert_deliveries` (`0009_alert_deliveries`): je Kanal und Verlaufseintrag eine Zeile, bis der Kanal die
  Nachricht angenommen hat. Sie entsteht in derselben Transaktion wie der Alarm, geht also bei einem Absturz nicht
  verloren.
- **Mindestens einmal:** Stirbt der Prozess zwischen Annahme und Löschen der Zeile, kommt die Nachricht doppelt. Das
  ist besser als ein verlorener Alarm.
- **Inhalt:** ausgelöste und behobene Alarme aller Regeln an jeden aktiven Kanal. Übernahmen werden nicht gemeldet.
  Alles, was gerade wartet, kommt in eine Nachricht (höchstens 50 Zeilen). Je Kanal geht höchstens eine Nachricht
  pro Minute raus, damit ein flatternder Wert das Postfach nicht sperrt.
- **Namen aus Geräten** werden für die Nachricht auf eine Zeile und 80 Zeichen gekürzt, Links darin entschärft.
- **Wiederholung:** nach 1, 2, 4 … Minuten, höchstens alle 60 Minuten. Neue Alarme warten die laufende Pause mit ab,
  damit ein falsches Passwort nicht zur Kontosperre führt. Nach 24 Stunden gibt der Kern auf. Ändert ein Admin den
  Kanal, folgt sofort ein neuer Versuch. Pausieren, Ändern und Entfernen brechen einen laufenden Versand ab.
- **Zustand:** Solange Nachrichten nach einem Fehlversuch warten, meldet die Instanz `failing`.
- **Entfallen gegenüber dem Entwurf:** `last_notified_at`. Ruhezeiten, Erinnerungen an offene Alarme und Kanäle je
  Regel gibt es nicht; v1 hat sie auch nicht.

## Nachtrag: Alarmvorlagen, Umsetzung in Schritt B9 (23.12.2026)

- **Regelart `instance`:** meldet Probleme der Integration selbst. `alert_state.entity_id` ist dann leer. Mitgeliefert
  sind diese Regeln, alle kritisch:

  | Regel | Bedingung | Dauer |
  |---|---|---|
  | `core/failing` | der letzte Lauf eines Collectors ist fehlgeschlagen (auch bei offenem Circuit Breaker) | 5 min |
  | `core/stopped` | die Integration startet nicht, z. B. wegen ungültiger Konfiguration | sofort |
  | `core/certificate-changed` | gepinntes Zertifikat passt nicht mehr | sofort |
  | `core/credentials-rejected` | das Gerät lehnt die Zugangsdaten ab (`CredentialsRejectedError`, seit C6) | sofort |
  | `core/insecure` | der Zugang erlaubt mehr als nötig (`ExcessiveAccessError`), z. B. `PROXY_TOO_PERMISSIVE` | sofort |

- **Beobachtet** heißt auch hier: Es zählen nur fehlgeschlagene Läufe, nicht die verstrichene Zeit. Ein guter Lauf
  eines anderen Collectors verdeckt den Fehler nicht, das gilt jetzt auch für `health`. Direkt nach einem Neustart
  ist nichts bekannt, laufende Alarme bleiben dann stehen.
- **Ausfallregeln** können statt `crit` auch `warn` prüfen (`status: 'warn'`). Wird es schlimmer, bleibt die Warnung
  stehen, und die kritische Regel meldet zusätzlich. Direkt bei `crit` beginnt keine Warnung.
- **Vorlagen je Plugin** stehen als Daten in `manifest.json` (`alerts`), nicht wie im Entwurf im Server-Vertrag: So
  braucht der Kern dafür keinen Plugin-Code zu laden. Beim Start legt er daraus Regeln an (`<plugin>/<id>`), die nur
  für Instanzen dieses Plugins gelten. Bestehende Zeilen ändert er nicht, Anpassungen des Admins bleiben also.
  Regeln unbenutzter Plugins zeigt die Oberfläche nicht.
- **Fest** an mitgelieferten Regeln sind Name und Gegenstand (Art, Messwert, Zustand, Problem). Der Rest ist änderbar.
- **Keine Migration:** Alles steht in den Spalten aus `0008_alerts`.

## Nachtrag: Sprache je Konto (26.12.2026)

- **Migration `0010_user_locale`:** `users.locale` ist `de`, `en` oder `NULL`. `NULL` heißt: nichts gewählt. Dann
  gilt, was der Browser gespeichert hat, sonst Deutsch.
- **`PUT /api/auth/locale`** ändert nur das eigene Konto und verlangt eine abgeschlossene Anmeldung. Der Wechsel steht
  nicht im Protokoll, weil er keinen Zugriff verändert.
- **Im Browser** liegt eine Kopie in `localStorage` (`rxf.locale`), damit die Seite sofort in der richtigen Sprache
  lädt und die Anmeldung sie auch zeigt. Weicht sie beim Anmelden oder beim Öffnen vom Konto ab, gilt
  das Konto und die Seite lädt einmal neu. Offene Seiten bleiben, wie sie sind.

## Nachtrag: Übersicht je Konto (26.12.2026)

Migration `0011_boards`. Umgesetzt ist die kleinere Form des Abschnitts „Boards“:

- **Ein Board je Konto:** `boards` hat `user_id` (eindeutig, `ON DELETE CASCADE`), `layout_json` und `updated_at`.
  `name`, `position` und `version` fehlen, weil es keine mehreren Boards gibt.
- **Eine Karte ist eine Integration**, nicht ein einzelnes Widget. Die Alarme sind eine eigene Karte. Gespeichert sind
  Reihenfolge, Breite (`half`, `full`) und ob die Karte ausgeblendet ist. Feste Zeilenhöhen gibt es nicht.
- **Ohne Eintrag** gilt die alte Reihenfolge. Neue Integrationen kommen ans Ende, entfernte fallen heraus.
- **Alarme** lassen sich verschieben, aber nicht ausblenden.
- **`GET`, `PUT` und `DELETE /api/board`** betreffen immer nur das eigene Konto, ab `viewer`. Unbekannte IDs sind
  erlaubt und harmlos: Was eine Karte zeigt, entscheiden die Routen dahinter.
- **D7 (Import/Export)** entfällt (Owner-Entscheidung 26.12.2026).

## Nachtrag: Entitäts-Links (26.12.2026)

Migration `0012_entity_identifiers`. Umgesetzt ist eine kleinere Form von `entity_links`:

- **Gespeichert sind Kennungen, keine Links.** Collectors geben mit, woran andere eine Entität erkennen
  (`host:gitea`, `pve-guest:102`). Der Kern verbindet beim Lesen Entitäten verschiedener Instanzen mit derselben
  Kennung. Veraltete Links kann es deshalb nicht geben.
- **Beziehungen:** `backed-up-by`, dazu die Gegenrichtung `backs-up`, und `same-as`. `runs-on` und `exposes` kommen,
  wenn eine Anzeige sie braucht.
- **Lieber kein Link als ein falscher:** Passt eine Kennung auf zwei Maschinen desselben Plugins, etwa dieselbe VMID
  auf zwei Clustern, verbindet sie nichts. Allerweltsnamen wie `localhost` oder `debian` ergeben keine Kennung,
  ebenso Tailscale-Geräte aus fremden Netzen. Was ein Gerät nicht mehr meldet, wird nicht verbunden, außer Backups.
- **Zustand:** Fragt die Integration des Ziels gerade nicht erfolgreich ab, meldet `GET /api/entity-links` deren
  Zustand als `unknown`. Sonst hieße ein Backup „aktuell“, obwohl der Backup-Server seit Tagen nicht antwortet.
- **Grenze:** Namen sind nur ein Hinweis. Links dienen der Anzeige; Rechte, Aktionen und Alarme hängen nicht daran.
- **Nicht umgesetzt:** `parent_id` und von Hand gesetzte Links (`user`), weil nichts sie braucht.

## Nachtrag: Verläufe je Instanz (30.12.2026)

**Anlass:** Jede Zeile einer Karte holte ihren Verlauf einzeln. 25 Prüfungen brauchten so 25 Anfragen und 1.412 KB für
Linien von 120 Pixeln Breite.

- **Abfrage** `GET /api/metrics/history` liefert einen Messwert (`name`) aller Objekte einer Instanz über die letzten
  `spanMs`, in etwa `points` gleich breiten Schritten. Ein Wert ist das Mittel des Schritts, `null` heißt: nichts
  gemessen. Für 25 Prüfungen ist das eine Anfrage mit 8 KB. Sie ersetzt `/api/metrics/series` und
  `/api/metrics/series/:id/points`.
- **Stufe:** Es antwortet die gröbste, die für diese Schritte noch fein genug ist. Sind ihre Zeilen am Anfang des
  Fensters bei einem der Verläufe schon abgelaufen, antwortet die nächstgröbere.
- **Grenzen:** 1 bis 1.000 Punkte je Verlauf und 50.000 Werte je Antwort. Sind es mehr, werden die Schritte breiter.
- **Der Server bleibt ansprechbar:** SQLite antwortet synchron, und ein Jahr von 500 Verläufen dauert etwa eine
  Sekunde. Nach jedem Verlauf kommen deshalb erst andere Anfragen an die Reihe.
- **Minimum und Maximum** stehen nicht mehr in der Antwort, weil keine Ansicht sie zeigt. Gespeichert werden sie
  weiter.
