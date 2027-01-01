import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const stores = vi.hoisted(() => ({
  ui: {
    selectedDivisionIds: ['a', 'b'],
    selectedUnitRegion: 'region',
    clearSelectedDivisions: vi.fn(),
    toggleDivisionInSelection: vi.fn(),
    selectSingleDivision: vi.fn(),
  },
  simulation: {
    regions: { region: { id: 'region', name: 'Region', owner: 'red' } },
    divisions: {
      a: { id: 'a', name: 'First', regionId: 'region', hp: 10, maxHp: 20, attack: 3, defence: 4 },
      b: { id: 'b', name: 'Second', regionId: 'region', hp: 15, maxHp: 20, attack: 5, defence: 6 },
    },
    movingUnits: [],
    adjacency: {},
    selectedCountry: { id: 'red' },
  },
}));

vi.mock('../store/useGameUiStore', () => ({
  useGameUiStore: (selector: (state: typeof stores.ui) => unknown) => selector(stores.ui),
}));
vi.mock('../store/useSimulationStore', () => ({
  useSimulationStore: (selector: (state: typeof stores.simulation) => unknown) => selector(stores.simulation),
}));

import { DivisionSelectionPanel, selectHalfOfDisplayedDivisions } from '../components/GameMap/DivisionSelectionPanel';

describe('Division Selection', () => {
  it.each([
    [[], []],
    [['a'], []],
    [['a', 'b'], ['b']],
    [['a', 'b', 'c'], ['c']],
    [['a', 'b', 'c', 'd'], ['c', 'd']],
  ])('removes the latter half of displayed ids %j', (ids, removed) => {
    const toggle = vi.fn();
    selectHalfOfDisplayedDivisions(ids, toggle);
    expect(toggle.mock.calls.map(([id]) => id)).toEqual(removed);
  });

  it('shows individual stats and Select Half without aggregate totals', () => {
    const html = renderToStaticMarkup(<DivisionSelectionPanel />);
    expect(html).toContain('Select Half');
    expect(html).toContain('First');
    expect(html).toContain('10/20');
    expect(html).toContain('15/20');
    expect(html).not.toContain('Total:');
    expect(html).not.toContain('25/40');
  });

  it('anchors below the header and fits narrow or short screens', () => {
    const html = renderToStaticMarkup(<DivisionSelectionPanel />);
    expect(html).toContain('left-4 top-full');
    expect(html).toContain('max-w-[calc(100vw-2rem)]');
    expect(html).toContain('max-h-[70dvh]');
    expect(html).toContain('overflow-y-auto');
  });
});
