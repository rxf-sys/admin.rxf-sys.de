# ADR 0007 – Live-Updates und adaptive Abfragefrequenz

- **Status:** Akzeptiert (18.10.2026)
- **Datum:** 17.10.2026
- **Bezug:** Auftrag §5.3 (Live-Updates), §7, §9 (Geräte schonen); ADR 0003 (Collectors)

## Kontext

Das Dashboard soll sich ohne Neuladen aktualisieren. Gleichzeitig sollen
Geräte geschont werden: Schaut niemand zu, sinkt die Abfragefrequenz.
Der Weg zum Browser führt über Cloudflare Tunnel und Caddy.

## Optionen

| Option | Bewertung |
|---|---|
| **Server-Sent Events + TanStack-Query-Invalidierung** | einfach, HTTP-basiert, automatische Wiederverbindung, ein Kanal Server → Browser reicht |
| WebSocket | bidirektional, aber mehr Protokoll-Code; Rückkanal wird nicht gebraucht (Befehle laufen über REST) |
| Polling im Browser | einfach, aber Last proportional zur Zahl offener Tabs |

## Entscheidung

**SSE-Endpunkt `GET /api/stream`**, authentifiziert per Sitzungs-Cookie.

### Ereignisse

| Ereignis | Daten | Wirkung im Browser |
|---|---|---|
| `entities` | `instanceId`, `kinds[]`, `version`, `problems` | invalidiert passende Query-Keys (`['entities', instanceId, kind]`), mit `problems` auch die Liste der Probleme (Nachtrag vom 31.12.2026) |
| `metrics` | `instanceId` | lädt die Verläufe dieser Instanz neu (Nachtrag vom 30.12.2026) |
| `collected` | `instanceId`, `at` | setzt den Stand der Instanz, ohne etwas zu laden (Nachtrag vom 31.12.2026) |
| `instance` | `instanceId`, `status`, `health` | aktualisiert Plugin-Status (pausiert, Fehler, Circuit Breaker offen), dazu Alarme und die Liste der Probleme |
| `alert` | `ruleId`, `entityId`, `state` | aktualisiert Alarm-Widgets, Toast bei neuen `crit` |
| `job` | `jobId`, `progress`, `state`, `result` | Fortschritt und Ergebnis-Toast für Aktionen |
| `session` | `revoked` | erzwingt Abmeldung im Tab |

Der Server sendet **keine Nutzdaten der Entitäten**, nur „hat sich
geändert“. Der Browser holt Daten über die normale API (mit Rollenprüfung).
So gibt es nur einen Pfad für Berechtigungen und Caching.

### Technik

- `Content-Type: text/event-stream`, `Cache-Control: no-store`, keine
  Kompression; Heartbeat alle 25 s (Cloudflare beendet inaktive
  Verbindungen nach etwa 100 s).
- `id` je Ereignis; bei Wiederverbindung mit `Last-Event-ID` liefert der
  Server verpasste Ereignisse aus einem Ringpuffer (5 min), sonst ein
  `resync`, das alle sichtbaren Queries invalidiert. **Ersetzt** durch den
  Nachtrag vom 29.12.2026.
- Caddy leitet `/api/stream` ohne Puffer weiter (`flush_interval -1`).
- Je Tab eine Verbindung; das Limit von sechs Verbindungen je Host gilt
  bei HTTP/2 (Cloudflare) nicht.

### Wer schaut zu? (adaptive Frequenz)

- Beim Verbinden und bei jeder Änderung der sichtbaren Widgets/Seiten
  sendet der Browser `POST /api/stream/watch` mit den sichtbaren
  `instanceId`s (IntersectionObserver + `document.visibilityState`).
- Der Kern führt je Instanz einen Zähler „Zuschauer“. Ist er > 0, laufen
  deren Collectors im Takt `interval.active`, sonst `interval.background`.
  Wechsel nach oben greifen sofort (ein Lauf wird vorgezogen), nach unten
  nach 60 s Karenz.
- Wird ein Tab unsichtbar, meldet er nach 30 s „nichts sichtbar“.
- Alarme hängen nicht vom Zuschauen ab: Der Hintergrundtakt ist so
  gewählt, dass Ausfall-Alarme spätestens nach 2 min auslösen.

## Folgen

- Die API braucht stabile Query-Keys; sie werden in `@rxf/contracts`
  definiert und von Server (Ereignisse) und Web (Queries) geteilt.
- Ein langsamer Browser blockiert den Server nicht: Pro Verbindung gibt es
  einen begrenzten Puffer; läuft er voll, wird die Verbindung geschlossen
  und der Browser verbindet sich neu.
- Stream-Collectors (Docker `/events`, HA WebSocket) laufen unabhängig vom
  Zuschauer-Zähler dauerhaft (Owner-Entscheidung vom 17.10.2026 für HA).
  Umgesetzt für WebSockets, siehe ADR 0010; Docker bleibt beim Abfragen im Takt.

## Nachtrag: Umsetzung in Phase 4.4b (17.11.2026)

- **Erstes Ereignis** ist `hello` mit einer `connectionId`. `POST /api/stream/watch` nimmt
  sie zusammen mit den sichtbaren `instanceIds` an. Akzeptiert wird nur die Sitzung, die den
  Stream geöffnet hat.
- **Ereignis-IDs** waren `<boot>-<laufende Nummer>`. Seit dem Nachtrag vom 29.12.2026 gibt es keine mehr.
- **`session`:** Der Heartbeat prüft alle 25 s die Sitzung, ohne den Leerlauf-Timeout zu
  verlängern. Ist sie abgemeldet, widerrufen oder abgelaufen, sendet der Server `session`
  und beendet den Stream, spätestens nach einem Heartbeat. Ein sofortiges Ereignis beim
  Widerruf kann folgen, falls 25 s zu lang sind.
- **`instance`** kennt zusätzlich den Status `deleted`.
- **Grenzen:**
  - höchstens 10 Streams je Sitzung und 200 insgesamt, darüber HTTP 429
  - je Verbindung 256 KB Rückstau, dann schließt der Server sie
- Beim Herunterfahren schließt der Server offene Streams zuerst, damit `close()` nicht hängt.
- **Query-Keys** in `@rxf/contracts` folgen mit dem Web-Teil (4.5), der sie nutzt.

## Nachtrag: Umsetzung in Phase 4.5b (19.11.2026)

- **Query-Keys** stehen in `@rxf/contracts` (`queryKeys`):
  - `['entities', instanceId, kind]`
  - `['metrics', instanceId, …]` (seit dem Nachtrag vom 30.12.2026)
  - `['instances']`

  Stream-Ereignisse invalidieren über das Präfix.
- **Wer schaut zu:** Widgets melden sich an, solange ihr Rahmen sichtbar ist. Der Tab schickt die
  Instanzen gebündelt (250 ms) an `/api/stream/watch`. Ist der Tab 30 s lang unsichtbar, meldet er eine
  leere Liste. Nach einer neuen Verbindung (`hello`) meldet er die Liste erneut.

## Nachtrag: Die Verbindung übersteht einen Deploy (29.12.2026)

**Anlass:** Nach einem Abbruch verbindet sich ein `EventSource` zwar selbst neu. Ist die Antwort aber kein Stream, gibt
er laut Spezifikation endgültig auf. Genau das passiert beim Deploy: Solange der Server neu startet, antwortet Caddy mit
502. Offene Tabs blieben danach auf alten Werten stehen, ohne Hinweis.

- **Neu verbinden** übernimmt der Web-Teil selbst (`apps/web/src/live-connection.ts`): nach 1, 2, 4, dann alle 8 s,
  sofort bei der Rückkehr in den Tab oder ins Netz. Von vorn zählt er erst, wenn ein Herzschlag ankam. Eine Leitung, die
  gleich wieder abreißt, löst so keinen Sturm an Anfragen aus.
- **Danach lädt der Tab alles einmal frisch**, außer den Abfragen auf Wunsch (`plugin-query`). Ringpuffer, Ereignis-IDs,
  `Last-Event-ID` und `resync` entfallen damit.
- **Der Herzschlag ist das Ereignis `ping`**, vorher ein Kommentar. Den sieht die Seite nicht. Bleibt es 35 s lang
  still, gilt die Verbindung als tot, etwa nach dem Ruhezustand.
- **Lehnt der Server ab**, fragt der Tab die Sitzung ab. Ist sie beendet, geht es zur Anmeldung, und der Tab verwirft
  alle geladenen Daten. Kennwörter und Codes vergisst er schon, sobald ihre Seite weg ist.
- **Sichtbar im Kopf der Seite:** „Live“ oder „Keine Verbindung, Stand 14:31“, dies erst nach 3 s.
- **Anmeldung in einem anderen Tab:** Erscheint dort ein anderes Konto, lädt sich der offene Tab neu, denn er zeigt
  noch, was das erste Konto sehen durfte. Dasselbe Konto behält seine Seite und bekommt nur frische Werte. Ausnahme:
  Die Seite mit den ersten Backup-Codes fragt die Sitzung nicht von selbst ab, weil die Codes nur einmal erscheinen.
  Sie bleiben dort deshalb stehen, auch wenn sich jemand in einem anderen Tab abmeldet oder die Sitzung abläuft.
- **Zuschauer:** Wer innerhalb der Karenz von 60 s zurückkommt, löst keinen zusätzlichen Lauf aus, weil die Collectors
  dann noch im schnellen Takt laufen. Geht nur die Meldung der sichtbaren Instanzen verloren, wiederholt der Tab sie
  nach 5 s.
- **Ende eines Streams:** Nimmt ein Browser nicht einmal das Ende ab, trennt ihn der Server beim nächsten Herzschlag.
  Vorher schrieb er in den schon beendeten Stream weiter, und dieser Fehler beendete den ganzen Prozess. Auch ein
  Datenbankfehler beim Prüfen der Sitzung, etwa bei voller Platte, trennt nur noch diesen einen Browser.
- **Grenzen:** Neu sind höchstens 40 Streams je Konto. Ein Konto darf beliebig viele Sitzungen haben und hätte sonst mit
  20 davon alle 200 Streams belegt.

## Nachtrag: Verläufe gezielt neu laden (30.12.2026)

**Anlass:** Neue Messwerte einer Integration luden die Verläufe aller Integrationen neu, bei 16 Prüfungen 16 Anfragen
für ein fremdes Ereignis.

- **`metrics` nennt nur noch die Instanz.** Der Tab lädt allein deren Verläufe neu.
- **Nicht öfter als nötig:** erst, wenn seit dem letzten Laden ein ganzer Schritt vergangen ist. Bei 24 Stunden in 48
  Schritten ist das höchstens alle 30 min. Den aktuellen Wert zeigt die Karte wie bisher sofort, er steht an der
  Entität.

## Nachtrag: Zeichen in der Navigation (31.12.2026)

**Anlass:** Die Navigation zeigt auf jeder Seite, an welcher Integration etwas zu tun ist. Dafür bei jedem Ereignis die
Objekte aller Integrationen zu laden, wäre zu viel.

- **`GET /api/entities?status=warn,crit`** liefert nur, was Aufmerksamkeit braucht. Der Query-Key ist `['problems']`.
- **`entities` nennt `problems`:** `true`, wenn sich diese Liste geändert hat, also wer darauf steht oder Name, Zustand
  oder Grund. Nur dann lädt der Tab sie wegen dieses Ereignisses neu. Ein Problem, das andauert, kostet keine weitere
  Anfrage.
- **Außerdem lädt er sie** nach jedem `instance`-Ereignis und nach einer Unterbrechung der Verbindung.

## Nachtrag: Stand je Integration (31.12.2026)

**Anlass:** Fällt eine von mehreren Abfragen aus, sagte die Karte nur „Abfragen schlagen fehl“. Welche Werte alt sind und
wie alt, stand nirgends.

- **`GET /api/instances` nennt `collectedAt`**, den Zeitpunkt der letzten erfolgreichen Abfrage, **und `overdue`**: was
  ausbleibt, während anderes kommt, jeweils mit eigenem Zeitpunkt. Eine Live-Verbindung zählt wie eine Abfrage.
- **Verglichen wird mit dem Neuesten der Instanz**, nicht mit der Uhr. Ist das Gerät ganz weg, bleibt kein einzelner Teil
  aus: Das sagt schon das Alter der Karte.
- **Eine Abfrage bleibt aus**, wenn sie drei Takte über die Zeit ist, ihre Werte also um mehr als vier Takte älter sind
  als das Neueste. Eine einzelne fehlgeschlagene Abfrage reicht dafür nicht, denn die nächste kommt nach zwei Takten.
  Solange jemand zuschaut, gilt der schnelle Takt, sonst der langsame. Gezählt wird frühestens ab dem Start der Instanz,
  beim schnellen Takt frühestens ab der Ankunft des Zuschauers. Sie gilt als ausgeblieben, bis sie wieder liefert.
- **`collected`** kommt nach jeder erfolgreichen Abfrage, auch wenn sich nichts geändert hat. Es bringt den Zeitpunkt mit,
  der Tab lädt deswegen nichts nach. Ändert sich `overdue`, kommt ein `instance`-Ereignis.
- **Nach einem Neustart** gilt bis zur ersten Abfrage der neueste Zeitpunkt, der bei den Objekten gespeichert ist.
- **Es zählt die Uhr des Servers.** `hello` nennt seine Zeit, der Tab rechnet den Unterschied zur Uhr des Geräts heraus.
  Wird die Uhr des Servers zurückgestellt, gilt alles Bekannte als eben erst gekommen und altert von da an weiter.
- **Den Namen des Teils** kennt der Web-Teil des Plugins (`collectors`, siehe `docs/PLUGINS.md`), der Server nennt nur die ID.
