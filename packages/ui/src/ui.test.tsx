import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Actions,
  Button,
  Checkbox,
  Choice,
  Entry,
  FieldSet,
  Icon,
  List,
  Meter,
  Note,
  pluginIcon,
  Row,
  Section,
  SelectField,
  Status,
  Tabs,
  TextArea,
  TextField,
  tabClass,
  titleLink,
} from './index.ts';

afterEach(cleanup);

describe('Row', () => {
  it('says the state in words, with a dot that means nothing on its own', () => {
    render(
      <List>
        <Row status="crit" state="Gestoppt" title="nas" sub="CT 101" />
      </List>,
    );
    expect(screen.getByRole('listitem').textContent).toBe('GestopptnasCT 101');
    expect(screen.getByText('Gestoppt').querySelector('[data-status=crit]')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows the dot alone when the state is not in words', () => {
    render(
      <List>
        <Row status="warn" title="Keller">
          Erkannt
        </Row>
      </List>,
    );
    const row = screen.getByRole('listitem');
    expect(row.textContent).toBe('KellerErkannt');
    expect(row.querySelector('[data-status=warn]')).not.toBeNull();
  });

  it('has no dot without a status', () => {
    render(
      <List>
        <Row state="Verpasst" title="Anruf" />
      </List>,
    );
    expect(screen.getByText('Verpasst').children).toHaveLength(0);
  });

  it('leaves out empty lines', () => {
    render(
      <List>
        <Row title="nas" sub={['CT 101', null, '', false, undefined, 'seit gestern']} />
      </List>,
    );
    const lines = [...(screen.getByText('nas').parentElement?.children ?? [])];
    expect(lines.map((line) => line.textContent)).toEqual(['nas', 'CT 101', 'seit gestern']);
  });

  it('takes a link as its title, and more cells', () => {
    render(
      <List>
        <Row
          title={
            <a href="/nas" className={titleLink}>
              nas
            </a>
          }
        >
          <span>42 ms</span>
        </Row>
      </List>,
    );
    // Not inside an element that cuts off what sticks out: the focus ring would be gone.
    expect(screen.getByRole('link', { name: 'nas' }).parentElement?.children).toHaveLength(1);
    expect(screen.getByRole('listitem').lastElementChild?.textContent).toBe('42 ms');
  });
});

describe('Entry', () => {
  it('puts more content below its lines', () => {
    render(
      <List>
        <Entry status="ok" state="Bestanden" sub="12:00">
          <code>exit 0</code>
        </Entry>
      </List>,
    );
    expect(screen.getByText('12:00').nextElementSibling?.textContent).toBe('exit 0');
  });
});

describe('Status', () => {
  it('shows what it is given in words', () => {
    render(<Status status="off">Getrennt</Status>);
    expect(screen.getByText('Getrennt').querySelector('[data-status=off]')).not.toBeNull();
  });
});

describe('Meter', () => {
  it('reads out its label and the rounded value', () => {
    render(<Meter label="RAM" pct={71.6} detail="46 GiB von 64 GiB" />);
    const meter = screen.getByRole('meter', { name: 'RAM: 72 %' }) as HTMLMeterElement;
    expect(meter.value).toBe(71.6);
    expect(screen.getByText('72 %')).toBeDefined();
    expect(screen.getByTitle('46 GiB von 64 GiB').contains(meter)).toBe(true);
  });

  it('is full above 100 %, as the CPU load of several cores can be', () => {
    render(<Meter label="CPU" pct={230} />);
    expect((screen.getByRole('meter', { name: 'CPU: 230 %' }) as HTMLMeterElement).value).toBe(100);
  });

  it('shows nothing without a measured value', () => {
    const { container } = render(
      <>
        <Meter label="CPU" pct={null} />
        <Meter label="CPU" pct={undefined} />
        <Meter label="CPU" pct="12" />
      </>,
    );
    expect(container.childElementCount).toBe(0);
  });
});

describe('Actions', () => {
  it('has the place for the result before there is one, so that it is read out', () => {
    const press = vi.fn();
    const buttons = <Button onClick={press}>Neu starten</Button>;
    const { rerender } = render(<Actions result="">{buttons}</Actions>);
    const result = screen.getByRole('status');
    fireEvent.click(screen.getByRole('button', { name: 'Neu starten' }));
    expect(press).toHaveBeenCalledOnce();
    rerender(<Actions result="Neu gestartet">{buttons}</Actions>);
    expect(result.textContent).toBe('Neu gestartet');
  });
});

describe('Section', () => {
  it('has its title and an action in front of its content', () => {
    render(
      <Section title="Log" action={<Button>Log laden</Button>}>
        <Note>Direkt vom Host.</Note>
      </Section>,
    );
    const heading = screen.getByRole('heading', { level: 2, name: 'Log' });
    expect(heading.nextElementSibling?.textContent).toBe('Log laden');
  });
});

describe('Fields', () => {
  it('reads out the hint and the error, and passes on the text', () => {
    const change = vi.fn();
    const field = { label: 'Host', hint: 'Name oder Adresse', onChange: change };
    const { rerender } = render(<TextField {...field} value="" />);
    const input = screen.getByRole('textbox', { name: 'Host', description: 'Name oder Adresse' });
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    fireEvent.change(input, { target: { value: 'nas' } });
    expect(change).toHaveBeenCalledWith('nas');

    rerender(<TextField {...field} value="!" error="Das ist kein Host." />);
    expect(screen.getByRole('textbox', { description: 'Name oder Adresse Das ist kein Host.' })).toBe(input);
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('describes nothing without hint and error', () => {
    render(<TextField label="Port" type="number" placeholder="8006" value="" onChange={() => {}} />);
    const input = screen.getByRole('spinbutton', { name: 'Port' });
    expect(input.hasAttribute('aria-describedby')).toBe(false);
    expect(input.getAttribute('placeholder')).toBe('8006');
  });

  it('does the same for several lines', () => {
    const change = vi.fn();
    render(<TextArea label="Container" value="" error="Ungültig" onChange={change} />);
    const area = screen.getByRole('textbox', { name: 'Container', description: 'Ungültig' });
    expect(area.tagName).toBe('TEXTAREA');
    fireEvent.change(area, { target: { value: 'a\nb' } });
    expect(change).toHaveBeenCalledWith('a\nb');
  });

  it('offers choices', () => {
    const change = vi.fn();
    const options = [
      ['tofu', 'Merken'],
      ['ca', 'Eigene CA'],
    ] as const;
    render(<SelectField label="Zertifikat" hint="Hilfe" value="tofu" options={options} onChange={change} />);
    const select = screen.getByRole('combobox', { name: 'Zertifikat', description: 'Hilfe' });
    fireEvent.change(select, { target: { value: 'ca' } });
    expect(change).toHaveBeenCalledWith('ca');
  });

  it('cannot tick what is not to be chosen', () => {
    render(<Checkbox label="Keller" checked={false} disabled onChange={() => {}} />);
    expect((screen.getByRole('checkbox', { name: 'Keller' }) as HTMLInputElement).disabled).toBe(true);
  });

  it('groups fields under a name', () => {
    render(
      <FieldSet legend="Prüfungen">
        <TextField label="Name" value="" onChange={() => {}} />
      </FieldSet>,
    );
    const group = screen.getByRole('group', { name: 'Prüfungen' });
    expect(group.contains(screen.getByRole('textbox', { name: 'Name' }))).toBe(true);
  });

  it('names a checkbox by its label alone and describes it by the hint', () => {
    const change = vi.fn();
    render(<Checkbox label="Loopback erlauben" hint="Selten nötig." checked={false} onChange={change} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Loopback erlauben', description: 'Selten nötig.' }));
    expect(change).toHaveBeenCalledWith(true);
  });
});

describe('Meter in a table', () => {
  it('leaves the label to the column, but not for screen readers', () => {
    render(<Meter label="CPU" pct={31.4} inTable />);
    expect(screen.getByRole('meter', { name: 'CPU: 31 %' })).toBeTruthy();
    expect(screen.queryByText('CPU')).toBeNull();
    expect(screen.getByText('31 %')).toBeTruthy();
  });
});

describe('Choice and Tabs', () => {
  it('offers a few options as radio buttons under a name', () => {
    const change = vi.fn();
    const options = [
      ['all', 'Alle 12'],
      ['on', 'Laufen 11'],
    ] as const;
    render(<Choice label="Zustand" value="all" options={options} onChange={change} />);
    const group = within(screen.getByRole('group', { name: 'Zustand' }));
    expect((group.getByRole('radio', { name: 'Alle 12' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(group.getByRole('radio', { name: 'Laufen 11' }));
    expect(change).toHaveBeenCalledWith('on');
  });

  it('keeps two groups apart', () => {
    const options = [['a', 'A']] as const;
    render(
      <>
        <Choice label="Eins" value="a" options={options} onChange={() => {}} />
        <Choice label="Zwei" value="a" options={options} onChange={() => {}} />
      </>,
    );
    const names = screen.getAllByRole('radio').map((radio) => (radio as HTMLInputElement).name);
    expect(new Set(names).size).toBe(2);
  });

  it('puts links to pages that belong together into a navigation with a name', () => {
    render(
      <Tabs label="Seiten von NAS">
        <a href="/p/1" className={tabClass} aria-current="page">
          Status
        </a>
      </Tabs>,
    );
    const nav = within(screen.getByRole('navigation', { name: 'Seiten von NAS' }));
    expect(nav.getByRole('link', { name: 'Status' }).className).toBe(tabClass);
  });
});

describe('Icon', () => {
  it('is decoration: what it means stands next to it in words', () => {
    render(
      <a href="/p/1">
        <Icon name="cloud" />
        Cloudflare
      </a>,
    );
    const link = screen.getByRole('link', { name: 'Cloudflare' });
    expect(link.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(link.querySelector('path')?.getAttribute('d')).toMatch(/^M[\d.]/);
  });

  it('draws a plug for a plugin whose icon nobody has drawn yet', () => {
    expect(pluginIcon('cloud')).toBe('cloud');
    expect(pluginIcon('rocket')).toBe('plug');
    // A name that every object knows is no drawing.
    expect(pluginIcon('toString')).toBe('plug');
  });
});
