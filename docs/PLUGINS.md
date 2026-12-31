# Plugins entwickeln

Leitfaden für neue Integrationen in v2. Die Entscheidungen dahinter stehen in ADR 0003 (SDK), 0004
(Datenmodell), 0007 (Live-Updates) und 0008 (Sicherheit). Das Referenz-Plugin ist
`packages/plugins/uptime`.

Plugins laufen im selben Prozess wie der Kern, ohne Sandbox. Deshalb gibt es nur Plugins aus diesem
Repository, jedes mit Review und `security-review` vor dem Merge (ADR 0008, Vertrauensmodell).

## Aufbau eines Plugin-Pakets

```text
packages/plugins/<id>/
├── manifest.json        # reine Daten: Name, Beschreibung, Kategorie, Version
├── package.json         # Name @rxf/plugin-<id>, Exporte ./manifest.json, ./server, ./web
├── tsconfig.json        # Server- und shared-Teil für tsc -b
├── server/index.ts      # export default defineServerPlugin({...})
├── shared/              # optional: Logik für Server und Web (z. B. Statusregeln)
└── web/
    ├── index.ts         # export default defineWebPlugin({...})
    ├── widgets/*.tsx    # je Widget ein Modul, wird ein eigener Chunk
    ├── pages/*.tsx      # optional: je Seite ein Modul, wird ein eigener Chunk
    └── config-form.tsx  # optional: Formular für den Onboarding-Assistenten
```

Die Regeln dazu:

- Der Ordnername ist die Plugin-ID: Kleinbuchstaben, Ziffern und Bindestriche, höchstens 40 Zeichen.
  Er muss mit `manifest.id` übereinstimmen.
- Der Paketname ist `@rxf/plugin-<id>`.
- Der Server importiert nie `./web`, das Web nie `./server`. Gemeinsames gehört nach `shared/`.
- `apps/server/package.json` muss das Plugin als Abhängigkeit führen, `apps/web/package.json` ebenfalls,
  sobald es einen Web-Teil gibt.

Danach `pnpm generate:plugins` ausführen. Das erzeugt die Registries
`apps/server/src/plugins.generated.ts` und `apps/web/src/plugins.generated.ts`. `pnpm lint` schlägt
fehl, wenn sie nicht aktuell sind.

## Manifest

```json
{
  "id": "example",
  "name": { "de": "Beispiel", "en": "Example" },
  "description": { "de": "Kurz, was es zeigt.", "en": "What it shows, briefly." },
  "version": "0.1.0",
  "core": "^2.0.0",
  "icon": "activity",
  "category": "monitoring",
  "multiInstance": false,
  "docs": "docs/integrations/example.md"
}
```

`icon` ist ein Name aus `packages/ui/src/icon.tsx`. Das Zeichen steht in der Navigation vor dem Namen der Integration.
Fehlt ein passendes, kommt dort eine Zeichnung dazu; ein Test prüft, dass es jedes genannte gibt.

Mögliche Kategorien: `virtualization`, `network`, `router`, `backup`, `dns-edge`, `container`,
`smart-home`, `monitoring`, `channel`. Der Katalog im Onboarding liest nur das Manifest. Plugin-Code
lädt erst, wenn eine Instanz ihn braucht.

## Server-Teil

```ts
import { defineConfig, defineServerPlugin, field, originOf } from '@rxf/sdk';
import * as z from 'zod/mini';

const config = defineConfig({
  url: field(z.string(), { label: { de: 'Adresse', en: 'Address' }, adminOnly: true }),
  token: field(z.string(), { label: { de: 'API-Token', en: 'API token' }, secret: true }),
});

export default defineServerPlugin({
  config,
  targets: (cfg) => [{ origin: originOf(cfg.url), tls: { mode: 'system' } }],
  requests: { collect: [{ method: 'GET', path: '/api/v1/**' }] },
  async test(ctx) {
    /* eine echte, lesende Anfrage; Ergebnis je Fähigkeit */
    return { ok: true, capabilities: [{ id: 'read', status: 'ok' }] };
  },
  collectors: [
    {
      id: 'status',
      interval: { activeMs: 15_000, backgroundMs: 60_000 },
      timeoutMs: 10_000,
      async run(ctx) {
        return { entities: [], metrics: [] };
      },
    },
  ],
});
```

### Konfiguration

- Felder beschreibt `field(schema, { label, help?, secret?, adminOnly? })`. Schemas kommen aus `zod/mini`.
- Felder dürfen optional sein, aber nicht `nullable`: `null` entfernt beim Bearbeiten ein Feld. Unbekannte
  Feldnamen und Ziele, die keine gültige Adresse ergeben, lehnt der Kern mit `INVALID_CONFIG` ab.
- `secret: true`:
  - Der Kern verschlüsselt den Wert je Instanz und Feld (AES-256-GCM, ADR 0006).
  - Die API zeigt nur „gesetzt / zuletzt geändert“.
  - Das Plugin bekommt den Wert nur über `ctx.secrets`.
  - Secret-Felder sind Strings auf oberster Ebene.
  - Ein leerer Wert beim Speichern lässt das gespeicherte Secret unverändert.
- `adminOnly: true` gilt für alles, was Ziele bestimmt (Host, URL, Port) oder gesperrte Adressen
  freigibt. Ändern dürfen solche Felder nur Admins, und nur mit Re-Auth.

### Ziele und Anfragen (SSRF-Schutz, ADR 0008)

- `targets(config)` liefert jeden Gegenüber als `scheme://host:port` mit TLS-Modus:
  - `system`: öffentliche CA
  - `pin-leaf` / `pin-spki`: SHA-256 als `pinSha256`
  - `ca`: eigene CA als PEM
  - `tofu`: Der Kern speichert den Pin, den ein Admin nach dem Verbindungstest bestätigt hat. Bis dahin
    gilt die System-CA. `test()` gibt bei `TLS_SELF_SIGNED` das Zertifikat per `ctx.http.inspectTls`
    zurück; das Onboarding bietet es dann zum Vertrauen an. Weicht das Zertifikat später ab, stoppt der
    Kern die Collectors der Instanz (`certificate-changed`), bis ein Admin neu vertraut. Für Geräte mit
    selbstsigniertem Zertifikat ist `tofu` der Normalfall; Pins in der Konfiguration (wie bei Uptime) nur,
    wenn es je Eintrag ein eigenes Zertifikat gibt.

  Der HTTP-Client verweigert jedes andere Ziel, bevor er eine Verbindung aufbaut.
- `requests.collect` ist die Allowlist aus Methode und Pfadmuster, bei SOAP mit `soapAction` auch der Aktion. `*` steht für genau ein Segment, `**`
  für den Rest. Pfade mit `%2F`/`%5C` lehnt der Client ab.
- Loopback, Link-Local und die eigene Container-Adresse sind gesperrt. Freigeben lassen sie sich nur über
  `allowBlockedAddresses(config)`, gesteuert durch ein `adminOnly`-Feld.
- Redirects folgt der Client nicht, Antworten begrenzt er auf eine Größe.
- Jede Anfrage bekommt `{ signal: ctx.signal, timeoutMs }`, damit Pausieren und Zeitlimits greifen.
- Für Prüfungen ohne HTTP gibt es `ctx.net`, unter denselben Regeln:

  | Methode | Ziel in `targets()` | Fehlercodes (Auswahl) |
  |---|---|---|
  | `tcp(origin)` | `tcp://host:port` | `CONNECTION_REFUSED`, `CONNECT_TIMEOUT`, `NET_UNREACHABLE` |
  | `tls(origin, { servername })` | `tls://host:port`, TLS-Modus wie bei HTTP | `TLS_EXPIRED`, `TLS_SELF_SIGNED`, `TLS_HOSTNAME`, `TLS_PIN_MISMATCH` |
  | `dns({ name, type, server })` | `dns://ip:port`; ohne `server` der System-Resolver | `DNS_NOT_FOUND`, `DNS_TIMEOUT` |
  | `ping(origin, { count })` | `icmp://host` | `ICMP_NO_REPLY`, `ICMP_UNAVAILABLE` |

  `ping` pingt die geprüfte, aufgelöste Adresse, nie den Namen (DNS-Rebinding). `ctx.http.inspectTls`
  liest auch Zertifikate von `tls://`-Zielen.

### Abgelehnte Zugangsdaten

Manche Geräte sperren das Konto nach Fehlversuchen. Lehnt das Gerät das Kennwort eindeutig ab, wirft das Plugin
`CredentialsRejectedError(code, message)`. Der Kern stoppt die Instanz dann sofort und meldet es, bis ein Admin sie ändert
oder neu startet. Bei Zweifeln (abgelaufene Sitzung, Dienst nicht bereit) einen gewöhnlichen Fehler werfen. Referenz:
`packages/plugins/fritzbox`.

### Zugangstoken auf Zeit (OAuth)

Dienste mit Client Credentials geben ein Token auf Zeit aus. `ctx.tokens` behält es zwischen den Läufen einer Instanz.
Referenz: `packages/plugins/tailscale`.

```ts
const token = await ctx.tokens.get(() => requestToken(ctx)); // { value, expiresInMs }
if (res.status === 401) ctx.tokens.drop(token);              // widerrufen: beim nächsten get() ein neues
```

- Das Token bleibt im Speicher und endet mit Pausieren, Ändern oder Neustart der Instanz. Es gehört nie in `attrs`,
  Log oder Fehlermeldungen.
- Erneuert wird 5 min vor Ablauf. Gleichzeitige Läufe teilen sich eine Anfrage, auch wenn sie scheitert oder der Lauf
  endet, der sie gestartet hat.
- `test()`, Aktionen und Aufnahmen beginnen ohne Token, prüfen die Zugangsdaten also wirklich.
- Den kleinsten Scope anfordern, auch wenn der Client mehr dürfte. Darf das Token trotzdem mehr, `ExcessiveAccessError`
  werfen. Der Token-Endpunkt gehört in `requests.collect`
  und in `recording`.

### Kanäle (Benachrichtigungen)

Ein Plugin der Kategorie `channel` hat statt Collectors `channel.send(ctx, { title, text })`. Referenz:
`packages/plugins/email`.

- Den fertigen Text schreibt der Kern: Titel in einer Zeile ohne Steuerzeichen, Zeiten in der Zeitzone der
  Instanz. Mehrere Alarme kommen in einer Nachricht.
- `send` versucht es einmal. Bei Fehlern wirft es einen Error mit festem `code` (`[A-Z0-9_]`), ohne den Text der
  Gegenstelle. Wiederholungen übernimmt der Kern (1 min bis 1 h Abstand, höchstens 24 h).
- `send` gibt `{ refused }` zurück: wie viele Empfänger die Nachricht nicht bekommen, obwohl andere sie bekommen.
- `test()` meldet sich nur an. Die Testnachricht schickt der Kern danach selbst, aber nicht beim Aktivieren.
- Für Bibliotheken mit eigenem Protokoll gibt `ctx.net.connect(origin)` einen offenen Socket zu einem
  `tcp://`-Ziel. Die Bibliothek darf nie selbst auflösen oder verbinden. TLS darüber prüft sie gegen den Hostnamen.
- Instanzen von Kanälen sehen nur Admins, weil in der Konfiguration Adressen von Personen stehen.

### Alarmregeln

`manifest.json` kann unter `alerts` fertige Regeln mitbringen (ADR 0004). Referenz: `packages/plugins/proxmox-ve`.

- Felder: `id`, `name` (de/en), `severity` (`warn`, `crit`), `forSeconds`, `condition` wie in `alertCondition`
  (`packages/contracts`). Die Regeln gelten nur für Instanzen des Plugins. Admins können sie anpassen und abschalten.
- **Nur was der Kern nicht schon meldet.** Er meldet `crit` bei `Host`, `Guest`, `NetworkDevice` und `Service`, ablaufende
  Zertifikate und fehlgeschlagene Läufe.
- Lieber den Status der Entität prüfen (`outage`, mit `status: 'warn'` für Warnungen) als einen festen Grenzwert:
  So gilt die Schwelle aus der Konfiguration.
- Der Ablaufalarm des Kerns gilt für Metriken auf `days_left` und merkt sich den letzten Wert. Kann ein Ablauf auch
  abgeschaltet werden (Schlüssel bei Tailscale), gehört er in den Status, sonst bleibt der Alarm stehen.
- `id` nie ändern, sonst entsteht eine zweite Regel und die Anpassungen des Admins bleiben an der alten hängen.
- Nach Änderungen `pnpm generate:plugins` ausführen.
- Erlaubt der Zugang mehr als nötig, wirft das Plugin `ExcessiveAccessError` (Test und jeder Lauf). Der Kern meldet
  das sofort und getrennt von Ausfällen.

### `test()`

- Läuft beim Einrichten und vor dem Aktivieren.
- `ok: false` nur bei Fehlern in der Konfiguration, zum Beispiel falsches Token, gesperrtes Ziel oder
  TLS. Ein Gerät, das gerade nicht erreichbar ist, ist kein Konfigurationsfehler.
- Je Fähigkeit ein Eintrag mit `status` (`ok`, `missing`, `excessive`, `unsupported`, `failed`), einem
  stabilen `code` und einer kurzen `message`.
- Bei einem nicht vertrauenswürdigen Zertifikat `ctx.http.inspectTls(url)` zurückgeben. Das Onboarding
  zeigt dann Fingerabdruck und Aussteller zur Bestätigung an.

### Collectors

- **Ein Lauf liefert einen vollständigen Schnappschuss:**
  - `entities` mit `kind`, `externalId`, `name`, `status` (`ok`, `warn`, `crit` oder `unknown`; `paused`
    setzt der Kern), `statusReason` als Code (`[A-Z0-9_]`) und `attrs` (höchstens 16 KB)
  - `identifiers` für Maschinen und deren Backups, wenn andere Plugins sie auch kennen: immer mit `hostIdentifier`
    oder `guestIdentifier` aus dem SDK. Der Kern verbindet darüber Instanzen (ADR 0004), Widgets lesen die Links mit
    `data.links(instanceId)`. Nur setzen, wenn der Name die eigene Maschine meint
  - `metrics` mit Entität, Name (`plugin.wert`), Einheit und Wert
  - Zwei Namen wertet der Alarm-Kern aus (ADR 0004): Metriken auf `days_left` (Tage bis zum Ablauf) prüft die
    Ablaufregel. Gründe auf `_EXPIRING` oder `_EXPIRED` zählen deshalb nicht als Ausfall.

  Entitäten, die fehlen, werden nach zwei Hintergrundintervallen `unknown`. Mit `onMissing: 'delete'`
  löscht der Kern sie sofort samt Messreihen. Das passt nur, wenn der Schnappschuss allein aus der
  Konfiguration folgt (Uptime-Checks): Dort heißt „fehlt“, dass der Admin den Eintrag entfernt hat. Ebenso
  bei vollständigen Listen eines Dienstes (Tailscale), wenn das Plugin wichtige fehlende Einträge selbst meldet.
- **`collectors`** ist eine feste Liste oder eine Funktion der Konfiguration, zum Beispiel ein Collector je
  Intervall. Die IDs müssen stabil sein: Verschwindet ein Collector, löscht der Kern beim nächsten Start
  der Instanz alle Entitäten, die ihm gehörten.
- **Was der Kern übernimmt** (ADR 0003):
  - Jitter, Zeitlimit und Backoff
  - Circuit Breaker je Instanz
  - Parallelität: keine überlappenden Läufe; `maxConcurrent` am Plugin für schwache Geräte
  - Wechsel zwischen aktivem und Hintergrund-Intervall, je nachdem, ob jemand zuschaut
- **Geräte hinter einer Zentrale:** Kann die Zentrale selbst nicht sagen, wie es einem Gerät geht, `warn` mit dem Grund
  `UNAVAILABLE` oder `ENTITY_NOT_FOUND` melden. Regeln für Warnungen sehen das, ein laufender Alarm bleibt bestehen.
- **Ungültige Schnappschüsse** schreibt der Kern nicht. Er zählt sie als Fehler.
- **Ausbleiben:** Ist einer von mehreren Collectors drei Takte über die Zeit, während andere liefern, steht er mit dem
  Alter seiner Werte auf der Karte. Wie er dort heißt, sagt der Web-Teil (`collectors`).
- **Fehler von Geräten** gehören als Status in die Entität (`crit` + Code). Werfen sollte ein Collector nur,
  wenn er gar nichts liefern kann.
- **Ins Log** gehören keine Antworten von Geräten und keine Secrets. Der Kern protokolliert bei Fehlern nur
  Code (`error.code`, `[A-Z0-9_]`) und Fehlerklasse.

### Live-Verbindung statt Abfrage (ADR 0010)

Meldet ein Gerät Änderungen selbst über einen WebSocket mit JSON, bekommt das Plugin höchstens einen `stream`:

```ts
requests: {
  collect: [],
  stream: [{ path: '/api/websocket', messages: ['auth', 'subscribe_entities', 'ping'] }],
},
stream: {
  id: 'live',
  url: (config) => `${originFor(config)}/api/websocket`,
  open(ctx) {
    // Stand dieser Verbindung hier halten, nicht im Modul.
    return { message(data) { /* prüfen, Stand ändern, ctx.emit(ganzerStand) */ }, ping() { ctx.send({ type: 'ping' }); } };
  },
},
```

- **`messages`** ist die Allowlist für das Feld `type` ausgehender Nachrichten. Methode und Pfad begrenzen hier nichts:
  Was schalten könnte, darf nicht in der Liste stehen.
- **`emit`** bekommt immer den ganzen Stand, wie ein Collector-Lauf. Der Kern schreibt höchstens alle 2 s, Messwerte
  einmal je Minute.
- **`message`** bekommt ungeprüfte Daten des Geräts, also mit einem Schema prüfen. Wirft es, endet die Verbindung. Bei
  abgelehnten Zugangsdaten `CredentialsRejectedError` werfen, dann stoppt die Instanz.
- **Was der Kern übernimmt:** Verbinden, Neuverbinden mit wachsender Pause, Lebenszeichen nach 30 s Stille, neue
  Verbindung alle 6 h, `unknown` nach 2 min ohne Verbindung.
- **Anmeldung** gehört in eine Nachricht, nicht in die URL. Hat das Plugin auch Collectors mit denselben Zugangsdaten,
  melden sich beide beim Start gleichzeitig an, auch bei `maxConcurrent: 1`.
- **Testen** ohne Gerät: `open` mit einem nachgebauten Kontext aufrufen und Nachrichten hineingeben.

### Testdaten aufnehmen

Mit `recording` kann ein Admin die Antworten des Geräts als Datei herunterladen (Seite der Integration, „Testdaten
aufnehmen“, mit Re-Auth und Eintrag im Protokoll). Der Kern führt die Collectors einmal aus und anonymisiert auf dem
Server, bevor etwas den Browser erreicht:

```ts
recording: [
  // Jede Anfrage der Collectors, wie in requests.collect, dazu die Form ihrer Antwort.
  { method: 'GET', path: '/api/v1/guests', answer: { data: [{ status: 'keep', labels: { '*': 'mask' } }] } },
],
```

- **Texte** werden ersetzt, gleiche Werte durch den gleichen Platzhalter. UUIDs, MACs, IPs und Hex-IDs behalten ihr
  Format. Zahlen, Ja/Nein und `null` bleiben (Owner-Entscheidung 24.12.2026).
- **`keep`** gibt den Text an genau dieser Stelle frei: nur für Zustände, Typen und Versionen, nie für Namen, Orte
  oder freie Texte. Enthält er eine Adresse, eine ID, einen Hostnamen oder `@`, oder ist er länger als 100 Zeichen,
  ersetzt der Kern ihn trotzdem. `number` lässt Ziffern in Textform stehen, `day` einen Zeitpunkt, auf den Tag gerundet,
  `result` das Ergebnis eines Proxmox-Tasks (`OK`, `WARNINGS: 2`), aber keine Fehlermeldung.
- **Fehlerantworten** (nicht 2xx): Dort bleibt kein Text, die Schlüssel folgen derselben Form.
- **Schlüssel** eines beschriebenen Objekts bleiben, auch unbekannte. Mit `'*'` ist es eine Map mit freien Schlüsseln
  (Labels, Netzwerke): Dort bleiben nur die aufgeführten. In nicht beschriebenen Objekten wird jeder Schlüssel ersetzt.
- **Nie enthalten:** Host, Anfrage-Header und -Body, Antwort-Header außer `content-type` und `api-version`, Seiten und Texte ohne JSON.
- **Letzte Prüfung:** Taucht ein Secret, eine Adresse oder eine ID aus der Konfiguration auf, verwirft der Kern alles.
- **Nur lesen:** Der HTTP-Client der Aufnahme kennt nur diese Regeln, und nur, wenn sie auch in `requests.collect` stehen.
- Der Test `apps/server/src/plugins/recording.test.ts` braucht je Plugin ein Beispiel. Er prüft, dass nichts
  Persönliches übrig bleibt und dass die Collectors mit der Aufnahme dieselben Zustände und Werte liefern.

### Auswahllisten vom Gerät

```ts
config: defineConfig({
  zone: field(z.string(), { label: { de: 'Zone', en: 'Zone' }, options: 'zones' }),
}),
options: {
  async zones(ctx) {
    const res = await ctx.http.request('GET', `${ctx.config.url}/zones`);
    return parseZones(res.body).map((z) => ({ value: z.id, label: z.name }));
  },
},
```

- Der Kern ruft den Provider über `POST /api/instances/:id/options/:providerId` auf (nur Admins), mit
  den Zielen, Zugangsdaten und `collect`-Regeln der Instanz, höchstens 15 s.
- Erlaubt sind höchstens 500 Einträge mit je höchstens 200 Zeichen für `value` und `label`.
- Im Formular steht `props.loadOptions(providerId)` bereit, sobald der Entwurf gespeichert ist.

### Aktionen

```ts
actions: [
  {
    id: 'guest.reboot',
    label: { de: 'Neu starten', en: 'Reboot' },
    risk: 'medium',                       // low | medium | high
    role: 'operator',                     // high gilt immer als admin
    cutsAccess: false,                    // true: kann den Weg zum Dashboard kappen
    target: 'Guest',                      // Entitätstyp oder null für die ganze Instanz
    params: z.object({ timeoutS: z.optional(z.number()) }),
    requests: [{ method: 'POST', path: '/api2/json/nodes/*/qemu/*/status/reboot' }],
    timeoutMs: 120_000,                   // höchstens 5 min, Standard 60 s
    async run(ctx, target, params) {
      ctx.progress(30);
      /* … */
      ctx.refresh();                      // Collectors sofort laufen lassen
      return { message: 'UPID …' };       // kurz, ohne Geräteantworten oder Secrets
    },
  },
],
```

- **Standardmäßig aus:** Ein Admin schaltet jede Aktion je Instanz frei, mit Re-Auth.
- **Prüfungen des Kerns** vor jedem Lauf: Instanz aktiv, Aktion freigeschaltet, Rolle, Zieltyp der
  Entität, Parameter gegen `params`. Bei `risk: 'high'` zusätzlich `admin`, frische Re-Auth und der
  eingetippte Name des Ziels.
- **Eigene Request-Allowlist:** Eine Aktion bekommt einen HTTP-Client, der nur ihre `requests` kennt.
  Die `collect`-Regeln gelten nicht.
- **Läufe:** je Instanz, Aktion und Ziel höchstens einer gleichzeitig; Fortschritt per SSE; Ergebnis und
  Fehlercode im Audit-Log (`action.run`). Fehler meldet die Aktion per `PluginHttpError` oder Exception;
  gespeichert wird nur der Code, nie die Nachricht.
- **Web:** Widgets bekommen `props.actions`. `available(instanceId)` liefert die Aktionen, die
  freigeschaltet sind und die die eigene Rolle erlaubt; `run(...)` übernimmt Bestätigung, Re-Auth und
  Warten auf das Ergebnis.

### Abfragen auf Wunsch

`queries` liest etwas erst dann vom Gerät, wenn jemand danach fragt, zum Beispiel das Log eines Containers. Das ist
für Daten, die zu lang oder zu vertraulich für `attrs` sind, denn `attrs` darf jede Rolle lesen:

```ts
queries: {
  'container.logs': {
    role: 'operator',
    target: 'Guest',
    requests: [{ method: 'GET', path: '/*/containers/*/logs' }],
    result: z.object({ lines: z.array(z.string()) }),
    run: async (ctx, target) => ({ lines: await readLog(ctx, target) }),
  },
},
```

- **Rolle:** `operator` oder `admin`, der Server prüft sie. Viewer bekommen immer `FORBIDDEN`.
- **Anfragen:** nur die eigenen `requests`, nur `GET` oder ein `POST` mit fester `soapAction`. Die `collect`-Regeln gelten
  nicht. Hat das Gerät die Zugangsdaten abgelehnt, antwortet der Kern mit `409 CREDENTIALS_REJECTED`, ohne es zu fragen. Eine
  Ablehnung in der Abfrage selbst (`CredentialsRejectedError`) hält die Instanz an wie bei den Collectors.
- **Ergebnis:** Der Kern gibt nur weiter, was im Schema `result` steht, höchstens 512 Ki Zeichen JSON. Er speichert
  nichts davon. Im Protokoll (`instance.queried`) stehen Abfrage und Ziel, nie der Inhalt.
- **Fehler:** Exception mit stabilem `code`, wie bei Aktionen. Weder Antwort noch Log enthalten die Nachricht.
- **Grenzen:** 10 s je Anfrage, 20 s insgesamt, nur bei aktiver Instanz. Gleichzeitig laufen höchstens drei Abfragen je
  Konto, vier je Instanz (weniger, wenn `maxConcurrent` kleiner ist) und acht insgesamt. Darüber antwortet der Kern sofort mit `429 QUERY_BUSY`, es gibt keine
  Warteschlange.
- **Web:** `props.data.query(instanceId, queryId, entityId)` mit `queryKeys.pluginQuery`. Jeder Aufruf fragt das Gerät
  und steht im Protokoll: einmal laden, nicht im Takt wiederholen.
- **Binäre Antworten:** `ctx.http.request(..., { encoding: 'latin1' })` erhält jedes Byte. `truncated` meldet, dass
  die Antwort länger als 1 MiB war und das Ende fehlt.

## Web-Teil

```ts
import { defineWebPlugin } from '@rxf/web-sdk';

export default defineWebPlugin({
  id: 'example',
  widgets: {
    status: {
      title: { de: 'Status', en: 'Status' },
      sizes: ['M', 'L'],
      component: () => import('./widgets/status.tsx'),
    },
  },
  onboarding: { configForm: () => import('./config-form.tsx') },
});
```

- **Daten:** Widgets lesen nur über die Kern-API (`props.data.entities`, `links`, `history`), nie direkt
  vom Gerät. Für den Cache gelten die `queryKeys` aus `@rxf/contracts`; dann invalidieren die
  Live-Updates automatisch.
- **Verläufe:** `props.data.history(instanceId, { name, spanMs, points })` liefert einen Messwert aller
  Entitäten der Instanz auf einmal, in gleich breiten Schritten. Einmal je Widget abfragen, nicht je Zeile,
  und nur so viele Punkte, wie das Diagramm zeigen kann.
- **Namen der Collectors:** Hat das Plugin mehrere, sagt `collectors`, was jeder bringt, je `id`:
  `{ tasks: { de: 'Aufgaben', en: 'Tasks' } }`. Eine Live-Verbindung zählt mit. `apps/web/src/plugins.test.ts` prüft, dass
  keiner fehlt. Ergeben sich die Collectors aus der Konfiguration (Uptime), entfällt das, und der Kern schreibt „Ein Teil“.
- **Darstellung:**
  - Zeilen, Balken, Knöpfe, Hinweise und Formularfelder kommen aus `@rxf/ui` (Übersicht in `docs/design/README.md`,
    Abschnitt „Bausteine“). Eigenes CSS nur für das, was kein anderes Plugin zeichnet, mit Farben und Abständen aus
    den Tokens.
  - Status immer als Text und Farbe, nie nur als Farbe.
  - Verläufe zeichnet `Chart` aus `@rxf/ui/chart`. Kleine Diagramme innerhalb einer Zeile sind eigenes SVG nach dem
    dataviz-Skill.
- **Grenzen:**
  - Kein `dangerouslySetInnerHTML` und keine Inline-Styles, weil die CSP sie verbietet. Die Eigenschaft `style` von
    React ist erlaubt, denn sie setzt Werte per Skript. Sie ist nur für Positionen da, die sich aus Daten ergeben.
  - Jeder `plugin-*`-Chunk ist höchstens 60 KB gzip groß.
  - Plugin-Code darf nie im Einstiegs-Chunk landen. `tooling/check-web-bundle.ts` prüft beides im CI.
- **Onboarding:** `configForm` bekommt `value` (gespeicherte Konfiguration eines Entwurfs) und meldet
  über `onChange(config, valid)`. Das Speichern übernimmt der Kern, mit Re-Auth.
  `trustCertificate(config, cert)` setzt nach dem Bestätigen den Pin.
- **Texte:** auf Deutsch zuerst, mit englischer Übersetzung, über `createTranslator` aus `@rxf/i18n`.

### Seiten

Jede Instanz hat eine eigene Seite unter `/p/<instanceId>`. Der Kern baut sie: Name, Zustand, Knöpfe für Admins und
darunter alle Widgets des Plugins mit mehr Platz als auf der Übersicht. Ein Widget steht also an zwei Stellen und darf
sich nicht darauf verlassen, wie breit es ist.

Eigene Seiten des Plugins kommen dazu und liegen unter `/p/<instanceId>/<path>`:

```ts
pages: [
  { path: 'guests', title: { de: 'Gäste', en: 'Guests' }, component: () => import('./pages/guests.tsx') },
  {
    path: 'guests/$externalId',
    params: z.object({ externalId: z.string().check(z.maxLength(255)) }),
    component: () => import('./pages/guest.tsx'),
  },
],
```

- **`path`:** Ein `$name` steht für genau einen Abschnitt. Die erste passende Seite gewinnt.
- **`title`:** Mit Titel ist die Seite ein Reiter auf der Seite der Instanz und auf der Übersicht neben ihrem Namen
  verlinkt. Die `h1` ist der Name der Instanz. Eine solche Seite hat keine Parameter. Ohne Titel geht es um ein
  einzelnes Objekt: Die Seite bringt ihre eigene `h1` mit, darüber führt ein Pfad zur Instanz zurück.
- **`params`:** Schema für die Parameter. Passt ein Wert nicht, zeigt der Kern „Seite nicht gefunden“.
- **Links:** nur über `props.PageLink` (`page`, `params`), auch in Widgets. Es kodiert die Werte, auch IDs mit Schrägstrich wie
  `lxc/101`.
- **Daten und Rechte:** wie bei Widgets, nur über die Kern-API. Jede Rolle kann eine Seite öffnen, die Rechte prüft
  die API. Was nicht jede Rolle sehen darf, kommt über `data.query` (siehe „Abfragen auf Wunsch“).

## Tests und Gates

- Server-Tests neben dem Code (`server/*.test.ts`). Gegen das Gerät mit aufgezeichneten, anonymisierten
  Antworten, ohne echte Geräte im CI.
- Web-Tests mit `// @vitest-environment jsdom` (`web/*.test.tsx`).
- Widgets brauchen Beispieldaten in `e2e/tests/widget-data.ts`, sonst schlägt `e2e/tests/widgets.spec.ts` fehl.
  Eine Seite hinter einem Link im Widget bekommt dort `detail`, samt Antworten ihrer Abfragen.
- Coverage je Plugin mindestens 70 %.
- Vor dem PR alle Gates:
  `pnpm lint && pnpm typecheck && pnpm test:coverage && pnpm build && pnpm size && pnpm knip`,
  dazu `pnpm e2e`.
- Eine Integrationsnotiz unter `docs/integrations/<id>.md` beschreibt:
  - Rechte, getrennt nach nur lesend und Aktionen
  - die Token-Anleitung
  - die Fehlercodes

## Checkliste für den PR

- [ ] Manifest, Paketname und Registries stimmen; `pnpm lint` ist grün.
- [ ] Ziele und Request-Allowlist sind so eng wie möglich, Ziel-Felder sind `adminOnly`.
- [ ] Eine Live-Verbindung erlaubt in `messages` nichts, was schaltet oder ändert.
- [ ] Secrets sind nur `secret: true`-Felder und tauchen in Log, `attrs` und Fehlermeldungen nicht auf.
- [ ] `test()` unterscheidet Konfigurationsfehler von einem Gerät, das nicht erreichbar ist.
- [ ] Collector-Schnappschüsse sind vollständig, Status mit Code.
- [ ] `recording` gibt mit `keep` nur Zustände, Typen und Versionen frei.
- [ ] Widgets lesen nur über die Kern-API; kein Plugin-Code im Einstiegs-Chunk; Chunk unter 60 KB.
- [ ] Tests mit mindestens 70 % Coverage, Integrationsnotiz aktuell.
- [ ] `security-review` gelaufen, Befunde behoben oder vom Owner entschieden.
