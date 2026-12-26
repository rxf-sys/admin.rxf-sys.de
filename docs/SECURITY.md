# Sicherheit (v2)

Lebendes Dokument zu ADR 0008. Es enthält die Bedrohungstabelle mit Stand der Umsetzung, die
ASVS-Checkliste (OWASP ASVS 5, Level 2) und den Meldeweg. Phase 8 prüft jede Zeile mit einem Test oder
einer dokumentierten manuellen Prüfung.

Stand: Phase 5.7 (23.12.2026).

## Sicherheitslücken melden

Bitte **nicht** als öffentliches Issue. Stattdessen über GitHub: im Repository unter **Security → Report a
vulnerability** (private Meldung an den Owner). Die Funktion muss der Owner einmal unter Settings → Code
security → „Private vulnerability reporting“ einschalten.

Gemeldet werden kann alles, was den Code betrifft (`apps/`, `packages/`, `infrastructure-v2/`). Der Altcode (v1)
ist entfernt und wird nicht mehr gepflegt.

## Bedrohungen und Stand

| # | Bedrohung | Gegenmaßnahme | Stand |
|---|---|---|---|
| T1 | Übernahme einer frisch gestarteten Instanz | Setup-Code nur im Log, nur als Hash gespeichert, je Neustart neu, gedrosselt (5 je 5 min je IP, 20 je h global) | umgesetzt (4.3) |
| T2 | Passwort-Raten, Credential Stuffing | Argon2id (19 MiB, t=2), Liste häufiger Passwörter, Backoff je Konto ab 5 Fehlversuchen, 20 Fehlversuche je IP in 10 min, 2FA-Pflicht | umgesetzt (4.3) |
| T3 | Sitzungsdiebstahl | `__Host-rxf_session` (`HttpOnly`, `Secure`, `SameSite=Lax`), nur Hash in der DB, Rotation bei Login und 2FA, 12 h Leerlauf / 7 Tage absolut, Sitzungsliste mit „überall abmelden“, Live-Stream endet mit der Sitzung | umgesetzt (4.3, 4.4b, 4.5a) |
| T4 | CSRF | Synchronizer-Token `X-CSRF-Token`, `Sec-Fetch-Site`/`Origin` gegen `Host` | umgesetzt (4.3) |
| T5 | XSS → Sitzung/Aktionen | strikte CSP ohne `unsafe-inline` mit `require-trusted-types-for 'script'` (Caddy); React-Escaping; kein `dangerouslySetInnerHTML`; e2e schlägt bei jedem CSP-Verstoß fehl | umgesetzt (4.5, 4.6) |
| T6 | Rechteausweitung | jede Route deklariert Rolle, 2FA, CSRF und Re-Auth, sonst startet der Server nicht (Default deny, getestet) | umgesetzt (4.3, 5.2a: Aktionen je Instanz freischaltbar, Rolle je Aktion serverseitig) |
| T7 | Gefährliche Aktion durch alte Sitzung | Re-Auth-Fenster 10 min für Instanzen anlegen und löschen, Ziele und Secrets ändern, Konten verwalten, eigenes Passwort, Backup-Codes und zweiten Faktor ändern, Testdaten aufnehmen | umgesetzt (5.2a: `risk: high` mit Re-Auth und eingetipptem Zielnamen; B4: Kontenverwaltung) |
| T8 | SSRF ins LAN | Ziel-Allowlist je Instanz, Prüfung der aufgelösten IP gegen Loopback/Link-Local/eigene Adressen (auch gegen DNS-Rebinding), keine Redirects, Ziele nur für Admins mit Re-Auth | umgesetzt (4.4a) |
| T9 | Zu weite Geräte-Rechte | Request-Allowlist (Methode + Pfad) für Collectors, kodierte Separatoren abgelehnt | umgesetzt (5.2a: eigene Allowlist je Aktion, abgelehnte Läufe im Audit-Log; D3: eigene Allowlist je Abfrage auf Wunsch, nur `GET` oder `POST` mit fester SOAP-Action; C7: SOAP der FRITZ!Box nutzt für Lesen und Schreiben denselben Pfad, darum prüft der Kern auch die Action im Header. **Restrisiko:** Im Modus `off` (HTTP) schützt Digest die Action nicht, ein Angreifer im LAN könnte sie austauschen; Sitzungs-ID und Anrufliste gehen dort im Klartext) |
| T10 | MITM zu selbstsignierten Geräten | TLS-Modi `system`, `pin-leaf`, `pin-spki`, `ca`; der Pin wird vor dem ersten Byte geprüft; TOFU-Dialog im Onboarding | umgesetzt (5.2b: Pins für `tofu`-Ziele im Kern, Vertrauen nur mit Re-Auth und erneuter Prüfung, Collectors stoppen bei Abweichung, Audit alt/neu); Alarm „Zertifikat geändert“ folgt mit Phase 7 |
| T11 | Secret-Leck über Backup, Logs, Fehler | AES-256-GCM mit Bindung an Instanz/Feld/Schlüssel, Master-Schlüssel getrennt (Docker-Secret), Redaction in Logs und Audit, Tests auf Lecks | umgesetzt; Schlüsseltausch mit `rxf rotate-key` (D9). **Restrisiko:** Alte Sicherungen bleiben mit dem alten Schlüssel lesbar (`docs/OPERATIONS.md`) |
| T12 | Kompromittierte Abhängigkeit | Lockfile + `--frozen-lockfile`, Install-Skripte nur per Allowlist, osv-scanner, Trivy, Actions auf SHA gepinnt, signierte Images (cosign) | umgesetzt; Dependabot für v2 (npm, Go, Images, Actions) mit 7 Tagen Wartezeit, wöchentlicher Neubau der Images (D10). Beides wirkt erst, wenn die Dateien auf `main` liegen |
| T13 | Container-Ausbruch | non-root (UID 10001), read-only, `cap_drop: ALL`, `no-new-privileges`, kein Docker-Socket, Speicherlimits | umgesetzt (4.6) |
| T14 | Docker-API als root-Äquivalent | nur über socket-proxy, LAN + Proxmox-Firewall | umgesetzt (5.7: Plugin verlangt den Proxy, `PROXY_TOO_PERMISSIVE` im Test und bei jedem Lauf, Neustart geschützter Container nur als `high`). **Restrisiko:** `CONTAINERS=1` gibt jedem, der Port 2375 erreicht, auch die Umgebungsvariablen der Container; davor schützt nur die Firewall-Regel (nur CT 101). Mit `ALLOW_LOGS=1` gilt das auch für die Logs. Das Plugin liest die Container-Details für den Health-Verlauf und verwirft dabei alles andere, auch die Umgebungsvariablen |
| T15 | Abfluss personenbezogener Daten | keine Telemetrie, nichts davon im Log; Sichtbarkeit je Rolle | teilweise: Container-Logs, die Ausgabe der Health-Prüfungen (D3), die Client-Liste von UniFi (D5) und die Anrufliste der FRITZ!Box (C7) gibt es erst ab Operator, auf Abruf, ungespeichert und mit Eintrag im Audit-Log. Gespeicherte Daten darf jede Rolle lesen. Bewusst dabei sind Namen und Zeiten, ohne die das Überwachen keinen Sinn ergibt: Geräte aus Tailscale (mit online/offline), Gäste, Container, Backup-Gruppen mit Kommentar, Aufgaben mit Fehlertext, Zonen und geprüfte Adressen |
| T16 | Selbst-Aussperren durch Aktionen | Aktions-Flag `cutsAccess` mit Warnung | umgesetzt (5.2a: Flag `cutsAccess`, Warnung im Dialog) |

Weitere Schutzmaßnahmen aus Phase 4:

- Client-IP: `CF-Connecting-IP` gilt nur von cloudflared (CT 110), der Server glaubt `X-Forwarded-For`
  nur von Caddy.
- Pull-Deploy: Das Deploy-Skript prüft die cosign-Signatur gegen den Workflow, zieht per Digest und rollt
  bei einem Fehler zurück.
- Tägliches Backup per `VACUUM INTO` (14 Tage).

## Akzeptierte Befunde

| Befund | Wo | Gültig bis | Begründung |
|---|---|---|---|
| GHSA-fc5q-39xc-vjpf (picomatch ReDoS) | `osv-scanner.toml` | 16.01.2027 | nur Dev-/Build-Werkzeuge, Muster aus eigener Konfiguration; am 16.12.2026 um 30 Tage verlängert, es gibt noch keine Version mit Fix |

Läuft ein Eintrag ab, wird der jeweilige CI-Job wieder rot.

Seit 16.12.2026 baut das Web-Image Caddy selbst (`infrastructure-v2/caddy`, Go 1.27.5, aktuelle `x/net` und
`compress`), weil das offizielle Caddy-Binary bekannte Lücken in Go-Bibliotheken enthielt. Damit entfällt die
Ausnahme für CVE-2026-78661. Mit jedem Caddy-Release `go.mod` aktualisieren.

## ASVS 5 (Level 2), Stand je Kapitel

| Kapitel | Stand | Belege / offen |
|---|---|---|
| V1 Encoding and Sanitization | umgesetzt | React-Escaping, parametrisierte SQL-Abfragen (drizzle, gebundene Parameter), keine Template-Engine |
| V2 Validation and Business Logic | umgesetzt | zod-Schemas für jede Route und jeden Schnappschuss; Fehler nennen Pfade, keine Werte |
| V3 Web Frontend Security | umgesetzt | CSP, Trusted Types, HSTS, `X-Content-Type-Options`, COOP/CORP, `frame-ancestors 'none'`, `__Host-`-Cookie |
| V4 API and Web Service | umgesetzt | JSON-only, einheitliches Fehlerformat, `Cache-Control: no-store`, Antworten gegen Schemas serialisiert |
| V5 File Handling | nicht anwendbar | keine Uploads; der Import/Export von Boards (D7) entfällt |
| V6 Authentication | umgesetzt | Argon2id, Längen- und Listenprüfung, Backoff, TOTP mit Replay-Schutz, Backup-Codes, Passkeys mit Nutzerverifikation (WebAuthn, RP-ID = Hostname) |
| V7 Session Management | umgesetzt | 256-Bit-Token, Hash in DB, Rotation, Timeouts, Widerruf, Re-Auth-Fenster |
| V8 Authorization | umgesetzt | Default deny je Route, Rollen nur serverseitig, Aktionen je Instanz freischaltbar mit Mindestrolle (5.2a); Kontenverwaltung und Audit-Log nur für Admins, letzter aktiver Admin geschützt (B4, B5) |
| V9 Self-contained Tokens | nicht anwendbar | keine JWTs |
| V10 OAuth and OIDC | umgesetzt | nur als OAuth-Client: Tailscale mit Client Credentials, Scope `devices:core:read`; Token nur im Speicher der Instanz (`packages/sdk/src/tokens.ts`), nie in DB, Log oder Antwort |
| V11 Cryptography | umgesetzt | AES-256-GCM (`node:crypto`), zufällige IVs, Schlüssel-ID; Rotation mit `rxf rotate-key` |
| V12 Secure Communication | umgesetzt | TLS endet bei Cloudflare; zu Geräten TLS mit Pinning; kein globales Abschalten der Prüfung |
| V13 Configuration | umgesetzt | Secrets nie in ENV (Produktion), Header zentral, keine Debug-Endpunkte, Images gehärtet |
| V14 Data Protection | teilweise | Secrets verschlüsselt, Backups ohne Schlüssel wertlos; Aufbewahrung personenbezogener Daten folgt mit den Plugins |
| V15 Secure Coding and Architecture | umgesetzt | Abhängigkeiten nur mit Freigabe, Lieferkette (T12), Plugins nur aus dem Repo mit Review |
| V16 Security Logging and Error Handling | umgesetzt | persistentes Audit-Log ohne Secrets, 365 Tage, Ansicht und Export nur für Admins (B5); strukturierte Logs mit Redaction, generische 500er |
| V17 WebRTC | nicht anwendbar | – |

Die Prüfung je Einzelanforderung mit Nachweis folgt in Phase 8.
