# Sicherheit (v2)

Lebendes Dokument zu ADR 0008. Es enthält die Bedrohungstabelle mit Stand der Umsetzung, die
ASVS-Checkliste (OWASP ASVS 5, Level 2) und den Meldeweg. Jede Zeile hat einen Nachweis: einen Test oder eine
dokumentierte manuelle Prüfung (Abschnitt „Nachweise“).

Stand: Schritt D12 (26.12.2026).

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
| T2 | Passwort-Raten, Credential Stuffing | Argon2id (19 MiB, t=2), Liste häufiger Passwörter, Backoff je Konto ab 5 Fehlversuchen, getrennt für Passwort und zweiten Faktor, 20 Fehlversuche je IP in 10 min, 2FA-Pflicht | umgesetzt (4.3) |
| T3 | Sitzungsdiebstahl | `__Host-rxf_session` (`HttpOnly`, `Secure`, `SameSite=Lax`), nur Hash in der DB, Rotation bei Login und 2FA, 12 h Leerlauf / 7 Tage absolut, Sitzungsliste mit „überall abmelden“, Live-Stream endet mit der Sitzung | umgesetzt (4.3, 4.4b, 4.5a) |
| T4 | CSRF | Synchronizer-Token `X-CSRF-Token`, `Sec-Fetch-Site`/`Origin` gegen `Host` | umgesetzt (4.3) |
| T5 | XSS → Sitzung/Aktionen | strikte CSP ohne `unsafe-inline` mit `require-trusted-types-for 'script'` (Caddy); React-Escaping; kein `dangerouslySetInnerHTML`; e2e schlägt bei jedem CSP-Verstoß fehl | umgesetzt (4.5, 4.6) |
| T6 | Rechteausweitung | jede Route deklariert Rolle, 2FA, CSRF und Re-Auth, sonst startet der Server nicht (Default deny, getestet) | umgesetzt (4.3, 5.2a: Aktionen je Instanz freischaltbar, Rolle je Aktion serverseitig) |
| T7 | Gefährliche Aktion durch alte Sitzung | Re-Auth-Fenster 10 min für Instanzen anlegen und löschen, Ziele und Secrets ändern, Konten verwalten, eigenes Passwort, Backup-Codes und zweiten Faktor ändern, Testdaten aufnehmen | umgesetzt (5.2a: `risk: high` mit Re-Auth und eingetipptem Zielnamen; B4: Kontenverwaltung) |
| T8 | SSRF ins LAN | Ziel-Allowlist je Instanz, Prüfung der aufgelösten IP gegen Loopback/Link-Local/eigene Adressen (auch gegen DNS-Rebinding), keine Redirects, Ziele nur für Admins mit Re-Auth | umgesetzt (4.4a) |
| T9 | Zu weite Geräte-Rechte | Request-Allowlist (Methode + Pfad) für Collectors, kodierte Separatoren abgelehnt | umgesetzt (5.2a: eigene Allowlist je Aktion, abgelehnte Läufe im Audit-Log; D3: eigene Allowlist je Abfrage auf Wunsch, nur `GET` oder `POST` mit fester SOAP-Action; C7: SOAP der FRITZ!Box nutzt für Lesen und Schreiben denselben Pfad, darum prüft der Kern auch die Action im Header. **Restrisiko:** Im Modus `off` (HTTP) schützt Digest die Action nicht, ein Angreifer im LAN könnte sie austauschen; Sitzungs-ID und Anrufliste gehen dort im Klartext) |
| T10 | MITM zu selbstsignierten Geräten | TLS-Modi `system`, `pin-leaf`, `pin-spki`, `ca`; der Pin wird vor dem ersten Byte geprüft; TOFU-Dialog im Onboarding | umgesetzt (5.2b: Pins für `tofu`-Ziele im Kern, Vertrauen nur mit Re-Auth und erneuter Prüfung, Collectors stoppen bei Abweichung, Audit alt/neu; Alarm `core/certificate-changed` seit B9) |
| T11 | Secret-Leck über Backup, Logs, Fehler | AES-256-GCM mit Bindung an Instanz/Feld/Schlüssel, Master-Schlüssel getrennt (Docker-Secret), Redaction in Logs und Audit, Tests auf Lecks | umgesetzt; Schlüsseltausch mit `rxf rotate-key` (D9). **Restrisiko:** Alte Sicherungen bleiben mit dem alten Schlüssel lesbar (`docs/OPERATIONS.md`). Ein Token in einer Uptime-URL ist kein Secret-Feld und steht unverschlüsselt in Datenbank und Sicherungen |
| T12 | Kompromittierte Abhängigkeit | Lockfile + `--frozen-lockfile`, Install-Skripte nur per Allowlist, osv-scanner, Trivy, Actions auf SHA gepinnt, signierte Images (cosign) | umgesetzt; Dependabot für v2 (npm, Go, Images, Actions) mit 7 Tagen Wartezeit, wöchentlicher Neubau der Images (D10) |
| T13 | Container-Ausbruch | non-root (UID 10001), read-only, `cap_drop: ALL`, `no-new-privileges`, kein Docker-Socket, Speicherlimits | umgesetzt (4.6) |
| T14 | Docker-API als root-Äquivalent | nur über socket-proxy, LAN + Proxmox-Firewall | umgesetzt (5.7: Plugin verlangt den Proxy, `PROXY_TOO_PERMISSIVE` im Test und bei jedem Lauf, Neustart geschützter Container nur als `high`). **Restrisiko:** `CONTAINERS=1` gibt jedem, der Port 2375 erreicht, auch die Umgebungsvariablen der Container; davor schützt nur die Firewall-Regel (nur CT 101). Mit `ALLOW_LOGS=1` gilt das auch für die Logs. Das Plugin liest die Container-Details für den Health-Verlauf und verwirft dabei alles andere, auch die Umgebungsvariablen |
| T15 | Abfluss personenbezogener Daten | keine Telemetrie, nichts davon im Log; Sichtbarkeit je Rolle | umgesetzt: Container-Logs, die Ausgabe der Health-Prüfungen (D3), die Client-Liste von UniFi (D5) und die Anrufliste der FRITZ!Box (C7) gibt es erst ab Operator, auf Abruf, ungespeichert und mit Eintrag im Audit-Log. Gespeicherte Daten darf jede Rolle lesen. Bewusst dabei sind Namen und Zeiten, ohne die das Überwachen keinen Sinn ergibt: Geräte aus Tailscale (mit online/offline), Gäste, Container, Backup-Gruppen mit Kommentar, Aufgaben mit Fehlertext, Zonen und geprüfte Hosts. Die Konfiguration der Instanzen (Benutzernamen, volle Prüf-URLs, Adressen) sehen nur Admins (D12). Ausnahmen mit Absicht: Uptime zeigt Host und Port, PBS und Docker nehmen den Host als Namen, wenn das Gerät keinen nennt. In den Entitäten stehen geprüfte URLs ohne Pfad und Parameter, weil darin ein Token stehen kann |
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
| V6 Authentication | umgesetzt | Argon2id, Längen- und Listenprüfung, Backoff, TOTP mit Replay-Schutz, Backup-Codes mit 125 Bit, Passkeys mit Nutzerverifikation (WebAuthn, RP-ID = Hostname). Backup-Codes von vor dem 26.12.2026 haben 50 Bit und gelten, bis das Konto neue erzeugt |
| V7 Session Management | umgesetzt | 256-Bit-Token, Hash in DB, Rotation, Timeouts, Widerruf, Re-Auth-Fenster |
| V8 Authorization | umgesetzt | Default deny je Route, Konfiguration nur für Admins lesbar (D12), Rollen nur serverseitig, Aktionen je Instanz freischaltbar mit Mindestrolle (5.2a); Kontenverwaltung und Audit-Log nur für Admins, letzter aktiver Admin geschützt (B4, B5) |
| V9 Self-contained Tokens | nicht anwendbar | keine JWTs |
| V10 OAuth and OIDC | umgesetzt | nur als OAuth-Client: Tailscale mit Client Credentials, Scope `devices:core:read`; Token nur im Speicher der Instanz (`packages/sdk/src/tokens.ts`), nie in DB, Log oder Antwort |
| V11 Cryptography | umgesetzt | AES-256-GCM (`node:crypto`), zufällige IVs, Schlüssel-ID; Rotation mit `rxf rotate-key` |
| V12 Secure Communication | teilweise | TLS endet bei Cloudflare; zu Geräten TLS mit Pinning; kein globales Abschalten der Prüfung. Angenommen: A1 |
| V13 Configuration | umgesetzt | Secrets nie in ENV (Produktion), Header zentral, keine Debug-Endpunkte, Images gehärtet |
| V14 Data Protection | umgesetzt | Secrets verschlüsselt und in Sicherungen ohne Schlüssel nicht lesbar, der übrige Inhalt der Sicherungen (Konfiguration samt Uptime-URLs, Namen, IP-Adressen im Audit-Log) ist es; `no-store` für die API, im Browser liegen nur Sprache, Darstellung und Dichte, nach einem Deploy auch der Name der alten Programmdatei; Aufbewahrung begrenzt: Messwerte je Stufe, Alarmverlauf und Audit-Log 365 Tage; Logs, Client- und Anruflisten gar nicht gespeichert (T15) |
| V15 Secure Coding and Architecture | umgesetzt | Abhängigkeiten nur mit Freigabe, Lieferkette (T12), Plugins nur aus dem Repo mit Review |
| V16 Security Logging and Error Handling | teilweise | persistentes Audit-Log ohne Secrets, 365 Tage, Ansicht und Export nur für Admins (B5); strukturierte Logs mit Redaction, generische 500er. Angenommen: A2 |
| V17 WebRTC | nicht anwendbar | – |

Geprüft ist je Kapitel, nicht jede Einzelanforderung des Standards.

### Angenommene Abweichungen

| # | Abweichung | Einordnung |
|---|---|---|
| A1 (V12) | Zwischen cloudflared (CT 110) und Caddy (CT 101) läuft HTTP ohne TLS, ebenso zum Docker-Socket-Proxy, zur FRITZ!Box im Modus `off`, zu Home Assistant mit `http://`-Adresse (samt Zugriffstoken) und zu Uptime-Zielen mit `http://`. | Wer im LAN zwischen den beiden CTs mitlesen kann, sieht Sitzungs-Cookies und Passwörter. Beide CTs liegen auf demselben Proxmox-Host; der Verkehr verlässt ihn nicht, solange beide an derselben Bridge hängen. Abhilfe: Caddy mit eigenem Zertifikat, dem cloudflared vertraut |
| A2 (V16) | Weist schon die Route einen Zugriff ab (403), steht das als Status im Server-Log, aber nicht mit Konto im Audit-Log (abgelehnte Aktionen und Abfragen stehen dort); Logs bleiben auf CT 101 und gehen nicht an ein zweites System. | Wer CT 101 übernimmt, kann Spuren löschen. Für einen Betreiber mit einem Server vertretbar |

Beide hat der Owner am 26.12.2026 angenommen.

### Von Hand am Server zu prüfen

- **Backup-Codes erneuern (V6):** Jedes Konto, das seine Codes vor dem 26.12.2026 bekam, erzeugt unter „Sicherheit“
  neue. Danach kann die alte Länge aus `BACKUP_CODE_LENGTHS` entfallen.
- **Firewall vor dem Socket-Proxy (T14):** Von einem Gerät, das nicht CT 101 ist, muss
  `curl -m 3 http://<Docker-Host>:2375/_ping` ohne Antwort enden.
- **Port 80 auf CT 101 (T2, V12):** Nur CT 110 braucht ihn. Von jedem anderen Gerät muss
  `curl -m 3 http://<CT 101>/api/healthz` ohne Antwort enden, sonst ist die Anmeldung an Cloudflare vorbei erreichbar
  (Drosselung und zweiter Faktor gelten auch dann).

## Nachweise

[security.test.ts](../apps/server/src/security.test.ts) prüft, dass jede Zeile oben hier vorkommt und jede genannte
Datei und jeder genannte Test existiert. Wer einen Test umbenennt, ändert ihn auch hier.

| # | Nachweis |
|---|---|
| T1 | [auth.test.ts](../apps/server/src/auth/auth.test.ts): `creates the first admin, sets a hardened cookie and closes for good`, `rejects a wrong or expired code and a weak password`, `throttles code guessing per IP`, `throttles code guessing from many addresses together`, `replaces the code on every issue while setup is open` |
| T2 | [passwords.test.ts](../apps/server/src/auth/passwords.test.ts): `uses Argon2id with the OWASP minimum parameters`, `ships the SecLists list`; [throttle.test.ts](../apps/server/src/auth/throttle.test.ts): `locks an account after five failures, doubling up to 15 minutes, never for good`; [auth.test.ts](../apps/server/src/auth/auth.test.ts): `limits failures per client IP`, `counts wrong codes apart from the password, so signing in again does not start them over`, `lets a backup code through while wrong codes are locked`, `locks a re-authentication after five failures, whichever part was wrong`, `keeps a password-only session away from everything but enrolment`; [accounts.test.ts](../apps/server/src/auth/accounts.test.ts): `counts failures of logins that were sent in parallel` |
| T3 | [auth.test.ts](../apps/server/src/auth/auth.test.ts): `never stores raw tokens`, `rotates the session: the browser loses its previous session at sign-in`, `ends idle sessions after 12 hours and every session after 7 days`, `lists sessions, revokes one and signs out elsewhere`; [stream.test.ts](../apps/server/src/stream/stream.test.ts): `ends the stream within one heartbeat after logout`; [App.test.tsx](../apps/web/src/App.test.tsx): `goes to the sign-in when the session ended meanwhile, and keeps nothing for the next person`, `loads the page again when another account appears in an open tab: nothing of the first may stay` |
| T4 | [auth.test.ts](../apps/server/src/auth/auth.test.ts): `requires the CSRF token on state-changing requests`; [route-auth.test.ts](../apps/server/src/http/route-auth.test.ts): `blocks state-changing requests from %s` |
| T5 | [security-headers.test.ts](../apps/web/src/security-headers.test.ts): `Caddy sends exactly the headers e2e runs under`, `keeps scripts and styles to our own origin (ADR 0008)`; [support.ts](../e2e/tests/support.ts) bricht jeden e2e-Test bei einem CSP- oder Trusted-Types-Verstoß ab; manuell 26.12.2026: `biome lint` lehnt `dangerouslySetInnerHTML` ab (`noDangerouslySetInnerHtml`) |
| T6 | [route-auth.test.ts](../apps/server/src/http/route-auth.test.ts): `refuses to register a route without an auth declaration`, `answers 401 on every non-public route until sessions exist`; [auth.test.ts](../apps/server/src/auth/auth.test.ts): `checks the role on the server`; [actions.test.ts](../apps/server/src/actions/actions.test.ts): `enabling needs an admin with a fresh re-authentication and is audited`; [queries.test.ts](../apps/server/src/plugins/queries.test.ts): `refuses viewers, a role below the one of the query, and requests without the CSRF token` |
| T7 | [auth.test.ts](../apps/server/src/auth/auth.test.ts): `requires a recent re-authentication on elevated routes`, `renews backup codes only after re-authentication`, `needs a fresh re-authentication to replace an enrolled factor`; [accounts.test.ts](../apps/server/src/auth/accounts.test.ts): `is for admins only, and every change needs a fresh re-authentication`, `lets everyone change their own password after a re-authentication`; [plugins.test.ts](../apps/server/src/plugins/plugins.test.ts): `asks for re-authentication only when targets or secrets change; an empty secret keeps the old one`, `deletes with re-authentication and takes the secrets along`; [actions.test.ts](../apps/server/src/actions/actions.test.ts): `high risk needs an admin, a fresh re-authentication and the typed target name`; [recording-routes.test.ts](../apps/server/src/plugins/recording-routes.test.ts): `needs an admin with a fresh re-authentication` |
| T8 | [guard.test.ts](../packages/sdk/src/guard.test.ts): `blocks %s`, `refuses a name when only one of its addresses is blocked`; [http.test.ts](../packages/sdk/src/http.test.ts): `refuses origins outside the targets before connecting`, `blocks loopback by default, as a literal and via DNS (rebinding)`, `does not follow redirects`; [net.test.ts](../packages/sdk/src/net.test.ts): `refuses blocked and unknown targets`; [stream.test.ts](../packages/sdk/src/stream.test.ts): `checks the resolved address of a host name`, `does not follow redirects` |
| T9 | [http.test.ts](../packages/sdk/src/http.test.ts): `refuses requests outside the rules`, `tells the actions of a SOAP service apart`; [actions.test.ts](../apps/server/src/actions/actions.test.ts): `checks the target and parameters and gives the action only its own requests`; [queries.test.ts](../apps/server/src/plugins/queries.test.ts): `limits a query to its own requests`; [stream.test.ts](../packages/sdk/src/stream.test.ts): `sends only messages whose type is allowed, whatever the object pretends to be` |
| T10 | [http.test.ts](../packages/sdk/src/http.test.ts): `refuses a self-signed certificate under the system trust store`, `checks the pin on every new connection, not only on the first one`, `refuses a certificate that does not match the pin`; [stream.test.ts](../packages/sdk/src/stream.test.ts): `accepts a pinned certificate and tells a changed one from an outage`; [pins.test.ts](../apps/server/src/plugins/pins.test.ts): `shows the certificate of a tofu target as pinnable, then trusts it after a fresh look`, `fails closed when the device presents another certificate after the pin`; [scheduler.test.ts](../apps/server/src/collect/scheduler.test.ts): `stops all collectors of the instance when a pinned certificate changed, until a restart`; [alerts.test.ts](../apps/server/src/alerts/alerts.test.ts): `reports at once what only an admin can solve, until the integration is paused` |
| T11 | [secret-box.test.ts](../apps/server/src/crypto/secret-box.test.ts): `detects a modified ciphertext or tag`, `keeps the plaintext out of the error message`; [plugins.test.ts](../apps/server/src/plugins/plugins.test.ts): `creates a draft with the secret sealed and never returned`, `audits every change without secret values`; [logger.test.ts](../apps/server/src/log/logger.test.ts): `keeps known secrets out of every log path`; [redact.test.ts](../apps/server/src/log/redact.test.ts): `redacts secret keys at any depth, in arrays too`; [rotate-key.test.ts](../apps/server/src/crypto/rotate-key.test.ts): `moves every secret to the new key; the old key opens nothing afterwards`, `covers every table that stores a key id` |
| T12 | [security.test.ts](../apps/server/src/security.test.ts): `%s: actions are pinned to a commit`, `%s: pinned bases, frozen lockfile, no root`, `publishes from main only, after every gate, and deploys only what that workflow signed`; [ci-v2.yml](../.github/workflows/ci-v2.yml) (Jobs `osv`, `image` mit Trivy, `publish` mit cosign); Install-Skripte: `allowBuilds` in [pnpm-workspace.yaml](../pnpm-workspace.yaml) |
| T13 | [security.test.ts](../apps/server/src/security.test.ts): `hardens every service`, `mounts no Docker socket and publishes only the web port`, `%s: pinned bases, frozen lockfile, no root` |
| T14 | [docker/index](../packages/plugins/docker/server/index.test.ts): `fails for a raw socket or POST=1`, `stops using an endpoint that serves images`, `keeps protected containers behind the admin action, by name or compose service, from the config`, `declares the protected restart as high risk, admin only and cutting access`; [docker/details](../packages/plugins/docker/server/details.test.ts): `gives the checks, newest first, and nothing else of the container`; Firewall-Regel für Port 2375: von Hand am Server (oben) |
| T15 | [plugins.test.ts](../apps/server/src/plugins/plugins.test.ts): `shows the config to admins only, in the list and for one instance`; [uptime/index](../packages/plugins/uptime/server/index.test.ts): `turns every check into a Service entity with status and response-time series`; [queries.test.ts](../apps/server/src/plugins/queries.test.ts): `answers an operator with the fields of the schema and audits it without the content`; [tailscale/index](../packages/plugins/tailscale/server/index.test.ts): `stores what the widget needs, and neither owner nor addresses`; [audit-routes.test.ts](../apps/server/src/audit-routes.test.ts): `forgets rows after 365 days, also when the metric job fails`; keine Telemetrie: `connect-src 'self'` (T5); manuell 26.12.2026: feste fremde Adressen im Code sind nur `api.cloudflare.com` und `api.tailscale.com`, beide erst nach dem Einrichten des Plugins |
| T16 | [App.test.tsx](../apps/web/src/App.test.tsx): `warns, wants the name typed, re-authenticates and shows the outcome`; [docker/index](../packages/plugins/docker/server/index.test.ts): `declares the protected restart as high risk, admin only and cutting access` |
| V1 | [audit-routes.test.ts](../apps/server/src/audit-routes.test.ts): `exports the filtered log as CSV that a spreadsheet does not execute, and records the export`; [dispatcher.test.ts](../apps/server/src/alerts/dispatcher.test.ts): `keeps device names on one line and out of the way`, `defuses links and limits the length of names`; [net.test.ts](../packages/sdk/src/net.test.ts): `pings the resolved address without letting it pass as an option`; manuell 26.12.2026: SQL mit Vorlagen nur in `data/metrics.ts` und `data/legacy-import.ts`, eingesetzt werden feste Tabellen- und Spaltennamen, Werte sind gebunden |
| V2 | [errors.test.ts](../apps/server/src/http/errors.test.ts): `reports schema violations without echoing the submitted value`; [plugins.test.ts](../apps/server/src/plugins/plugins.test.ts): `refuses fields the plugin does not know and targets that are not a valid address`; [scheduler.test.ts](../apps/server/src/collect/scheduler.test.ts): `counts an invalid snapshot as a failure and writes nothing` |
| V3 | [security-headers.test.ts](../apps/web/src/security-headers.test.ts): `Caddy sends exactly the headers e2e runs under`; [auth.test.ts](../apps/server/src/auth/auth.test.ts): `creates the first admin, sets a hardened cookie and closes for good`; CSRF und CSP: T4, T5 |
| V4 | [errors.test.ts](../apps/server/src/http/errors.test.ts): `passes AppError code, message and details through`, `keeps Fastify client errors as 4xx with their code`; [app.test.ts](../apps/server/src/app.test.ts): `answers unknown routes with the error envelope`; [api.test.ts](../apps/web/src/api.test.ts): `throws ApiError when the body breaks the contract` |
| V5 | manuell 26.12.2026: keine Route nimmt Dateien an, `@fastify/multipart` ist nicht installiert |
| V6 | [passwords.test.ts](../apps/server/src/auth/passwords.test.ts): `counts code points after NFKC, not UTF-16 units`; [auth.test.ts](../apps/server/src/auth/auth.test.ts): `signs in with password plus TOTP and refuses a replayed code`, `enrols TOTP, hands out ten backup codes once and rotates the session`, `accepts each backup code exactly once`, `still accepts the shorter backup codes issued before, until they are renewed`, `answers unknown, disabled and wrong accounts the same way`; [passkeys.test.ts](../apps/server/src/auth/passkeys.test.ts): `signs in without a password, counts as MFA, and refuses tampered, replayed or unknown assertions` |
| V7 | [tokens.test.ts](../apps/server/src/auth/tokens.test.ts): `makes 256-bit url-safe tokens`; [accounts.test.ts](../apps/server/src/auth/accounts.test.ts): `ends the sessions of an account whose role changes, and leaves them alone when nothing changes`, `checks the session again when the body arrives, so a held-back request does not outlive a revocation`; [auth.test.ts](../apps/server/src/auth/auth.test.ts): `drops sessions of disabled accounts`; sonst T3 |
| V8 | [accounts.test.ts](../apps/server/src/auth/accounts.test.ts): `never touches the own account, and always keeps one active admin`; [audit-routes.test.ts](../apps/server/src/audit-routes.test.ts): `is for admins only, and other sites cannot trigger the export`; [boards.test.ts](../apps/server/src/boards.test.ts): `keeps one board per account, for viewers too, and resets only the own one`; sonst T6 |
| V9 | manuell 26.12.2026: Sitzungen sind zufällige Token mit Eintrag in der Datenbank, keine Bibliothek für JWT ist installiert |
| V10 | [tailscale/index](../packages/plugins/tailscale/server/index.test.ts): `asks for the reading scope only and sends the secret in the body`, `replaces a revoked token once, then gives up`; [tokens.test.ts](../packages/sdk/src/tokens.test.ts): `reuses a token and renews it five minutes before it expires` |
| V11 | [secret-box.test.ts](../apps/server/src/crypto/secret-box.test.ts): `uses a fresh IV every time`, `finds the sealing key among several (rotation)`; [master-key.test.ts](../apps/server/src/crypto/master-key.test.ts): `generates 32 random bytes as base64`; [tokens.test.ts](../apps/server/src/auth/tokens.test.ts): `compares in constant time and handles different lengths`; sonst T11 |
| V12 | [config.test.ts](../apps/server/src/config.test.ts): `requires an https public origin in production and accepts http only for localhost`; manuell 26.12.2026: `rejectUnauthorized: false` steht nur dort, wo ein Zertifikat angezeigt oder gegen einen Pin geprüft wird (`sdk/src/http.ts`, `sdk/src/net.ts`), `NODE_TLS_REJECT_UNAUTHORIZED` nirgends; sonst T10 |
| V13 | [config.test.ts](../apps/server/src/config.test.ts): `refuses an inline master key in production`, `uses safe defaults`; [security.test.ts](../apps/server/src/security.test.ts): `hands the master key over as a file, not as a variable`, `hardens every service`; [app.test.ts](../apps/server/src/app.test.ts): `believes X-Forwarded-For only from a trusted proxy` |
| V14 | [data.test.ts](../apps/server/src/data/data.test.ts): `prunes each tier after its retention`; [alerts.test.ts](../apps/server/src/alerts/alerts.test.ts): `forgets state with its instance, keeps the history, and prunes that after a year`; [backup.test.ts](../apps/server/src/db/backup.test.ts): `writes one consistent copy per day and keeps 14 days`; manuell 31.12.2026: im Browser liegen nur Sprache, Darstellung und Dichte (`apps/web/src/browser-storage.ts`) und nach einem Deploy der Name der alten Programmdatei (`apps/web/src/new-version.ts`); sonst T11, T15 |
| V15 | [dependencies.md](../docs/architecture/dependencies.md) (Freigaben); [scheduler.test.ts](../apps/server/src/collect/scheduler.test.ts): `ends a collector that ignores its signal after timeoutMs`, `limits concurrent runs per instance`; [stream.test.ts](../apps/server/src/stream/stream.test.ts): `drops a client that does not even take the end of its stream, and survives it`; Security-Review als Kommentar in jedem PR, der Auth, Secrets oder Aktionen berührt; sonst T12 |
| V16 | [audit.test.ts](../apps/server/src/audit.test.ts): `stores the event with redacted details`; [auth.test.ts](../apps/server/src/auth/auth.test.ts): `records the attempt in the audit log without the password`; [errors.test.ts](../apps/server/src/http/errors.test.ts): `hides internal errors behind a generic 500`; [audit-routes.test.ts](../apps/server/src/audit-routes.test.ts): `names actor, account and instance, newest first` |
| V17 | manuell 26.12.2026: kein `RTCPeerConnection` im Code |
