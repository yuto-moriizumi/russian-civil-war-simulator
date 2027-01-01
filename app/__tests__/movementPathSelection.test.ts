import { describe, expect, it, vi } from 'vitest';
import { calculateMovementPaths } from '../components/GameMap/mapCalculations';
import type { Division, Movement, Region } from '../types/game';

const movement = (id: string, divisionIds: string[], fromRegion = 'a', toRegion = 'b') =>
  ({ id, divisionIds, fromRegion, toRegion } as Movement);
const centroids: Record<string, [number, number]> = { a: [0, 0], b: [1, 1], c: [2, 2] };

describe('selected movement paths', () => {
  it('tracks a retained division through arrival and a subsequent movement, excluding unrelated movements', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    const { useGameUiStore, useSimulationStore } = await import('../store/gameStores');
    const first = movement('first', ['selected']);
    useSimulationStore.setState({ movingUnits: [first] });
    useGameUiStore.getState().setSelectedMovementId('first');
    const paths = () => {
      const ui = useGameUiStore.getState();
      return calculateMovementPaths(useSimulationStore.getState().movingUnits, centroids,
        ui.selectedDivisionIds, ui.selectedMovementId, ui.selectedUnitRegion).features;
    };
    expect(paths().map(f => f.properties.movementId)).toEqual(['first']);
    useSimulationStore.setState({ movingUnits: [] });
    expect(useGameUiStore.getState().selectedDivisionIds).toEqual(['selected']);
    expect(paths()).toEqual([]);
    useSimulationStore.setState({ movingUnits: [
      movement('second', ['selected'], 'b', 'c'),
      movement('unrelated', ['other'], 'b', 'c'),
    ] });
    expect(paths().map(f => f.properties.movementId)).toEqual(['second']);
    useGameUiStore.getState().clearSelectedDivisions();
    vi.unstubAllGlobals();
  });

  it('falls back to the selected region when the movement id is stale and no divisions are selected', () => {
    const paths = calculateMovementPaths(
      [movement('new', ['one']), movement('other', ['two'], 'b', 'c')],
      centroids, [], 'expired', 'a',
    );
    expect(paths.features.map(f => f.properties.movementId)).toEqual(['new']);
  });

  it('moves a landed selection on right-click instead of redirecting an expired movement', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    const { useGameUiStore, useSimulationStore } = await import('../store/gameStores');
    const { handleMapRegionContextMenu } = await import('../application/gameController');
    const previousSimulation = useSimulationStore.getState();
    const previousUi = useGameUiStore.getState();
    const moveUnits = vi.fn();
    const redirectMovement = vi.fn();
    const cancelMovement = vi.fn();
    try {
      useSimulationStore.setState({
        movingUnits: [],
        regions: { b: { owner: 'soviet' } as Region, c: { owner: 'soviet' } as Region },
        divisions: { selected: { id: 'selected', regionId: 'b', owner: 'soviet' } as Division },
        moveUnits, redirectMovement, cancelMovement,
      });
      useGameUiStore.setState({
        selectedMovementId: 'expired',
        selectedDivisionIds: ['selected'],
        selectedUnitRegion: 'b',
      });

      handleMapRegionContextMenu('c');

      expect(moveUnits).toHaveBeenCalledWith('b', 'c', 1, ['selected']);
      expect(redirectMovement).not.toHaveBeenCalled();
      expect(cancelMovement).not.toHaveBeenCalled();
      expect(useGameUiStore.getState().selectedMovementId).toBeNull();
    } finally {
      useSimulationStore.setState(previousSimulation, true);
      useGameUiStore.setState(previousUi, true);
      vi.unstubAllGlobals();
    }
  });

  it('moves only the retained half of an initial subset on right-click', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    const { useGameUiStore, useSimulationStore } = await import('../store/gameStores');
    const { handleMapRegionContextMenu } = await import('../application/gameController');
    const { selectHalfOfDisplayedDivisions } = await import('../components/GameMap/DivisionSelectionPanel');
    const previousSimulation = useSimulationStore.getState();
    const previousUi = useGameUiStore.getState();
    try {
      useSimulationStore.setState({
        regions: {
          b: { id: 'b', owner: 'soviet' } as Region,
          c: { id: 'c', owner: 'soviet' } as Region,
        },
        divisions: Object.fromEntries(['first', 'second', 'third', 'fourth'].map(id =>
          [id, { id, regionId: 'b', owner: 'soviet' } as Division])),
        selectedCountry: { id: 'soviet' } as typeof previousSimulation.selectedCountry,
        adjacency: { b: ['c'], c: ['b'] },
        movingUnits: [],
        activeCombats: [],
        relationships: [],
        regionCentroids: { b: [0, 0], c: [1, 1] },
      });
      useGameUiStore.setState({
        selectedMovementId: null,
        selectedDivisionIds: ['second', 'third', 'fourth'],
        selectedUnitRegion: 'b',
      });

      selectHalfOfDisplayedDivisions(
        ['second', 'third', 'fourth'],
        useGameUiStore.getState().toggleDivisionInSelection,
      );
      expect(useGameUiStore.getState().selectedDivisionIds).toEqual(['second', 'third']);
      handleMapRegionContextMenu('c');

      expect(useSimulationStore.getState().movingUnits.flatMap(m => m.divisionIds)).toEqual(['second', 'third']);
    } finally {
      useSimulationStore.setState(previousSimulation, true);
      useGameUiStore.setState(previousUi, true);
      vi.unstubAllGlobals();
    }
  });

  it('clears an obsolete movement id when selecting divisions in a region', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    const { useGameUiStore, useSimulationStore } = await import('../store/gameStores');
    const previousSimulation = useSimulationStore.getState();
    const previousUi = useGameUiStore.getState();
    try {
      useSimulationStore.setState({
        regions: { b: { owner: 'soviet' } as Region },
        divisions: { selected: { id: 'selected', regionId: 'b', owner: 'soviet' } as Division },
        selectedCountry: null,
      });
      useGameUiStore.setState({ selectedMovementId: 'expired' });

      useGameUiStore.getState().selectDivisionsInRegion('b');

      expect(useGameUiStore.getState()).toMatchObject({
        selectedMovementId: null,
        selectedDivisionIds: ['selected'],
        selectedUnitRegion: 'b',
        selectedRegion: null,
      });
    } finally {
      useSimulationStore.setState(previousSimulation, true);
      useGameUiStore.setState(previousUi, true);
      vi.unstubAllGlobals();
    }
  });
});
