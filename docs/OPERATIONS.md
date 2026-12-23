# Betrieb v2 (Staging und später Produktion)

v2 ersetzt v1 auf demselben LXC, CT 101 (Owner-Entscheidung 23.12.2026, ADR 0009).

| Rolle | CT | IP | Port |
|---|---|---|---|
| v1 (Altcode, `infrastructure/`) | 101 | 192.168.2.202 | 80, bis zum Tausch |
| v2 (dieser Stack) | 101 | 192.168.2.202 | 127.0.0.1:8081, nach dem Tausch 80 |
| cloudflared | 110 | 192.168.2.213 | – |

Der Weg dorthin hat zwei Abschnitte:

1. **Parallelbetrieb:** `admin.rxf-sys.de` zeigt weiter auf v1. v2 läuft daneben und ist nur per SSH-Tunnel
   erreichbar.
2. **Tausch (Schritt 6):** v1 wird gestoppt, v2 übernimmt Port 80. Am Cloudflare-Tunnel ändert sich nichts,
   weil IP und Port gleich bleiben.

## Überblick

```text
Browser ─▶ Cloudflare ─▶ cloudflared (CT 110) ─▶ CT 101 :80 (nach dem Tausch) ─▶ web (Caddy, :8080) ─▶ server (Node, :3000)
                                                                     │                        │
                                                        Frontend, Header, /api              /data (Volume)
```

- **Images:** `ghcr.io/rxf-sys/admin-v2-server` und `ghcr.io/rxf-sys/admin-v2-web`.
  - Gebaut werden sie von `ci-v2.yml` bei jedem Push auf `v2`, getaggt als `staging` und `sha-<commit>`.
  - Montags gegen 02:23 UTC baut `rebuild-v2.yml` sie neu, damit Sicherheitsupdates der Basis-Images auch ohne Push
    ankommen. Der Server startet dann beim nächsten Deploy einmal neu. Schlägt der Lauf fehl, meldet GitHub das per
    Mail.
  - cosign signiert sie ohne Schlüssel, gebunden an diesen Workflow.
- **Pull-Deploy (ADR 0009, Option B):** Ein systemd-Timer im LXC ruft alle 2 min
  `infrastructure-v2/deploy.sh` auf. Das Skript arbeitet diese Schritte ab:
  1. prüft die Signatur des Tags `staging`
  2. zieht die Images per Digest
  3. sichert die Datenbank
  4. startet die Dienste neu
  5. wartet auf die Healthchecks
  6. rollt bei einem Fehler auf die vorherigen Digests zurück

  Einen eingehenden Zugriff, einen Runner im LAN und Deploy-Secrets in GitHub gibt es dabei nicht.
- **Container:**
  - laufen als UID 10001
  - read-only, `cap_drop: ALL`, `no-new-privileges`, `tmpfs` für `/tmp`
  - Speicherlimit: `server` 384 MB, `web` 64 MB
  - Nur das Volume `rxf-admin-v2-data` (`/data`) ist beschreibbar.

## Einmalige Einrichtung

### 1. LXC und Werkzeuge

CT 101 gibt es schon, Docker läuft dort für v1. Vorher auf dem Proxmox-Host einen Snapshot oder ein Backup
anlegen und im LXC den Platz prüfen:

```bash
free -m && df -h / && docker version --format '{{.Server.Version}}' && docker compose version
```

v2 braucht neben v1 bis zu 448 MB RAM (Limits in `compose.yaml`) und Platz für Images, Datenbank und
Sicherungen. `setup-lxc.sh` hat den LXC mit 1 GB RAM und 8 GB Disk angelegt. Für den Parallelbetrieb sind 2 GB
RAM und 16 GB Disk eine sichere Wahl. Gemessen (ADR 0009, D11): Der Server braucht auch mit 500 Gästen unter
200 MB RAM. Die Datenbank wächst binnen eines Jahres auf rund 1 MB je Messreihe, ein Gast hat 2 bis 3 davon. Dazu
kommen bis zu 25 Sicherungen in fast gleicher Größe: 30 Gäste brauchen so rund 2,5 GB, 100 Gäste rund 8 GB.

Zusätzlich installieren:

- **cosign:** das Binary aus den Releases von <https://github.com/sigstore/cosign/releases> (z. B.
  `cosign-linux-amd64`), geprüft gegen die `cosign_checksums.txt` desselben Releases:

  ```bash
  V=v3.1.4
  curl -fsSLO "https://github.com/sigstore/cosign/releases/download/$V/cosign-linux-amd64"
  curl -fsSLO "https://github.com/sigstore/cosign/releases/download/$V/cosign_checksums.txt"
  grep ' cosign-linux-amd64$' cosign_checksums.txt | sha256sum -c -
  install -m 0755 cosign-linux-amd64 /usr/local/bin/cosign
  ```
- **jq, git:** `apt-get install -y jq git`

### 2. Repository und Konfiguration

```bash
git clone --branch v2 https://github.com/rxf-sys/admin.rxf-sys.de.git /opt/rxf-admin-v2
cd /opt/rxf-admin-v2/infrastructure-v2
./install.sh               # legt .env an, installiert und startet den Timer
nano .env                  # prüfen: RXF_CLOUDFLARED_IP=192.168.2.213 (CT 110), RXF_WEB_LISTEN=127.0.0.1:8081
```

`RXF_CLOUDFLARED_IP` ist wichtig: Nur von dieser Adresse glaubt Caddy den Header `CF-Connecting-IP`
(Client-IP für Drossel und Audit, ADR 0005). Anfragen anderer Hosts zählen mit ihrer Socket-Adresse.

`RXF_WEB_LISTEN` hält v2 von Port 80 fern, solange v1 ihn belegt. Beide Stacks sind sonst getrennt: eigene
Container, Netze, Volumes (`rxf-admin-data` und `rxf-admin-v2-data`) und Verzeichnisse (`/opt/rxf-admin` und
`/opt/rxf-admin-v2`).

### 3. Zugriff auf GHCR

Die Images sind Pakete des öffentlichen Repos. Sind sie in GitHub als **öffentlich** markiert
(Paket → Package settings → Change visibility), braucht der LXC keinen Zugang. Sonst einmalig mit einem
Token anmelden, das nur `read:packages` erlaubt:

```bash
docker login ghcr.io -u <github-user>   # Token als Passwort
```

### 4. Erster Deploy und Setup

```bash
systemctl start rxf-admin-v2-deploy     # oder 2 min auf den Timer warten
journalctl -u rxf-admin-v2-deploy -n 50
```

Beim ersten Lauf erzeugt `deploy.sh` den Master-Schlüssel unter `infrastructure-v2/secrets/rxf_master_key`
(UID 10001, Modus 0400). **Diesen Schlüssel sofort getrennt sichern**, etwa im Passwortmanager. Ohne
ihn sind alle Plugin-Secrets und TOTP-Secrets eines Backups wertlos (ADR 0006).

Danach steht der Setup-Code im Log des Servers:

```bash
docker compose logs server | grep "Setup code"
```

Per SSH-Tunnel (Schritt 5) unter `http://localhost:8080` den Code eingeben, das Admin-Konto anlegen und den zweiten Faktor
einrichten. Jeder Neustart ohne Admin erzeugt einen neuen Code.

### 5. Zugriff im Parallelbetrieb

Auf dem eigenen Rechner einen SSH-Tunnel öffnen und offen lassen, dann `http://localhost:8080` aufrufen:

```bash
ssh -L 8080:127.0.0.1:8081 root@192.168.2.202
```

- Direkt über die LAN-Adresse geht es nicht: v2 lauscht nur auf Loopback, und ohne HTTPS würde der Browser das
  Sitzungs-Cookie (`__Host-`, `Secure`) ablehnen.
- Passkeys gehen erst nach dem Tausch, weil sie an `admin.rxf-sys.de` gebunden sind (`RXF_PUBLIC_ORIGIN`). Bis
  dahin den zweiten Faktor mit TOTP einrichten.

### 6. Tausch: v2 ersetzt v1

Erst wenn Block B im Übergabeplan fertig ist, v2 an den echten Geräten geprüft und die Probe-Historie übernommen
ist (Abschnitt unten).

1. Auf GitHub unter Actions den Workflow **CD** deaktivieren. Sonst startet der nächste grüne CI-Lauf auf
   `main` v1 wieder.
2. Auf dem Proxmox-Host CT 101 sichern (vzdump).
3. v1 stoppen. Volume und Images bleiben für den Rückweg erhalten:
   ```bash
   cd /opt/rxf-admin/infrastructure && docker compose stop
   ```
4. In `/opt/rxf-admin-v2/infrastructure-v2/.env` `RXF_WEB_LISTEN=80` setzen und v2 neu starten:
   ```bash
   cd /opt/rxf-admin-v2/infrastructure-v2 && docker compose up -d --wait
   ```
5. `curl -s http://192.168.2.202/api/healthz` prüfen, dann `https://admin.rxf-sys.de` öffnen und anmelden. Der
   Public Hostname im Tunnel zeigt schon auf `http://192.168.2.202:80`. Jetzt lassen sich Passkeys einrichten.

**Zurück zu v1:** `RXF_WEB_LISTEN=127.0.0.1:8081` setzen, v2 mit `docker compose up -d --wait` neu starten, dann
in `/opt/rxf-admin/infrastructure` `docker compose start`.

## Laufender Betrieb

| Aufgabe | Befehl (in `/opt/rxf-admin-v2/infrastructure-v2`) |
|---|---|
| Status | `docker compose ps` |
| Logs | `docker compose logs -f server` / `journalctl -fu rxf-admin-v2-deploy` |
| Deploy sofort | `systemctl start rxf-admin-v2-deploy` |
| Deploys anhalten | `systemctl stop rxf-admin-v2-deploy.timer` |
| 2FA eines Kontos zurücksetzen | `docker compose exec server node dist/cli.js admin reset-2fa <user>` |
| Master-Schlüssel tauschen | `./rotate-key.sh` (Abschnitt „Master-Schlüssel tauschen“) |
| Konfiguration aus dem Repo aktualisieren | `git -C /opt/rxf-admin-v2 pull` (Compose, Caddy, Deploy-Skript kommen aus dem Checkout) |

Ein Image, dessen Healthchecks fehlschlagen, merkt sich `deploy.sh` in `.deploy-failed` und versucht es
nicht erneut. Erst ein neuer Stand auf `staging` wird wieder ausgerollt.

**Ping-Checks (Uptime):** Der Server pingt ohne Root-Rechte. Das erlaubt `net.ipv4.ping_group_range` in
`compose.yaml`. Startet der Container im unprivilegierten LXC mit „invalid argument“ zu diesem Sysctl nicht,
den Wert auf die GID des Servers eingrenzen: `"10001 10001"`. Ob Ping im Container funktioniert, zeigt der
Verbindungstest im Onboarding: ICMP-Checks melden sonst `ICMP_UNAVAILABLE`.

## v1-Probe-Historie übernehmen

Einmalig nach dem Einrichten der Uptime-Checks in v2 (ADR 0001 §6). Die Historie landet beim v2-HTTP-Check,
dessen URL der internen URL des v1-Dienstes entspricht (Owner-Entscheidung 19.11.2026). Dienste, die v1
nicht mehr kennt, und die v1-Störungen werden verworfen.

1. In v2 die Uptime-Instanz mit den HTTP-Checks anlegen, aktivieren und den ersten Lauf abwarten.
2. Eine konsistente Kopie der v1-Datenbank ziehen und aus dem Container holen (alles auf CT 101):
   ```bash
   docker exec rxf-admin-backend python -c "import sqlite3; sqlite3.connect('/data/rxf-admin.db').backup(sqlite3.connect('/data/v1-export.db'))"
   cd /opt/rxf-admin-v2/infrastructure-v2
   docker cp rxf-admin-backend:/data/v1-export.db ./v1-export.db
   ```
3. Die Kopie in den v2-Container legen:
   `docker compose cp v1-export.db server:/data/v1-export.db`
4. Probelauf, dann Import (in `/opt/rxf-admin-v2/infrastructure-v2`):
   ```bash
   docker compose exec server node dist/cli.js import v1-uptime /data/v1-export.db --dry-run
   docker compose exec server node dist/cli.js import v1-uptime /data/v1-export.db
   ```
   Bei mehreren Uptime-Instanzen `--instance <id>` angeben. Übernommen werden nur Werte vor dem ersten
   v2-Wert eines Checks; ein zweiter Lauf ändert nichts.
5. Alle drei Kopien löschen (v1-Container, `infrastructure-v2/`, v2-Container): Sie enthält auch v1-Konten und deren TOTP-Secrets. Der Import liest
   davon nichts, er öffnet die Datei nur lesend und liest nur `custom_services` und `probe_history`.

v1 hebt die Historie standardmäßig nur 7 Tage auf. Wer mehr übernehmen will, setzt in v1 vorher
`HISTORY_RETENTION_DAYS` hoch (siehe `docs/integrations/README.md`).

## Sicherungen

| Was | Wo | Aufbewahrung |
|---|---|---|
| tägliche Kopie (`VACUUM INTO`) | `/data/backups/daily-JJJJ-MM-TT.db` | 14 Tage |
| vor jedem Deploy | `/data/backups/pre-deploy-<ms>.db` | die letzten 10 |
| vor jeder Migration | `/data/backups/pre-migration-<tag>-<ms>.db` | unbegrenzt |
| vor jedem Schlüsseltausch | `/data/backups/pre-rotation-<ms>.db` | unbegrenzt, von Hand löschen |
| ganzer LXC | vzdump auf PBS | laut PBS-Plan |
| Master-Schlüssel | getrennt, z. B. Passwortmanager | dauerhaft |

### Wiederherstellen

```bash
cd /opt/rxf-admin-v2/infrastructure-v2
systemctl stop rxf-admin-v2-deploy.timer
docker compose stop server
docker run --rm -v rxf-admin-v2-data:/data --user 10001:10001 --entrypoint sh "$(sed -n 's/^RXF_SERVER_IMAGE=//p' .env)" -c \
  'rm -f /data/rxf-admin-v2.db-wal /data/rxf-admin-v2.db-shm /data/rxf-admin-v2.db-journal && cp /data/backups/<datei>.db /data/rxf-admin-v2.db'
docker compose start server
systemctl start rxf-admin-v2-deploy.timer
```

Nach einem Rollback auf eine ältere Version gilt: Hat die neuere Version die Datenbank migriert, gehört
die passende `pre-migration-…`-Sicherung zurück. Ältere Versionen kennen das neue Schema nicht.

### Master-Schlüssel tauschen

Nötig, wenn jemand den Schlüssel gesehen haben könnte. Sonst freiwillig.

```bash
cd /opt/rxf-admin-v2/infrastructure-v2 && ./rotate-key.sh
```

Das Skript stoppt den Server kurz, verschlüsselt alle Plugin- und TOTP-Secrets mit einem neuen Schlüssel, tauscht
die Schlüsseldatei und startet den Server wieder. Entweder wechseln alle Werte oder keiner. Meldet es „not
finished“, die Ursache beheben und es noch einmal aufrufen: Es verwendet den schon erzeugten neuen Schlüssel
(`secrets/rxf_master_key.new`) weiter. **Diese Datei nicht löschen:** Sie kann der einzige Schlüssel zur Datenbank
sein. Solange sie existiert, ruht der Deploy.

Startet der LXC mitten im Tausch neu, bleibt der Server aus, bis `./rotate-key.sh` durchgelaufen ist. Nur wenn das
Skript `rxf_master_key.new` als ungültig ablehnt **und** der Server keine fremden Secrets meldet, darf sie weg.

Danach:

1. Den neuen Schlüssel `secrets/rxf_master_key` getrennt sichern. Den alten im Passwortmanager nicht
   überschreiben, sondern daneben behalten: **Ältere Sicherungen lassen sich nur mit ihm lesen.** Auf dem LXC
   liegt er als `secrets/rxf_master_key.retired-<Datum>`.
2. Sind die älteren Sicherungen abgelaufen (täglich nach 14 Tagen, vzdump laut PBS-Plan) und die Dateien
   `pre-rotation-…`, `pre-migration-…` und `pre-deploy-…` von davor gelöscht, den alten Schlüssel ebenfalls löschen.
   vzdump sichert den ganzen LXC und damit auch `secrets/`: Diese Sicherungen enthalten Datenbank **und** Schlüssel
   und gehören auf einen verschlüsselten oder gut geschützten Speicher.
3. **War der alte Schlüssel bekannt geworden**, reicht der Tausch nicht: Mit ihm und einer alten Sicherung lassen
   sich die Secrets weiter lesen. Dann zusätzlich die Tokens an den Geräten und Diensten neu ausstellen, den
   zweiten Faktor aller Konten neu einrichten und die alten Sicherungen löschen.

Meldet der Server beim Start „stored secrets were sealed with another master key“, passt die Schlüsseldatei nicht
zur Datenbank, etwa nach einem abgebrochenen Tausch. Liegt `secrets/rxf_master_key.new` noch da, `./rotate-key.sh`
erneut aufrufen. Nach dem Einspielen einer alten Sicherung gehört der Schlüssel von damals dazu.

Ist ein Schlüssel endgültig verloren, bleiben Konten und Daten erhalten. Anmelden geht dann mit einem Backup-Code,
einem Passkey oder nach `admin reset-2fa`; die Secrets jeder Integration sind neu einzutragen.

### Restore-Test

Einmal je Quartal eine `daily-…`-Sicherung in einen Test-Stack laden, zum Beispiel lokal nach dem
Abschnitt unten. Dann anmelden und prüfen, ob die Instanzen ihre Secrets lesen können. Das geht nur mit
dem gesicherten Master-Schlüssel.

## Lokal testen

Der Stack lässt sich mit lokal gebauten Images starten (Docker mit BuildKit):

```bash
docker build -f apps/server/Dockerfile -t rxf-server:local .
docker build -f apps/web/Dockerfile -t rxf-web:local .
mkdir -p /tmp/rxf-stack/secrets && cp infrastructure-v2/compose.yaml /tmp/rxf-stack/
docker run --rm --entrypoint node rxf-server:local dist/cli.js keygen > /tmp/rxf-stack/secrets/rxf_master_key
sudo chown 10001:10001 /tmp/rxf-stack/secrets/rxf_master_key && sudo chmod 0400 /tmp/rxf-stack/secrets/rxf_master_key
printf 'RXF_SERVER_IMAGE=rxf-server:local\nRXF_WEB_IMAGE=rxf-web:local\nRXF_CLOUDFLARED_IP=172.30.10.99\nRXF_PUBLIC_ORIGIN=http://localhost\n' > /tmp/rxf-stack/.env
cd /tmp/rxf-stack && docker compose up -d --wait
```

Hinter einem Proxy ohne Zugriff auf die Debian-Mirrors baut der Server mit `--build-arg OS_UPGRADE=0`. Dem Image fehlt dann `ping`; Ping-Checks melden `ICMP_UNAVAILABLE` (Status „unbekannt“).
Mit `--build-arg BUILD_IMAGE=<lokales Node-Image>` lässt sich außerdem ein Build-Image mit eigener
CA einsetzen. Die CI baut immer mit Updates und scannt mit Trivy.
