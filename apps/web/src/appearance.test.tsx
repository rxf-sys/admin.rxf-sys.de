import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Appearance } from './app/appearance.tsx';
import './boot.ts';

const inGroup = (name: string) => within(screen.getByRole('group', { name }));
const choose = (group: string, name: string) => fireEvent.click(inGroup(group).getByRole('radio', { name }));

/** What is chosen, in words. */
const chosen = () =>
  ['Darstellung', 'Dichte'].map((group) => {
    const [radio] = inGroup(group)
      .getAllByRole<HTMLInputElement>('radio')
      .filter(({ checked }) => checked);
    return radio?.closest('label')?.textContent;
  });

const shown = () => ({ ...document.documentElement.dataset });

/** Values of `rxf.theme` and `rxf.density` from another tab. */
const inAnotherTab = (theme: string, density: string) => {
  localStorage.setItem('rxf.theme', theme);
  localStorage.setItem('rxf.density', density);
  act(() => void window.dispatchEvent(new StorageEvent('storage')));
};

let broughtIntoView: (string | null)[];

beforeEach(() => {
  localStorage.clear();
  broughtIntoView = [];
  // jsdom lays nothing out, so it does not scroll either.
  Element.prototype.scrollIntoView = function scrollIntoView() {
    broughtIntoView.push(this.textContent);
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  localStorage.clear();
  window.dispatchEvent(new StorageEvent('storage'));
});

describe('colours and density', () => {
  it('follow the system and stay calm until someone chooses', () => {
    render(<Appearance />);
    expect(chosen()).toEqual(['System', 'Ruhig']);
    expect(localStorage.length).toBe(0);
  });

  it('start with what this browser keeps, and with the default for a value it does not know', () => {
    localStorage.setItem('rxf.theme', 'light');
    localStorage.setItem('rxf.density', 'dense');
    const { unmount } = render(<Appearance />);
    expect(chosen()).toEqual(['Hell', 'Dicht']);
    unmount();
    localStorage.setItem('rxf.theme', 'pink');
    localStorage.setItem('rxf.density', 'airy');
    render(<Appearance />);
    expect(chosen()).toEqual(['System', 'Ruhig']);
  });

  it('apply at once and are kept in this browser', () => {
    render(<Appearance />);
    choose('Darstellung', 'Dunkel');
    choose('Dichte', 'Dicht');
    expect(chosen()).toEqual(['Dunkel', 'Dicht']);
    expect(shown()).toEqual({ theme: 'dark', density: 'dense' });
    expect({ ...localStorage }).toEqual({ 'rxf.theme': 'dark', 'rxf.density': 'dense' });
  });

  it('forget the choice for the system and for calm', () => {
    localStorage.setItem('rxf.theme', 'dark');
    localStorage.setItem('rxf.density', 'dense');
    render(<Appearance />);
    choose('Darstellung', 'System');
    choose('Dichte', 'Ruhig');
    expect(chosen()).toEqual(['System', 'Ruhig']);
    expect(shown()).toEqual({});
    expect(localStorage.length).toBe(0);
  });

  it('follow a choice made in another tab', () => {
    render(<Appearance />);
    inAnotherTab('light', 'dense');
    expect(chosen()).toEqual(['Hell', 'Dicht']);
    expect(shown()).toEqual({ theme: 'light', density: 'dense' });
  });

  it('stay as they are where the browser keeps nothing, and say why', () => {
    const drop = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => undefined);
    render(<Appearance />);
    expect(screen.queryByRole('alert')).toBeNull();
    choose('Darstellung', 'Hell');
    expect(chosen()).toEqual(['System', 'Ruhig']);
    expect(screen.getByRole('alert').textContent).toMatch(/^Dieser Browser speichert die Auswahl nicht/);
    // In the menu of a phone it stands below the edge of the window.
    expect(broughtIntoView).toEqual([screen.getByRole('alert').textContent]);
    drop.mockRestore();
    choose('Darstellung', 'Hell');
    expect(chosen()).toEqual(['Hell', 'Ruhig']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('do without storage where the browser blocks it', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    render(<Appearance />);
    expect(chosen()).toEqual(['System', 'Ruhig']);
    choose('Dichte', 'Dicht');
    expect(chosen()).toEqual(['System', 'Ruhig']);
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});
