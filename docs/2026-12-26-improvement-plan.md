# Verbesserungsplan: admin.rxf-sys.de (26.12.2026)

Status: **Freigegeben am 29.12.2026**, alle drei Etappen. Erledigt: Etappen 1 und 2 (Schritte 1 bis 9), Schritt 10.
Dazu gehört die klickbare Vorschau `2026-12-26-ui-preview.html` mit Demo-Daten. Sie zeigt den Stand nach Schritt 16 und
bleibt auf Wunsch des Owners außerhalb des Repos.

## 1. Kurzfassung

- **Wichtigster Fund ist ein Fehler:** Nach einem Deploy bleibt eine offen stehende Seite auf alten Werten stehen und
  sagt es nicht. Nachgestellt mit dem echten Build, auf dem Server nicht beobachtet. Das behebt Schritt 1.
- **Die Übersicht ist zu lang:** mit neun Integrationen 8,3 Bildschirme, am Handy 14,8. In der Vorschau sind es mit
  denselben Daten 1,9 und 4,8.
- **Der Stack bleibt.** Ein Wechsel bringt nichts Messbares und kostet das Plugin-System samt Tests (Abschnitt 3).
- **16 Schritte in drei Etappen**, ohne neue Abhängigkeit. Eine Migration gibt es nur, wenn du genauere Ereignisse
  möchtest. Nach jedem Merge ist die Seite voll benutzbar.
- **Fünf Entscheidungen** liegen bei dir (Abschnitt 7). Etappe 1 und 2 brauchen keine davon.

## 2. Befunde

Gemessen am 26.12.2026 mit dem echten Build und Demo-Daten: neun Integrationen, 12 Gäste, 10 Container, 8 Prüfungen.

| Nr. | Befund | Beleg |
|---|---|---|
| 1 | **Die Live-Verbindung übersteht einen Deploy nicht.** Trifft der Browser beim Neustart des Servers auf eine 502, gibt er laut Spezifikation auf. Die Seite zeigt dann alte Werte ohne Hinweis. Ein Tabwechsel lädt sie einmal neu, die Verbindung bleibt trotzdem tot. | `apps/web/src/live.ts:89`. Nachgestellt: Server 8 s weg, danach in 20 s kein neuer Versuch, die Anzeige blieb bei 22 % statt 77 % |
| 2 | **Fehlende Dateien gelten ein Jahr lang als gültig.** Fragt ein alter Tab nach einem Deploy eine Datei an, die es nicht mehr gibt, bekommt er die Startseite als Skript, und der Browser merkt sie sich. | `infrastructure-v2/Caddyfile:45-49`, geprüft mit Caddy 2.11.9: `200 text/html`, `immutable`. Nachgestellt mit dem echten Build: Fehlt so der Hauptteil eines Plugins, bleibt seine Karte leer, ohne Hinweis |
| 3 | **Messwerte laden zu breit neu.** Meldet eine Integration neue Werte, laden alle Verläufe aller Integrationen neu. | `live.ts:40`: 16 Anfragen für ein fremdes Ereignis. 25 Verläufe: heute 25 Anfragen und 1.412 KB, gebündelt 1 Anfrage und 6 KB |
| 4 | **Die Übersicht zeigt alles, aber keine Lage.** Jede Zeile hat eigene Knöpfe, und nirgends steht, ob etwas zu tun ist. | 7.442 px bei 1440×900, 12.492 px bei 390×844, 66 Knöpfe |
| 5 | **Gespeicherte Verläufe sind unsichtbar.** Der Server hebt Messwerte bis zu einem Jahr auf, das Web zeigt davon nur die Antwortzeit der Prüfungen. | 26 Arten von Messwerten werden gespeichert, dazu Sensoren aus Home Assistant. Als Verlauf gelesen wird nur `uptime.response_ms` |
| 6 | **Teile des freigegebenen Entwurfs fehlen:** Seitenleiste, Suche, Wahl zwischen hell und dunkel, Gästetabelle, Diagramme. Die Seite „Alarme“ steht nicht in der Navigation. | `apps/web/src/app/AppLayout.tsx` |
| 7 | **Zehn Plugins bringen eigenes CSS für dieselben Bausteine mit.** Eine Änderung am Aussehen ist zehnmal nötig. | 2.382 Zeilen in zehn Dateien, `.row`, `.dot` und `.widget` je neunmal |
| 8 | **Fällt CT 101 oder das Internet aus, meldet sich niemand.** Alarme verschickt nur das Dashboard selbst. | Kein Mechanismus vorhanden, siehe Abschnitt 7 |
| 9 | **Der Link „Zum Inhalt springen“ verliert beim Laden sein Ziel.** Wer ihn drückt, solange „Wird geladen“ dasteht, landet danach wieder am Anfang der Seite. Unter Last scheitert daran auch ein e2e-Test, und die CI wird rot. | `apps/web/src/router.tsx:26`: Die Ladeanzeige hat ein eigenes `main`, das ersetzt wird. Gemessen: Braucht die Sitzungsabfrage 300 ms oder länger, geht der Fokus in 8 von 8 Läufen verloren |

Ausgangslage: Alle lokalen Gates sind grün (Lint, Typecheck, Knip, Tests mit 97,5 % der Zeilen, Build, Größe, e2e
67 von 67). Nur als zwei e2e-Läufe gleichzeitig liefen, schlug einmal der Test aus Befund 9 fehl.

## 3. Tech-Stack

| Bereich | Ergebnis | Grund |
|---|---|---|
| Server: Node 26, Fastify 5, SQLite | bleibt | 171 MB RAM mit 500 Gästen (Lasttest, ADR 0009), Versionen aktuell. Postgres, Go oder Bun lösen keinen der Befunde |
| Web: React 19, Vite 8 | bleibt | Ein Framework mit Server-Rendering hilft hinter einer Anmeldung nicht. Das Startpaket hat 146,7 von 150 KB, Schritt 4 schafft Platz |
| Diagramme, Suche, Dialoge | selbst gebaut | Eigenes SVG und native Browser-Dialoge genügen, das zeigt die Vorschau. uPlot, cmdk und Radix sind freigegeben, werden aber nicht gebraucht |
| `better-sqlite3` durch `node:sqlite` ersetzen | später | Damit fiele das einzige Paket weg, das bei der Installation ein Skript ausführen darf. Drizzle 1.0 ist aber erst Release Candidate, `node:sqlite` ebenso [1][2]. Neu prüfen, sobald beide stabil sind |
| Updates | über Dependabot | Sechs stehen an, nur `nodemailer` 11 ist ein großer Sprung |

## 4. Wege, die zur Wahl stehen

| Weg | Dafür | Dagegen |
|---|---|---|
| **A. Umbau im bestehenden Stack (empfohlen)** | Behebt alle Befunde außer Nr. 8. Plugins, Rechte und Tests bleiben, jeder Schritt geht einzeln live | Rund 20 PRs zum Durchsehen |
| B. Nur Fehler beheben (Etappe 1) | Schnell, wenig zu prüfen | Übersicht bleibt lang, Verläufe bleiben unsichtbar |
| C. Neubau mit anderem Stack | Freie Hand | Alles Vorhandene noch einmal bauen und absichern, ohne messbaren Gewinn |

Etappe 1 ist in A und B gleich. Du kannst also mit ihr beginnen und danach entscheiden.

## 5. Umsetzung

Ein Schritt ist ein PR, nur 5 und 15 werden auf mehrere verteilt. Größe: S, M, L im Vergleich zueinander.
„Review“ heißt: Der PR bekommt vor dem Merge das vorgeschriebene Security-Review.

### Etappe 1: Fundament

| Nr. | Schritt | Wo | Fertig, wenn | Größe |
|---|---|---|---|---|
| 1 | **Live-Verbindung übersteht den Deploy.** Neu verbinden mit wachsendem Abstand (1 bis 8 s), sofort bei Rückkehr in den Tab oder ins Netz. Danach alle Daten einmal frisch laden. Der Zustand ist sichtbar: „Live“ oder „Keine Verbindung, Stand 14:31“. Eine beendete Sitzung führt zur Anmeldung. | `apps/web/src/live.ts`, `AppLayout.tsx`, `apps/server/src/stream/routes.ts` | Review. e2e-Test: Server 8 s weg, spätestens 10 s nach seiner Rückkehr stimmen die Werte | M |
| 2 | **Kein kaputter Tab nach dem Deploy.** Fehlende Dateien unter `/assets/` geben 404 ohne Jahres-Cache. Fehlt einem alten Tab beim Seitenwechsel eine Datei, lädt er einmal neu. Sonst erscheint „Neue Version, bitte neu laden“ statt einer leeren Karte, damit keine Eingabe verloren geht. | `infrastructure-v2/Caddyfile`, `apps/web/src/main.tsx`, `boundary.tsx`, `dashboard.tsx`, Job `image (web)` in `ci-v2.yml` | CI fragt am gebauten Image eine fehlende Datei ab und erwartet 404 | M |
| 3 | **Messwerte gezielt und gebündelt laden.** Neu geladen wird nur, was das Ereignis nennt, und nicht öfter als die Auflösung hergibt. Neuer Endpunkt für mehrere Verläufe in einer Anfrage. | `live.ts`, `apps/server/src/data/{routes,metrics}.ts`, `packages/contracts/src/metrics.ts`, `packages/web-sdk` | Fremdes Ereignis: 0 Anfragen. 25 Verläufe: 1 Anfrage | M |
| 4 | **Seltene Seiten erst bei Bedarf laden** (Einstellungen, Einrichtung, Alarmregeln). Der Fokus bleibt erhalten, wenn die fertige Seite die Ladeanzeige ablöst (Befund 9). | `apps/web/src/router.tsx` | Startpaket unter 140 KB (in einer Kopie gemessen: 138,3 KB, Typprüfung und Web-Tests dort grün). e2e-Test: Der Sprunglink trifft auch bei langsamer Sitzungsabfrage | S |

### Etappe 2: Rahmen

| Nr. | Schritt | Wo | Fertig, wenn | Größe |
|---|---|---|---|---|
| 5 | **Gemeinsame Bausteine:** Karte, Status, Balken, Tabelle, Knopf, Umschalter. Reiner Umbau, das heutige Aussehen bleibt. Die Plugins stellen einzeln um. | `packages/ui`, `packages/plugins/*/web` | Bildvergleich der e2e-Screenshots vorher und nachher. Abweichungen nur, wo zwei Plugins denselben Baustein verschieden zeichnen. Plugin-CSS etwa halbiert | L |
| 6 | **Eine Seite je Integration:** die heutigen Widgets mit allen Knöpfen, dazu die vorhandenen Unterseiten als Reiter. Proxmox VE bekommt eine Tabelle zum Sortieren und Filtern. | Route `/p/$instanceId`, `plugin-page.tsx` | Review. Alles, was heute auf der Übersicht möglich ist, geht auch dort | M |
| 7 | **Navigation:** Seitenleiste mit allen Integrationen, ein Zeichen steht nur an denen mit Problem. Am Handy Leiste unten und Menü. „Alarme“ mit Anzahl, auch im Titel des Tabs. Die Einstellungen liegen auf einer Seite, alte Adressen bleiben gültig. | `AppLayout.tsx`, `router.tsx`, Statusfilter in `GET /api/entities` | Tastatur, axe und 390 px ohne Befund | M |
| 8 | **Darstellung:** Dunkel, Hell oder System sowie Ruhig oder Dicht, gespeichert je Gerät. Die Seite lässt sich auf den Startbildschirm legen. | `apps/web/index.html`, `apps/web/public`, `packages/ui/src/tokens.css` | Kein Aufblitzen der falschen Farbe beim Laden, CSP unverändert | S |
| 9 | **Stand je Integration:** „vor 8 s“ auf jeder Karte, gemessen an der letzten erfolgreichen Abfrage. Fragt eine Integration mehrere Dinge ab und bleibt eines länger aus als sein dreifacher Takt, steht dessen Alter als Hinweis da. Nach einem Neustart zählt bis zur ersten Abfrage der gespeicherte Zeitpunkt der Objekte. | `apps/server/src/collect/scheduler.ts`, `packages/contracts/src/plugins.ts` | Test: Eine von mehreren Abfragen hängt, die Karte zeigt es | S |

### Etappe 3: Inhalte

| Nr. | Schritt | Wo | Fertig, wenn | Größe |
|---|---|---|---|---|
| 10 | **Diagramm-Baustein:** Fadenkreuz, Pfeiltasten, „Als Tabelle“, Grenzlinie, Markierungen für Ereignisse, Lücken als Lücken. | `packages/ui` | Tests für Skala, Lücken und Tastatur | M |
| 11 | **Eine Seite je Objekt** (Gast, Container, Prüfung, Gerät …): Verläufe über 24 Stunden bis 1 Jahr, Eckdaten, zugehörige Objekte, Aktionen, Ereignisse. Docker-Log und UniFi-Ports ziehen dorthin um, alte Adressen leiten weiter. Namen und Einheiten der Messwerte liefert das Plugin. Grenzlinie und Liste gelaufener Aktionen sehen nur Admins, weil nur sie heute Regeln und Protokoll lesen dürfen. | neu `GET /api/entities/:id` und Route `/o/$entityId`, `packages/web-sdk` | Review: Jede Rolle sieht dort nur, was sie heute sieht | L |
| 12 | **Suche mit Strg K:** Objekte, Seiten und Aktionen. Aktionen laufen durch die vorhandene Bestätigung. | `apps/web/src/app` | Review. Bedienung nur mit Tastatur möglich | M |
| 13 | **Lage und Handlungsliste** oben auf der Übersicht: ein Satz („2 Hinweise, sonst läuft alles“), darunter offene Alarme und auffällige Objekte ohne Alarm. Sie ersetzt die Alarmkarte und behält deren Knopf „Übernehmen“. | `dashboard.tsx`, `alerts.tsx` | Jeder Eintrag führt zum Objekt. Fehlt eine Quelle, steht das da, statt „läuft alles“ | M |
| 14 | **Zeitachse der letzten 24 Stunden:** Ausfälle, Backups, Aktionen, wahlweise als Liste. Die Aktionen sehen nur Admins. Die Backup-Zeiten liefert der Web-Teil des PBS-Plugins aus vorhandenen Daten, das ist je Gast die letzte Sicherung. | neu `GET /api/timeline` aus `alert_events` und `action_runs`, `packages/web-sdk` | Review: Rechte wie heute | M |
| 15 | **Kompakte Karten**, neun Stück. Ein Plugin ohne eigene Karte zeigt solange seine heutigen Widgets. Reihenfolge und ausgeblendete Karten bleiben erhalten. | `packages/plugins/*/web`, `packages/web-sdk` | Übersicht höchstens 2 Bildschirme, am Handy höchstens 5 | L |
| 16 | **Abschluss:** Ungenutztes entfernen, Ergebnis mit der Vorschau vergleichen. | `apps/web`, `packages/plugins/*/web` | Alle Ziele aus Abschnitt 6 nachgemessen | S |

**Reihenfolge:** Jede Seite entsteht, bevor etwas auf sie verweist. Die Knöpfe verlassen die Übersicht (15) erst, wenn
sie auf den Seiten aus 6 und 11 stehen.

**Proxy:** Schritt 2 ändert mit dem Caddyfile die Konfiguration des Proxys im Betrieb. Sie steckt im Web-Image und geht
deshalb, wie jeder andere Schritt, erst mit deinem Merge live.

**Vorlage:** Aufbau und Navigation legen die Beschreibungen oben fest, weil die Vorschau nicht ins Repo kommt. Farben,
Schriften und Regeln aus `docs/design/README.md` gelten weiter, der alte Prototyp unter `design/` bleibt.

**Doku:** Jeder Schritt zieht nach, was er ändert. Betroffen sind ADR 0002 (eigene Diagramme statt uPlot), 0003
(Web-Vertrag der Plugins), 0004 (Board) und 0007 (Live-Verbindung), dazu `docs/PLUGINS.md`, `docs/design/README.md` und
`docs/SECURITY.md` (im Browser liegt künftig auch die Darstellung, nicht nur die Sprache).

**Aufwand:** grob 6 bis 9 Stunden reine Arbeitszeit von mir, geschätzt aus rund 20 PRs mit je zwei bis drei
Prüfläufen (CI 4 Minuten, e2e 2 Minuten, beides gemessen). Den Takt gibt deine Durchsicht vor.

## 6. Ziele zum Nachmessen

| Ziel | Heute | Danach |
|---|---|---|
| Übersicht bei 1440×900 | 8,3 Bildschirme | höchstens 2 |
| Übersicht bei 390×844 | 14,8 Bildschirme | höchstens 5 |
| Aktuelle Werte nach einem Deploy | erst nach Tabwechsel oder Neuladen | höchstens 10 s, nachdem der Server zurück ist |
| Anfragen durch ein fremdes Messwert-Ereignis | 16 | 0 |
| Startpaket | 146,7 KB | unter 150 KB, die Grenze bleibt |
| Messwerte mit sichtbarem Verlauf | 1 von 26 | alle, auf der Seite des Objekts |

**Was sich nicht ändert:** Rechte, Bestätigungen, Plugin-Vertrag auf dem Server, Aufbewahrung, CSP und ausgehende
Verbindungen.

**Bewusst nicht enthalten:** mehrere Boards, Schalten in Home Assistant, weitere Alarmkanäle, englische E-Mails.

## 7. Entscheidungen bei dir

| Frage | Worum es geht | Empfehlung | Antwort nötig |
|---|---|---|---|
| **1. Ereignisse genauer speichern?** | Der Alarmverlauf speichert nur den Namen des Objekts. Zeitachse und Objektseite können deshalb nur verlinken, wenn der Name eindeutig ist. Das braucht eine **Migration**. Kommt sie erst später, sind 11 und 14 doppelt anzufassen, und ältere Ereignisse bleiben ohne Link. | Ja | vor Schritt 11 |
| **2. Feste Kartenbreite, Alarme immer oben?** | Heute stellt jedes Konto die Breite der Karten (halb oder voll) und den Platz der Alarme selbst ein. In der Vorschau hat jede Karte eine Breite, die zu ihrem Inhalt passt, und die Handlungsliste steht fest oben. Beide Einstellungen fielen weg. | Ja, daher kommt ein Teil der kürzeren Übersicht | vor Schritt 13 |
| **3. Wer meldet sich, wenn das Dashboard selbst ausfällt?** | (a) Cloudflare kann per E-Mail warnen, wenn der Tunnel ausfällt [3]. Das braucht keinen Code, bemerkt aber nicht, wenn nur CT 101 steht. (b) Ein Timer auf CT 101 meldet sich alle paar Minuten bei einem Dienst wie Healthchecks.io [4]. Bleibt die Meldung aus, kommt von dort eine E-Mail. Das erfasst auch CT 101, braucht aber ein Konto bei einem Dritten. | (a) sofort einschalten. (b) zusätzlich, wenn der Dritte für dich in Ordnung ist | jederzeit |
| **4. Ruhezeiten und Wartungsmodus?** | Alarme eine Zeit lang nicht verschicken, zum Beispiel während eines Updates. Passt ohne Migration in die vorhandenen Tabellen. | Ja, nach Etappe 3 | nach Etappe 3 |
| **5. Push-Nachrichten aufs Handy?** | Braucht eine neue Abhängigkeit und läuft über die Dienste von Google, Apple und Mozilla. | Nein, E-Mail genügt | keine |

**Fester Termin, unabhängig vom Plan:** Am 16.01.2027 läuft die picomatch-Ausnahme in `osv-scanner.toml` aus. Danach
wird nichts mehr veröffentlicht. Am 26.12.2026 ist 4.0.7 weiter die neueste Version, einen Fix gibt es also noch nicht.
Bis 14.01.2027 brauche ich dafür entweder den Fix oder deine Verlängerung.

## 8. Grenzen der Vorschau

- Alle Namen und Werte sind erfunden. Abgeglichen mit dem Code sind Status, Aktionen und Alarmregeln. Gezeigt ist die
  Sicht eines Admins.
- Nicht gezeichnet sind die einzelnen Einstellungsseiten, das Formular für Alarmregeln, der Modus „Anordnen“ und die
  Unterseiten Jobs, Aufgaben, Anrufe, Clients und Geräte. Sie behalten ihren heutigen Inhalt im neuen Rahmen.
- Die Wahl „System“ für hell und dunkel fehlt im Menü der Vorschau, kommt aber mit Schritt 8.
- Geprüft: 100 axe-Läufe ohne Befund, kein seitliches Überlaufen bei 390 px, 12 Bedienabläufe, alle Links.

## 9. Quellen

Zum Verhalten der Live-Verbindung (Befund 1): [WHATWG HTML, Server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html)

1. [Drizzle ORM 1.0.0-rc.6](https://newreleases.io/project/npm/drizzle-orm/release/1.0.0-rc.6)
2. [Node.js 26, `node:sqlite`](https://nodejs.org/docs/latest-v26.x/api/sqlite.md)
3. [Cloudflare, Tunnel notifications](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/monitor-tunnels/notifications/)
4. [Healthchecks.io, Pricing](https://healthchecks.io/pricing)

Die Seiten zu 3 und 4 waren aus der Arbeitsumgebung nicht abrufbar, die Angaben stammen aus Suchtreffern. Vor der
Entscheidung bitte dort nachlesen.
