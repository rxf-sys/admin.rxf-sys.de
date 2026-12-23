import { createTranslator, type Translation } from '@rxf/i18n';
import type { Locale } from '@rxf/web-sdk';

/** Catalog of the email web part, German first like the core (packages/i18n). */
const de = {
  'form.host': 'SMTP-Server',
  'form.security': 'Verschlüsselung',
  'form.security.starttls': 'STARTTLS (meist Port 587)',
  'form.security.tls': 'TLS (meist Port 465)',
  'form.port': 'Port',
  'form.username': 'Benutzername (optional)',
  'form.usernameHelp': 'Oft die ganze E-Mail-Adresse. Leer lassen, wenn der Server keine Anmeldung verlangt.',
  'form.password': 'Passwort',
  'form.passwordHelp': 'Manche Anbieter verlangen ein eigenes App-Passwort.',
  'form.keep': 'Leer lassen, um das gespeicherte Passwort zu behalten.',
  'form.from': 'Absender',
  'form.to': 'Empfänger',
  'form.toHelp': 'Mehrere Adressen mit Komma trennen, höchstens 10.',
  'form.test': 'Beim Prüfen geht eine Testnachricht an alle Empfänger.',
  'form.errorHost': 'Name oder IPv4-Adresse ohne https:// und ohne Port.',
  'form.errorPort': 'Zwischen 1 und 65535.',
  'form.errorPassword': 'Zum Benutzernamen gehört ein Passwort.',
  'form.errorFrom': 'Das ist keine E-Mail-Adresse.',
  'form.errorTo': '1 bis 10 gültige E-Mail-Adressen, mit Komma getrennt.',
} as const;

const en: Translation<typeof de> = {
  'form.host': 'SMTP server',
  'form.security': 'Encryption',
  'form.security.starttls': 'STARTTLS (usually port 587)',
  'form.security.tls': 'TLS (usually port 465)',
  'form.port': 'Port',
  'form.username': 'User name (optional)',
  'form.usernameHelp': 'Often the full email address. Leave empty if the server needs no sign-in.',
  'form.password': 'Password',
  'form.passwordHelp': 'Some providers require a separate app password.',
  'form.keep': 'Leave empty to keep the stored password.',
  'form.from': 'Sender',
  'form.to': 'Recipients',
  'form.toHelp': 'Separate several addresses with commas, 10 at most.',
  'form.test': 'Checking sends a test message to all recipients.',
  'form.errorHost': 'Name or IPv4 address without https:// and without a port.',
  'form.errorPort': 'Between 1 and 65535.',
  'form.errorPassword': 'A user name needs a password.',
  'form.errorFrom': 'This is not an email address.',
  'form.errorTo': '1 to 10 valid email addresses, separated by commas.',
};

export function translator(locale: Locale) {
  return createTranslator(locale === 'de' ? de : en, locale === 'de' ? 'de-DE' : 'en-GB');
}
