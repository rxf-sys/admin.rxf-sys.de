# ADR 0010 – Live-Verbindungen zu Geräten

- **Status:** Angenommen (26.12.2026, durch den Merge von #131), umgesetzt mit C3
- **Datum:** 26.12.2026
- **Bezug:** ADR 0003 (Collectors), ADR 0007 (Stream-Collectors laufen dauerhaft), ADR 0008 (T8 bis T10); Schritte C2
  bis C4 in `docs/2026-12-23-handover.md`

## Kontext

Home Assistant (C4) meldet Änderungen über eine dauerhafte WebSocket-Verbindung. Collectors gibt es bisher nur als
Abfrage im Takt. Für eine Live-Verbindung fehlen Antworten auf fünf Fragen:

1. Wie kommen Änderungen in die Datenbank, ohne dass verpasste Meldungen falsche Zustände hinterlassen?
2. Wie passt eine Verbindung, die nie endet, zu Zeitlimit, Circuit Breaker, `maxConcurrent` und den 8 Plätzen für
   gleichzeitige Läufe?
3. Woran merkt der Kern, dass eine Verbindung tot ist, obwohl sie offen aussieht?
4. Was begrenzt ausgehende Nachrichten? Methode und Pfad sagen bei WebSockets nichts: Lesen und Schalten laufen über
   dieselbe Verbindung.
5. Wie gelten Adressprüfung, TLS-Pins und der Stopp nach abgelehnten Zugangsdaten?

## Optionen

| Option | Bewertung |
|---|---|
| **A: Stream meldet ganze Schnappschüsse** | Das Plugin hält den Stand im Speicher und meldet ihn vollständig. Derselbe Schreibweg und dieselben Prüfungen wie heute, verpasste Meldungen heilen beim nächsten Verbinden. Kostet mehr Schreibarbeit, die der Kern bündelt |
| B: Stream meldet Teil-Updates in die Datenbank | weniger Schreibarbeit, aber ein zweiter Schreibweg mit eigenen Regeln für Fehlendes, Reihenfolge und Abgleich |
| C: Stream ist nur ein Auslöser für einen Abruf | einfachster Kern, aber bei jeder Änderung alle Zustände neu zu holen belastet das Gerät mehr als ein fester Takt |
| D: Kein Stream, REST alle 30 s | nichts Neues nötig, keine Allowlist für Nachrichten. Zustände kommen bis zu 30 s später, kurze Ereignisse (Tür auf und zu) gehen verloren |

## Entscheidung

**Option A.** Der Plan nannte Teil-Updates mit Voll-Abgleich. Die Teil-Updates bleiben jetzt im Plugin, der Kern sieht nur
vollständige Schnappschüsse. Bei höchstens 200 ausgewählten Entitäten ist das klein genug.

Reicht dem Owner eine Verzögerung von 30 s, ist D der deutlich kleinere Weg: C3 entfällt dann, und C4 wird ein
gewöhnliches Plugin.

### Vertrag

```ts
/** Eine dauerhafte Verbindung; höchstens eine je Instanz. */
interface StreamCollector<C> {
  id: string;
  /** Ziel aus `targets()`, Pfad aus `requests.stream`. */
  url(config: C): string;
  /** Wie bei Abfragen: `unknown` (nach 2 min) oder `delete`. */
  onMissing?: 'unknown' | 'delete';
  open(ctx: StreamContext<C>): StreamHandler;
}

interface StreamContext<C> extends PluginContext<C> {
  /** Serialisiert selbst; wirft bei Nachrichten außerhalb der Allowlist. */
  send(message: Readonly<Record<string, unknown>>): void;
  /** Der ganze Stand. Der Kern schreibt höchstens alle 2 s, der letzte Stand gewinnt. */
  emit(snapshot: CollectResult): void;
}

interface StreamHandler {
  /** Eine Nachricht des Geräts. Synchron, damit sich nichts staut. */
  message(data: unknown): void;
  /** Fragt das Gerät nach einem Lebenszeichen, z. B. `{ type: 'ping' }`. */
  ping(): void;
}
```

`requests` bekommt neben `collect` das Feld `stream`:

```ts
stream: [{ path: '/api/websocket', messages: ['auth', 'supported_features', 'subscribe_entities', 'ping'] }]
```

### Regeln des Kerns

- **Allowlist für Nachrichten (T9):** `send` nimmt nur Objekte mit einem Text im Feld `type`, der in `messages` steht, und
  baut das JSON selbst. Rohen Text, Binärdaten und Listen gibt es nicht. `call_service` steht in keiner Liste, damit kann das
  Plugin nichts schalten. Eine Nachricht ist höchstens 64 KB groß.
- **Schreiben:** `emit` läuft durch denselben Weg wie ein Abfragelauf (Prüfung, Transaktion, Ereignisse an den Browser).
  Der Kern bündelt auf höchstens einen Schreibvorgang je 2 s. **Messwerte** schreibt er höchstens einmal je Minute aus dem
  letzten Stand, sonst füllen unruhige Sensoren die Datenbank.
- **Aktuell bleiben:** Solange die Verbindung nachweislich lebt, schreibt der Kern den letzten Stand alle 60 s erneut. So
  bleibt `lastSeen` richtig, auch wenn sich nichts ändert.
- **Watchdog:** Kommt 30 s lang keine Nachricht, ruft der Kern `ping()` auf. Bleibt es weitere 10 s still, gilt die Verbindung
  als tot. Kommt binnen 30 s nach Beginn des Verbindens kein erster Stand, ebenso.
- **Neu verbinden:** nach 1 s, dann jeweils doppelt so lange, höchstens 5 min, mit ±10 % Streuung. Erst eine Verbindung, die
  60 s hält, setzt die Wartezeit zurück. Alle 6 h trennt der Kern von sich aus und verbindet neu; das ist der
  Voll-Abgleich.
- **Kein Stand nach Abbruch:** Entitäten bleiben, wie sie waren, und werden nach 2 min ohne Verbindung `unknown`
  mit dem Grund `NO_CONNECTION`. Anders als `MISSING` beendet er keinen Alarm: Niemand weiß, wie es dem Gerät geht.
- **Fehlendes** gilt erst als `MISSING` oder wird gelöscht, wenn die Verbindung seit 2 min Stände liefert. Ein Gerät, das
  noch startet, meldet sonst zu wenig und beendet damit Alarme.
- **Letzter Stand:** Was beim Abbruch noch auf das Schreiben wartet, schreibt der Kern sofort.
- **Flut:** Mehr als 2000 Nachrichten oder 16 MB in 10 s beenden die Verbindung, ebenso mehr als 1 MB, das das Gerät nicht
  abholt.
- **Keine Zugangsdaten in der Adresse:** Query und Benutzer in der URL lehnt der Kern ab. Das Plugin erführe sonst nicht,
  dass das Gerät sie ablehnt, und der Kern versuchte es immer weiter.
- **Zustand der Instanz:** Jeder gescheiterte Versuch zählt als fehlgeschlagener Lauf für `health` und die Kernregel
  „Integration gestört“. In den Circuit Breaker der Abfragen geht er nicht ein, denn der Stream hat eigene Wartezeiten.
- **Plätze:** Ein Stream belegt keinen der 8 Plätze und zählt nicht zu `maxConcurrent`. Dafür gilt: höchstens einer je
  Instanz und 20 insgesamt.
- **Zuschauer:** Der Stream läuft unabhängig davon, ob jemand zuschaut (Owner-Entscheidung 17.10.2026).
- **Sofortiger Stopp** wie bei Abfragen: bei geändertem Zertifikat (`certificate-changed`) und wenn das Plugin in `message`
  `CredentialsRejectedError` wirft (`credentials-rejected`, Schritt C6). Home Assistant meldet das mit `auth_invalid`.
- **Pause, Ändern, Entfernen:** Die Verbindung wird sofort gekappt. Ein `emit` danach wird verworfen.
- **Log:** nur Codes, nie Nachrichten. Die erste Nachricht an Home Assistant enthält das Token.

### Technik

`WebSocket` aus `undici`, bereits im Einsatz, also keine neue Abhängigkeit. Mit undici 8.14.1 ausprobiert (26.12.2026):

| Verhalten | Folge |
|---|---|
| Der `dispatcher` gilt auch für WebSockets, samt eigenem `connect` | Adressprüfung und Pins aus `packages/sdk/src/http.ts` wirken unverändert (T8, T10) |
| Weiterleitungen beim Verbinden werden abgelehnt | nichts zu tun |
| `webSocket.maxPayloadSize` am `Agent` begrenzt eine Nachricht, voreingestellt sind 128 MB | der Kern setzt 1 MB, auch für den entpackten Inhalt |
| Scheitert die Verbindung, nennt das Fehlerereignis keinen Grund | die Prüfung in `connect` muss den Grund selbst festhalten, sonst sähe ein geändertes Zertifikat wie ein Netzfehler aus, und der Kern verbände immer wieder neu |
| `close()` wartet auf die Antwort der Gegenseite, und `destroy()` am `Agent` lässt einen offenen WebSocket stehen (bei der Umsetzung bemerkt) | der Client merkt sich den Socket aus `connect` und beendet ihn selbst |

### Grenzen

- Nur WebSockets mit JSON. Docker `/events` (HTTP ohne Ende) bleibt beim Abfragen im Takt. ADR 0007 nannte es als Beispiel,
  kein geplanter Schritt braucht es.
- Kein Rückkanal vom Browser zum Gerät. Aktionen und Abfragen auf Wunsch laufen weiter über HTTP mit eigener Allowlist.
- „Testdaten aufnehmen“ gilt nur für Abfragen im Takt.

## Folgen

- **C3** setzt das in SDK und Kern um, ohne Plugin und ohne Migration. Tests gegen einen kleinen WebSocket-Server: Abbruch,
  Pause, tote Verbindung, geändertes Zertifikat, verbotene Nachricht, zu große Nachricht, Flut von Änderungen.
  Security-Review vor dem Merge.
- **C4** nutzt es für Home Assistant. Setzt C6 voraus, weil dort `CredentialsRejectedError` entsteht.
- Ein Plugin mit Stream hält seinen Stand im Speicher. Nach einem Neustart ist er weg und kommt mit dem Verbinden neu.
- Zwei Änderungen einer Entität innerhalb von 2 s erscheinen als eine. Für Alarme auf kurze Ereignisse ist das nicht gedacht.
