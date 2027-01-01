import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../store/useSimulationStore', () => ({
  useSimulationStore: (selector: (state: unknown) => unknown) => selector({
    regions: { test: { name: 'Test Region', owner: 'red', countryIso3: 'TST' } },
    adjacency: {},
    divisions: { one: { id: 'one', regionId: 'test', name: 'Secret Division', hp: 42, maxHp: 100, attack: 7, defence: 8 } },
    selectedCountry: { id: 'red', coreRegions: [] },
  }),
}));

vi.mock('../store/useGameUiStore', () => ({
  useGameUiStore: (selector: (state: unknown) => unknown) => selector({
    selectedRegion: 'test',
    setSelectedRegion: vi.fn(),
    selectDivisionsInRegion: vi.fn(),
  }),
}));

import { RegionInfoPanel } from '../components/GameMap/RegionPanels';

describe('RegionInfoPanel', () => {
  it('keeps region details and the selection action without displaying division information', () => {
    const html = renderToStaticMarkup(createElement(RegionInfoPanel));
    expect(html).toContain('Test Region');
    expect(html).toContain('Control:');
    expect(html).not.toContain('Country:');
    expect(html).not.toContain('TST');
    expect(html).toContain('Command Power Contribution:');
    expect(html).toContain('Adjacent:');
    expect(html).toContain('Select Divisions</button>');
    expect(html).toContain('Deselect</button>');
    expect(html).not.toContain('Secret Division');
    expect(html).not.toContain('Combat Stats:');
    expect(html).not.toContain('Divisions:');
    expect(html).not.toContain('Select Divisions (');
  });
});
