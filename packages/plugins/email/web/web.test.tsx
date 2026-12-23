// @vitest-environment jsdom
import type { PluginConfig } from '@rxf/web-sdk';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EmailConfigForm from './config-form.tsx';

afterEach(cleanup);

const type = (label: string, value: string) => {
  const input = screen.getByLabelText(label);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
};
const stored = {
  host: 'mail.example',
  port: 2525,
  security: 'tls',
  username: 'robin',
  from: 'a@mail.example',
  to: ['b@mail.example', 'c@mail.example'],
};

function open(value: PluginConfig | null) {
  const onChange = vi.fn();
  render(<EmailConfigForm value={value} onChange={onChange} locale="de" />);
  return () => onChange.mock.calls.at(-1) as [PluginConfig, boolean];
}

describe('EmailConfigForm', () => {
  it('collects the config and follows the usual port', () => {
    const last = open(null);
    expect(last()[1]).toBe(false);
    type('SMTP-Server', 'https://mail.example');
    expect(screen.getByText(/ohne https/)).toBeTruthy();
    type('SMTP-Server', 'Mail.example ');
    fireEvent.change(screen.getByLabelText('Verschlüsselung'), { target: { value: 'tls' } });
    expect((screen.getByLabelText('Port') as HTMLInputElement).value).toBe('465');
    type('Port', '0');
    expect(screen.getByText('Zwischen 1 und 65535.')).toBeTruthy();
    type('Port', '2525');
    fireEvent.change(screen.getByLabelText('Verschlüsselung'), { target: { value: 'starttls' } });
    type('Absender', 'nope');
    expect(screen.getByText('Das ist keine E-Mail-Adresse.')).toBeTruthy();
    type('Absender', 'a@mail.example');
    type('Empfänger', 'b@mail.example, x');
    expect(screen.getByText(/1 bis 10 gültige/)).toBeTruthy();
    type('Empfänger', 'b@mail.example; c@mail.example');
    expect(last()).toEqual([
      {
        host: 'mail.example',
        port: 2525,
        security: 'starttls',
        from: 'a@mail.example',
        to: ['b@mail.example', 'c@mail.example'],
      },
      true,
    ]);
    type('Benutzername (optional)', 'robin');
    type('Passwort', '');
    expect(last()[1]).toBe(false);
    expect(screen.getByText('Zum Benutzernamen gehört ein Passwort.')).toBeTruthy();
    type('Passwort', ' geheim ');
    expect(last()).toEqual([expect.objectContaining({ username: 'robin', password: ' geheim ' }), true]);
  });

  it('keeps the stored password when editing', () => {
    const last = open(stored);
    expect(last()).toEqual([stored, true]);
    expect(screen.getByText('Leer lassen, um das gespeicherte Passwort zu behalten.')).toBeTruthy();
  });
});
