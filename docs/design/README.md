# Design-System v2

- **Stand:** 18.10.2026 (Phase 3)
- **Bezug:** ADR 0001 §3 (Signal, dark-first), ADR 0002 (CSS Custom Properties + CSS Modules), ADR 0008 (CSP ohne Inline-Scripts)
- **Dateien:** `packages/ui/src/` (`tokens.css` und `fonts/`, bis Phase 4.1 unter `design/`; Bausteine `*.tsx`), `design/preview/`

Das Design-System übernimmt die Marke **Signal** aus `rxf-sys/www.rxf-sys.de`
und erweitert sie für ein Betriebs-Dashboard:

- dichtere Tabellen und Bedienelemente
- semantische Statusfarben, getrennt vom Akzent
- Diagrammpalette
- Motion-Regeln

Dunkel ist das Primär-Theme, hell wird vollständig unterstützt. Was gilt, steht unter „Darstellung und Dichte“.

`tokens.css` ist die einzige Quelle für Farben, Typo, Abstände und Motion.
Seit Phase 4.1 liegt sie im Paket `@rxf/ui` und wird von `apps/web` als
`@rxf/ui/tokens.css` importiert; die Vorschau verweist auf dieselbe Datei.
Komponenten nutzen ausschließlich die Variablen, nie Hex-Werte.

## Vorschau öffnen

```bash
python3 -m http.server 8765 --bind 127.0.0.1   # im Repo-Wurzelverzeichnis
# http://127.0.0.1:8765/design/preview/index.html
```

`preview/index.html` funktioniert auch direkt per `file://`, weil die Vorschau nur
klassische Scripts nutzt.

Die Vorschau ist ein Wegwerf-Prototyp in Vanilla-JS ohne Build und ohne
Dependencies. Sie legt Aussehen und Verhalten fest, aber nicht den Code: Phase 4
baut alles in React neu.

| URL-Parameter | Werte | Wirkung |
|---|---|---|
| `data` | `demo`, `worst`, `empty` | Datensatz: normal, Härtefall (500 Gäste, lange und Unicode-Namen, 23 Alarme, Fehler), leer |
| `theme` | `dark`, `light` | Theme erzwingen; sonst gilt `prefers-color-scheme` |
| `chrome` | `0` | Devbar und Varianten-Picker ausblenden (für Screenshots) |
| `login` | `normal`, `error`, `locked`, `2fa`, `setup` | Zustand der Anmeldeseite |
| `card` | `calm`, `dense`, `status` | Kartenvariante im Dashboard |
| `cat` | `grid`, `list`, `groups` | Katalogansicht im Onboarding |

Ansichten:

- `#/` (Übersicht)
- `#/login`
- `#/onboarding/{catalog,connect,permissions,layout}`
- `#/dashboard`, `#/dashboard/edit`
- `#/p/proxmox-ve/guests`, `#/p/proxmox-ve/guests/104`
- `#/settings/infrastructure`

## Regeln

1. **Akzent ist Fläche, kein Text auf hell.**
   - `#FFC21A` auf Weiß hat nur 1,62:1.
   - Auf hell trägt Gelb nur Flächen (Primärknopf, aktiver Schritt, Auswahlrahmen); Text darauf ist `--on-accent`.
   - Auf dunkel darf `--accent-ink` Text sein (10,15:1).
2. **Status nie nur über Farbe.**
   - Jeder Status hat Icon und Text (`statusEl`, `badge`).
   - Statusfarben sind reserviert und werden nie für Diagrammreihen benutzt.
3. **Kein Abschwächen per `opacity` bei Text.**
   - Veraltete Widgets und der Bearbeitungsmodus haben anfangs Text auf 3,1:1 gedimmt; axe hat das gefunden.
   - Heute gilt: veraltet zeigt ein Banner und entsättigt nur Grafiken, im Bearbeitungsmodus bleibt der Inhalt voll lesbar und ist nur nicht klickbar.
4. **Widgets schneiden nie ab und scrollen nie.**
   - Desktop: feste Zeilenhöhe. Listen (`data-fit`) kürzen sich auf das, was passt, und zählen den Rest in „N weitere“.
   - Reicht das nicht, entfallen nachrangige Blöcke ganz. Das betrifft vor allem S-Widgets im Bearbeitungsmodus.
   - Unter 720 px wachsen Widgets mit dem Inhalt.
   - Phase 4 setzt das als Hook mit `ResizeObserver` um.
5. **Schmale Widgets per Container Query.**
   - `.widget` ist ein `inline-size`-Container.
   - Unter 260 px Breite werden Kennzahlen und Statuschips kompakter.
   - Die Regel hängt an der Widgetbreite, nicht am Viewport.
6. **Zahlen deutsch.**
   - `Intl.NumberFormat('de-DE')`, kompakt als „Tsd.“, „Mio.“, „Mrd.“
   - Bytes binär (GiB, TiB)
   - Zeiten relativ („vor 12 Sekunden“), Datum TT.MM.JJJJ
   - Tabellenzahlen mit `tabular-nums`
7. **Eine Hero-Zahl je Ansicht** (`--fs-hero`), alle anderen Kennzahlen höchstens `--fs-6`.
8. **Motion nach Emil Kowalski.**
   - ease-out für Ein- und Ausblenden, nichts über 300 ms.
   - Die Befehlspalette erscheint ohne Animation, weil sie häufig benutzt wird.
   - Drücken skaliert auf 0,97.
   - Bei `prefers-reduced-motion` entfällt Bewegung; Überblendungen bleiben mit 120 ms.
9. **Semantik vor ARIA.**
   - Keine Blockelemente oder Überschriften in Buttons.
   - Jede Ansicht hat genau ein `h1` und ein `main`, Widget-Titel sind `h2`.
   - Dialoge sind native `<dialog>`.
   - Menüs und Drawer geben den Fokus an den Auslöser zurück.
10. **Gefährliche Aktionen** zeigen Risiko, Folgen und Audit-Hinweis:
    - Risiko „mittel“: bestätigen.
    - Risiko „hoch“: Namen eintippen und Passwort eingeben (Re-Auth, ADR 0005).

## Tokens

### Flächen und Text

Kontrast nach WCAG 2.2, gemessen am 18.10.2026. Alle Text-Tokens liegen auf
allen drei Flächen über 4,5:1.

| Token | Dunkel | Hell | Kontrast dunkel (bg / surface / tile) | Kontrast hell (bg / surface / tile) |
|---|---|---|---|---|
| `--bg` | `#121517` | `#F4F5F2` | – | – |
| `--surface` | `#1B2024` | `#FFFFFF` | – | – |
| `--tile` | `#252B30` | `#E9EBE6` | – | – |
| `--ink` | `#F1F2EE` | `#1C2125` | 16,31 / 14,61 / 12,73 | 14,83 / 16,23 / 13,52 |
| `--body` | `#C9CED2` | `#3B4248` | 11,56 / 10,36 / 9,03 | 9,32 / 10,20 / 8,50 |
| `--muted` | `#A9B0B6` | `#535B62` | 8,36 / 7,49 / 6,53 | 6,31 / 6,91 / 5,75 |
| `--faint` | `#8F979D` | `#626A71` | 6,18 / 5,54 / 4,83 | 5,02 / 5,50 / 4,58 |
| `--focus` | `#FFC21A` | `#1C2125` | 11,34 auf bg | 16,23 auf surface |

### Status

| Token | Dunkel | Hell | Kontrast dunkel (bg / surface / tile) | Kontrast hell (bg / surface / tile) | Badge auf `-soft` (dunkel surface/tile, hell) |
|---|---|---|---|---|---|
| `--ok` | `#57C98A` | `#1A7541` | 8,84 / 7,92 / 6,90 | 5,24 / 5,73 / 4,77 | 6,02 / 5,25, 4,92 |
| `--warn` | `#F2994A` | `#A64D08` | 8,23 / 7,38 / 6,43 | 5,21 / 5,70 / 4,74 | 5,63 / 4,86, 4,82 |
| `--crit` | `#FF8A80` | `#B3261E` | 8,03 / 7,19 / 6,27 | 5,97 / 6,54 / 5,44 | 5,52 / 4,81, 5,24 |
| `--unknown` | `#A3AAB0` | `#5F676E` | 7,80 / 6,99 / 6,09 | 5,25 / 5,75 / 4,79 | 5,43 / 4,68, 4,93 |
| `--paused` | `#8FAAC4` | `#4A6580` | 7,61 / 6,82 / 5,94 | 5,54 / 6,06 / 5,05 | 5,18 / 4,52, 5,00 |

Angepasst in Phase 3, nachdem axe 4,21:1 bei Badges gemeldet hatte:

| Token | Theme | vorher | jetzt |
|---|---|---|---|
| `--ok` | hell | `#1F7F47` | `#1A7541` |
| `--warn` | hell | `#B4540A` | `#A64D08` |
| `--unknown` | dunkel | `#98A0A6` | `#A3AAB0` |

### Diagramme

Die Palette ist die dataviz-Referenzpalette in fester Reihenfolge, nie zyklisch.
Eine neunte Reihe wird zu „Sonstige“ zusammengefasst. Es gibt immer nur eine
y-Achse.

Ergebnis von `validate_palette.js`, 18.10.2026:

| Theme | Fläche | Ergebnis | Schlechteste Werte |
|---|---|---|---|
| dunkel | `#1B2024` | alle Prüfungen bestanden | CVD ΔE 8,4 (protan), Normalsicht ΔE 19,3 |
| hell | `#FFFFFF` | bestanden mit Kontrastwarnung | `--series-3` 2,82, `--series-4` 2,17, `--series-5` 2,69 |

Die Kontrastwarnung im hellen Theme verpflichtet zu zwei Ausgleichen:

- Jedes Diagramm hat eine Legende ab zwei Reihen sowie Direktlabels.
- Jedes Diagramm hat den Schalter „Als Tabelle“.

`Chart` aus `@rxf/ui/chart` zeichnet, wie sich ein Messwert über die Zeit entwickelt hat (seit dem 31.12.2026). Es ist
eigenes SVG ohne Bibliothek und passt in jede Breite, weil jede Stelle in Prozent angegeben ist.

- **Eine Reihe je Diagramm.** Messwerte desselben Zeitraums stehen untereinander in `Charts`: Wo man in einem liest,
  erscheint die Linie in allen.
- **Skala ab null,** und nur dann ist die Fläche gefüllt. Bedeutet null nichts, etwa bei Temperaturen, gilt
  `fromZero: false`. Prozent bekommt `upTo: 100`, Speicher `steps: 'binary'`, Anzahlen `steps: 'whole'`. Mit wie vielen
  Nachkommastellen die Skala beschriftet wird, sagt sie `format`, damit kein Schritt gerundet dasteht. Wechselt die
  Einheit mit der Größe, wie von MiB zu GiB, wählt `format` die Stellen selbst.
- **Lücken bleiben Lücken.** Wird seltener gemessen, als ein Schritt lang ist, sagt `gapMs`, wie lange Stille normal ist.
- **Grenze** (`limit`) als gestrichelte Linie. Name und Zahl stehen unter dem Diagramm, sonst verdecken sie die Werte
  genau dann, wenn diese der Grenze nahe kommen. Sie streckt die Skala nur, solange die Werte dann noch ein Drittel der
  Höhe füllen. Sonst zeigt ein Pfeil, wo sie liegt.
- **Ereignisse** (`marks`) als senkrechte Linien mit Namen. Ist dafür kein Platz, steht er beim Wert und in der Tabelle.
- **Lesen:** Unter Maus oder Finger erscheinen Linie und Wert. Für die Tastatur ist das Diagramm ein Schieberegler:
  Pfeile, Bild auf und ab, Pos1, Ende, und Escape beendet. Eine Lücke ist eine Stelle wie jede andere.
- **„Als Tabelle“** zeigt denselben Inhalt als Text, das Neueste zuerst.

### Typo

Schriften liegen lokal unter `packages/ui/src/fonts/`, Lizenz OFL-1.1 (siehe
`LICENSE-*.txt`), kein CDN:

- Archivo (variabel, Überschriften)
- Atkinson Hyperlegible Next (Text)
- Atkinson Hyperlegible Mono (IDs, IPs, Tokens)

| Token | Größe | Einsatz |
|---|---|---|
| `--fs-1` | 12 px | Achsen, Mikrolabels |
| `--fs-2` | 13 px | Meta, Tabellen-Zusatz |
| `--fs-3` | 14 px | Tabellenzellen, dichte UI |
| `--fs-4` | 15 px | Standard-UI und Fließtext |
| `--fs-5` | 17 px | Widget-Titel, Betonung |
| `--fs-6` | 20 px | Abschnitte, Kennzahlen |
| `--fs-7` | 26 px | Seitentitel (Archivo) |
| `--fs-8` | 34 px | Login und Onboarding (Archivo) |
| `--fs-hero` | 48 px | die eine Hero-Zahl |

### Abstände, Radien, Größen

| Gruppe | Werte |
|---|---|
| Abstand `--sp-1` … `--sp-10` | 4, 8, 12, 16, 20, 24, 32, 40, 56, 72 px |
| Radien | Karte 22, innen 14, Control 12, klein 8, Pille 999 |
| Controls | Höhe 40 (klein 32), Zeile 40 (Touch 48), Mindest-Trefferfläche 44 |
| Layout | Sidebar 248, Inhalt max. 1680, Rasterzeile 156 (unter 720 px automatisch), Abstand 16 |

### Motion

| Token | Wert | Einsatz |
|---|---|---|
| `--dur-1` | 150 ms | Hover, Tooltips |
| `--dur-2` | 200 ms | Menüs, Popover |
| `--dur-3` | 250 ms | Dialoge, Drawer |
| `--dur-4` | 300 ms | Obergrenze |
| `--ease-out` | `cubic-bezier(0.23, 1, 0.32, 1)` | Ein- und Ausblenden |
| `--ease-drawer` | `cubic-bezier(0.32, 0.72, 0, 1)` | Drawer |

## Bausteine

Seit dem 30.12.2026 kommt aus `@rxf/ui` auch, was mehrere Plugins zeigen. Vorher brachte jedes Plugin eigene Kopien
derselben Regeln mit, und sie liefen langsam auseinander.

| Baustein | Wofür |
|---|---|
| `Stack`, `Section`, `Head`, `PageTitle`, `Note` | Aufbau: was untereinander steht, Karte auf einer Seite, Text links und Knopf rechts, Seitentitel mit langen Namen, Hinweis oder Fehler |
| `Status` | Zustand als Punkt und Wort. `off` ist ein leerer Ring: nichts ist gestört, es ist nur nichts da |
| `List`, `Row`, `Entry` | ein Objekt je Zeile: Zustand, Name, Zusatz, Werte. Ohne Zustand in Worten bleibt nur der Punkt, dann muss der Wert sagen, was er bedeutet. `Entry` ist für Texte beliebiger Länge. Unter 560 px Breite der Liste bekommt der Name eine eigene Zeile; es zählt die Liste, nicht das Fenster, denn eine Karte kann halb so breit sein |
| `Value`, `Detail`, `linkClass`, `titleLink` | Wert am Ende einer Zeile, Kleingedrucktes, Links im Text und als Name einer Zeile |
| `Meters`, `Meter` | Auslastung als Balken mit Prozentwert, mit `inTable` in der Zelle einer Tabelle. Ohne Messwert erscheint nichts |
| `Actions`, `Button` | Knöpfe eines Objekts und was der letzte Druck ergeben hat |
| `Table` | Tabelle. `th` mit `scope="row"` ist der Name der Zeile |
| `Chart`, `Charts` | Verlauf eines Messwerts als Linie oder Tabelle, Regeln unter „Diagramme“. Eigener Eingang `@rxf/ui/chart`, damit er nie im Startpaket landet |
| `Icon` | Zeichen der Navigation und der Plugins. Immer Schmuck: Was es bedeutet, steht daneben in Worten |
| `Choice` | eine von wenigen Möglichkeiten, alle sichtbar, zum Beispiel ein Filter. Mit `titled` steht der Name darüber |
| `Tabs`, `tabClass` | Seiten, die zusammengehören. Die Links baut der Kern, die offene trägt `aria-current` |
| `Form`, `FieldGrid`, `FieldSet`, `Steps`, `TextField`, `TextArea`, `SelectField`, `Checkbox` | Formulare. Hinweis und Fehler stehen beide da und sind mit dem Feld verknüpft |

- **Aufnahme:** Ein Baustein entsteht mit dem zweiten Plugin, das ihn braucht. Was nur eines zeichnet, bleibt dort,
  zum Beispiel das Log von Docker und die kleinen Verläufe von Uptime.
- **Kein `className`:** Bausteine lassen sich von außen nicht umfärben oder verschieben. Fehlt eine Variante, bekommt
  der Baustein sie für alle.
- **Keine Texte:** Beschriftungen kommen übersetzt vom Aufrufer.
- **Der Kern** (`apps/web/src/ui`) hat eigene, größere Knöpfe und Dialoge. Bausteine sind für das Innere der Karten.

## Logo

Gewählt am 24.12.2026: „Chronograph“. Zwei Uhrzeiger kreuzen sich zum x aus rxf, darum ein Ring aus Indizes.

- **Zifferblatt immer dunkel** (`--logo-dial`), auch im hellen Theme: Gold hat auf hellem Grund zu wenig Kontrast.
- **Zwei Fassungen:** `large` mit 60 Strichen, `small` bis 32 px mit 12 kräftigeren Strichen und breiteren Zeigern.
- **Farben:** `--accent-soft-light`, `--accent`, `--logo-shade`, `--logo-deep`. Keine Verläufe, keine Schatten.
- **Name daneben:** Das Zeichen ist dekorativ (`aria-hidden`), der Name steht immer als Text dabei.
- **Dateien:** `apps/web/src/ui/Logo.tsx`. In `apps/web/public` wiederholen `favicon.svg` (`small`),
  `icon-192.png` und `icon-512.png` (`large`, rund) sowie `apple-touch-icon.png` und `icon-maskable-512.png` (`large`
  auf vollflächigem Grund) Formen und Farben. Sie sind bei Änderungen mitzuziehen.

## Darstellung und Dichte

Stand 31.12.2026. Beides wählt man am Konto unten in der Seitenleiste, am Handy im Menü.

| Wahl | Möglichkeiten | Am `<html>` | Im `localStorage` |
|---|---|---|---|
| Darstellung | Dunkel, Hell, System (Vorgabe) | `data-theme="dark"` oder `"light"` | `rxf.theme` |
| Dichte | Ruhig (Vorgabe), Dicht | `data-density="dense"` | `rxf.density` |

- **Je Gerät, nicht je Konto:** Handy und Schreibtisch brauchen Verschiedenes. Die
  Vorgabe hat keinen Eintrag. Offene Tabs folgen sofort.
- **Kein Aufblitzen:** `apps/web/src/boot.ts` setzt beides, bevor der Browser etwas zeichnet. Das kann nur ein
  klassisches Script im `<head>`. `vite.config.ts` lädt es als eigene Datei, denn die CSP erlaubt keines in der Seite
  (ADR 0008). Es darf nichts importieren.
- **Dicht nimmt nur Luft weg:** `tokens.css` verkleinert Abstände, Rundungen und Zeilenhöhen, die Schrift bleibt. Knöpfe
  werden nur dort niedriger, wo es allein Maus oder Touchpad gibt. Mit einem Touchscreen behalten sie ihre Größe.
- **Gedruckt wird immer hell:** Browser lassen den dunklen Hintergrund weg, und helle Schrift wäre auf Papier kaum zu
  lesen.
- **Auf dem Startbildschirm:** `apps/web/public/manifest.json` beschreibt die App. Sie öffnet ohne Leisten des Browsers
  und braucht wie im Tab eine Verbindung. Die Farbe der Systemleiste (`theme-color`) ist die der Seitenleiste und
  folgt der Wahl.

## Stand der Daten

Stand 31.12.2026. Unter dem Namen jeder Integration steht, wann zuletzt eine Abfrage geklappt hat: „gerade eben“,
„vor 5 s“, „vor 47 min“. Auf der Karte und auf ihren Seiten ist es derselbe Baustein
(`apps/web/src/app/freshness.tsx`).

- **Ruhig trotz neun Karten:** Sekunden zählen in Fünferschritten. Der Text hat eine feste Mindestbreite, damit die
  Knöpfe daneben nicht bei jeder Abfrage springen.
- **Bleibt ein Teil aus**, steht er daneben, in `--warn` und mit Zeichen: „Aufgaben: vor 47 min“.
- **Den genauen Zeitpunkt** zeigt der Mauszeiger.
- **Vorleseprogramme** hören „Stand: vor 5 s“ und „Überfällig: Aufgaben: vor 47 min“, denn Farbe und Zeichen hören sie
  nicht.

## Raster und Breakpoints

| Breite | Spalten | Verhalten |
|---|---|---|
| ab 1280 px | 12 | S = 3 × 1, M = 6 × 2, L = 6 × 3, XL = 12 × 2 (Spalten × Zeilen) |
| 900–1279 px | 6 | S = 3 Spalten, alles andere volle Breite |
| 720–899 px | 6 | Krümelpfad zeigt nur das letzte Element |
| 520–719 px | 2 | Widgets mit Inhaltshöhe |
| unter 520 px | 1 | Aktionsleisten als Raster, Onboarding-Schritte als „Schritt N von 6“ |

Die Seitenleiste gibt es ab 1024 px, siehe „Navigation“.

## Navigation

Stand 31.12.2026. Der Code liegt in `apps/web/src/app/navigation.tsx` und `AppLayout.tsx`.

- **Ab 1024 px** steht die Navigation links: Übersicht, Alarme, Protokoll, alle Integrationen, Einstellungen. Name und
  Konto bleiben stehen, dazwischen scrollt die Liste.
- **Darunter** steht oben eine Leiste mit Name und Verbindung und unten eine mit Übersicht, Alarmen und Menü. Das Menü
  ist ein Drawer mit derselben Navigation. Beide Leisten verdecken nichts, was den Fokus hat.
- **Ein Zeichen steht nur an Integrationen mit Problem.** Es zeigt das Schlimmste aus offenen Alarmen, Objekten mit
  Warnung oder Fehler und fehlschlagenden Abfragen. Lässt sich das nicht laden, steht „Zustand unbekannt“ darunter,
  denn ohne Zeichen sähe alles gut aus.
- **An „Alarme“ steht die Anzahl der offenen**, auch der übernommenen, und im Titel des Tabs noch einmal.
- **Einstellungen und Alarme sind je eine Seite mit Reitern.** Integrationen, Konten, Instanz, Regeln und Kanäle sehen
  nur Admins, ebenso das Protokoll. Alte Adressen führen auf die neuen.

## Varianten (Picker)

Die Vorschau zeigt zwei Entscheidungen als Varianten. Sie lassen sich über
den Picker unten wechseln, mit den Tasten 1–3 oder den Pfeiltasten.
Bildvergleich: `screenshots/variants-card-style.jpg` und
`screenshots/variants-catalog.jpg`.

| Entscheidung | Variante | Stärke | Schwäche |
|---|---|---|---|
| Kartenstil Dashboard | **Ruhig** (Standard) | Signal-typisch, viel Luft, Icon + Quelle im Kopf | zeigt am wenigsten pro Bildschirm |
| | **Dicht** | kleinere Köpfe und Abstände, mehr Inhalt je Widget, flache Karten mit Linie | wirkt technischer, weniger Marke |
| | **Statusleiste** | Status-Chip im Kopf, Quelle und Alter im Fuß; schnellstes Scannen | Fuß kostet Höhe, S-Widgets verlieren den Fuß |
| Katalog Onboarding | **Raster** (Standard) | Beschreibung sichtbar, gut bei 10–20 Plugins | lang auf dem Handy |
| | **Liste** | zeigt „Du brauchst: …“ je Plugin, kompakt | weniger einladend |
| | **Gruppiert** | ordnet nach Kategorie, skaliert auf viele Plugins | mehr Scrollen bei wenigen Plugins |

**Entschieden (19.10.2026):**

- Kartenstil „Ruhig“ ist Standard, „Dicht“ ist eine Benutzereinstellung.
- „Statusleiste“ entfällt.
- Katalog „Raster“; „Liste“ und „Gruppiert“ entfallen.

## Prüfnachweise (18.10.2026)

Werkzeuge:

- Playwright mit Chromium
- axe-core 4.14, mit Tags `wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa` und `best-practice`

Die Skripte liegen nicht im Repo; Phase 4 übernimmt die Prüfungen in die
Playwright-Suite. Übersichtsbilder aller Ansichten bei 1440 und 390 px, je
dunkel und hell, liegen unter `screenshots/views-*.jpg`.

| Prüfung | Umfang | Ergebnis |
|---|---|---|
| axe | 19 Zustände (11 Ansichten, 4 Login-Zustände, Worst case, leer) × 2 Breiten × 2 Themes, dazu Dialoge, Drawer, Menü, Palette, mobile Navigation | 0 Verstöße, auch nicht „moderate“/„minor“ |
| Interaktion | Tastatur-Verschieben, Rückgängig/Wiederholen, Größe, Entfernen, Palette, Menü, Bestätigung mittel/hoch, Toasts, Diagramm per Tastatur, Tabellen-Suche/Sortierung, TOFU, mobile Navigation, Sprunglink | 50 von 50 |
| Abschneiden in Widgets | 6 Breiten × 2 Datensätze × 3 Kartenvarianten, dazu Bearbeitungsmodus | nichts abgeschnitten |
| Horizontaler Überlauf | alle Ansichten × 3 Datensätze bei 390, 768, 1024, 1440 px | keiner |
| Konsole | alle Ansichten und Interaktionen | keine Fehler |

### Härtetest (break-ui) und Korrekturen

**Gebrochen**, jetzt behoben:

- Listen-Widgets schnitten bei festen Zeilenhöhen Einträge und den Link „N weitere“ ab (Worst case, Tablet, Handy). Lösung: Regel 4.
- Lange Speichernamen schoben Meter und Dienstkacheln aus dem Widget. Ursache: Grid-Items mit `min-width: auto`.
- Onboarding lief auf 390 und 1024 px horizontal über, weil die Schrittleiste nicht umbrechen konnte.
- Der Benutzer-Chip schob den Abmelden-Knopf aus der Sidebar, weil die Spalte nicht schrumpfte.
- Nach dem Ablegen eines Widgets per Tastatur ging der Fokus verloren.
- Für Hochrisiko-Aktionen reichte der eingetippte Name, das Passwort war nicht Pflicht.
- Der Link „Zum Inhalt springen“ setzte den Hash auf `#main`, der Router sprang dadurch zur Übersicht. Außerdem war der Link beim Fokussieren unsichtbar.

**Hässlich**, jetzt behoben:

- Gäste-Widget in S mit drei Kennzahlen
- „voll etwa am morgen“
- Statuslabels ohne Auslassungszeichen
- „1 von 5“ brach getrennt um
- Instanz-Reiter „in Arbeit“ zweizeilig

**Fragil**, jetzt behoben:

- Überschriften und Absätze in Buttons
- fehlendes `main` auf Login und Übersicht
- Logo-Link ohne Namen
- Suchknopf ohne Namen auf dem Handy
- Plus-Knopf innerhalb der Tablist

**Gehalten hat:**

- 500 Gäste mit Paginierung
- Unicode-Namen (Đặng-Thị-Ngọc-Hân)
- 23 Alarme
- leere Zustände mit nächstem Schritt
- Fehler-, Lade- und Veraltet-Zustände je Widget
- Kontrast der Text-Tokens

## Übergabe an Phase 4

- Erledigt in 4.1: `tokens.css` und `fonts/` liegen in `@rxf/ui`. Die `@font-face`-Pfade bleiben relativ.
- Die Fit-Logik (Regel 4) wird ein `useFitList`-Hook. Container Queries bleiben CSS.
- Dialoge auf Radix, Palette auf cmdk, Toasts auf sonner. Verhalten wie in der Vorschau, Fokus-Rückgabe inklusive.
- axe- und Interaktionsprüfungen dieser Phase als Playwright-Tests übernehmen.
