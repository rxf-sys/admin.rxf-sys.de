# E-Mail (`email`)

> Stand: 23.12.2026 · Nur gegen einen SMTP-Testserver geprüft, noch gegen keinen echten Anbieter.

## Überblick

- Kategorie: **Kanal**. Schickt ausgelöste und behobene Alarme als reinen Text an bis zu 10 Empfänger.
- Bibliothek: `nodemailer` 10.6.5 (`docs/architecture/dependencies.md`).
- Ablauf, Wiederholung und Inhalt regelt der Kern (ADR 0004, Nachtrag B8).

## Konfiguration

| Feld | Pflicht | Secret | Hinweis |
|---|---|---|---|
| `host`, `port` | ja | nein | Name oder IPv4-Adresse des SMTP-Servers |
| `security` | ja | nein | `starttls` (meist 587) oder `tls` (meist 465) |
| `username` | nein | nein | leer, wenn der Server keine Anmeldung verlangt |
| `password` | mit `username` | ja | bei manchen Anbietern ein eigenes App-Passwort |
| `from`, `to` | ja | nein | Absender und Empfänger |

Alle Felder ändert nur ein Admin mit Re-Auth. Andere Rollen sehen Kanäle nicht.

## Sicherheit

- **Nie unverschlüsselt:** Ohne STARTTLS oder TLS bricht der Versand vor Anmeldung und Inhalt ab. Eine Option für
  Klartext gibt es nicht.
- **Zertifikat:** muss zur System-CA und zum Hostnamen passen. Eigene CAs und Pins gehen noch nicht.
- **SSRF:** Den Socket öffnet `ctx.net.connect`, nur zum eingestellten Server und durch den Adress-Guard.
  `nodemailer` löst keine Namen auf und verbindet nicht selbst; Datei- und URL-Zugriff sind abgeschaltet.
- **Fehler** erscheinen nur als Code. Antworten des Servers können Adressen enthalten und werden verworfen.

## Fehlercodes

| Code | Bedeutung |
|---|---|
| `SMTP_AUTH_FAILED` | Benutzername oder Passwort abgelehnt, oder der Server bietet keine Anmeldung an |
| `SMTP_ADDRESS_REJECTED` | Absender oder alle Empfänger abgelehnt |
| `SMTP_MESSAGE_REJECTED` | Inhalt abgelehnt, zum Beispiel vom Spamfilter |
| `SMTP_TIMEOUT` | keine Antwort in 10 Sekunden |
| `TLS_*` | Zertifikat selbstsigniert, abgelaufen oder für einen anderen Namen |
| `CONNECTION_REFUSED`, `DNS_NOT_FOUND`, `TARGET_BLOCKED` … | wie bei allen Plugins (`docs/PLUGINS.md`) |

Lehnt der Server nur einzelne Empfänger ab, gilt ein Alarm als zugestellt, und die Anzahl steht im Log. Die
Prüfung meldet in dem Fall `RECIPIENT_REFUSED`. Zwischen zwei Prüfungen liegen mindestens 10 Sekunden.
