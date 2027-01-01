import { describe, expect, it } from 'vitest';
import { defendArmyGroup } from '../domain/game/armyGroupDefend';
import { applyArmyGroupActions } from '../domain/game/engine/postTick';
import { detectTheaters } from '../domain/game/theaterDetection';
import type { EngineSimulationState } from '../domain/game/engine/types';
import type { Division, Movement } from '../types/game';

function fixture() {
  const regions = Object.fromEntries(['rear', 'mid', 'front', 'isolated', 'enemy'].map(id =>
    [id, { id, name: id, owner: id === 'enemy' ? 'white' : 'soviet', countryIso3: 'TST' }]));
  return {
    regions,
    adjacency: { rear: ['mid'], mid: ['rear', 'front'], front: ['mid', 'enemy'], isolated: ['enemy'], enemy: ['front', 'isolated'] },
    armyGroups: [{ id: 'g', owner: 'soviet', regionIds: [], mode: 'defend', theaterId: null }],
    divisions: {},
    movingUnits: [],
    theaters: [], relationships: [], activeCombats: [], regionCentroids: {},
    dateTime: new Date('1918-01-01T00:00:00Z'),
  } as unknown as EngineSimulationState;
}

function division(id: string, regionId: string, armyGroupId = 'g'): Division {
  return { id, regionId, armyGroupId, owner: 'soviet', name: id, hp: 100, maxHp: 100, attack: 10, defence: 10 };
}

function movement(id: string, fromRegion: string, toRegion: string): Movement {
  return { id, fromRegion, toRegion, owner: 'soviet', divisionIds: [id], departureTime: new Date(), arrivalTime: new Date() };
}

describe('defend domain redistribution', () => {
  it('dispatches through engine actions to the reachable front and does not redispatch on the next action', () => {
    const state = fixture();
    // The inaccessible border comes first: a global remainder allocation would
    // give it the only division and leave the reachable front with no target.
    const { isolated, front, rear, mid, enemy } = state.regions;
    state.regions = { isolated, front, rear, mid, enemy };
    state.divisions = { a: division('a', 'rear') };

    const first = applyArmyGroupActions(state);
    expect(first.movingUnits).toHaveLength(1);
    expect(first.movingUnits[0]).toMatchObject({
      fromRegion: 'rear', toRegion: 'mid', divisionIds: ['a'],
      remainingPath: ['front'], finalDestination: 'front',
    });

    const second = applyArmyGroupActions(first);
    expect(second.movingUnits).toEqual(first.movingUnits);
  });

  it('ignores unrelated transit and sends idle divisions from a partially moving source to a reachable front', () => {
    const state = fixture();
    state.divisions = {
      a: division('a', 'rear'), b: division('b', 'rear'), other: division('other', 'rear', 'other'),
    };
    state.movingUnits = [movement('a', 'rear', 'mid'), movement('other', 'rear', 'mid')];
    const result = defendArmyGroup('g', state)!;
    expect(result.movingUnits!.slice(2).flatMap(m => m.divisionIds)).toEqual(['b']);
    expect(result.movingUnits![2].finalDestination).toBe('front');
    expect(result.movingUnits![2].remainingPath).toEqual(['front']);
    expect(defendArmyGroup('g', { ...state, ...result })).toBeNull();
  });

  it('does not count departures as border presence', () => {
    const state = fixture();
    state.divisions = { a: division('a', 'front'), b: division('b', 'rear') };
    state.movingUnits = [movement('a', 'front', 'mid')];
    expect(defendArmyGroup('g', state)!.movingUnits!.slice(1).flatMap(m => m.divisionIds)).toEqual(['b']);
  });

  it('keeps a defended border at its target when some divisions are engaged', () => {
    const state = fixture();
    state.regions = { ...state.regions, second: { id: 'second', name: 'second', owner: 'soviet', countryIso3: 'TST' } };
    state.adjacency = { ...state.adjacency, mid: ['rear', 'front', 'second'], second: ['mid', 'enemy'] };
    state.divisions = Object.fromEntries(['a', 'b', 'c', 'd'].map(id => [id, division(id, 'front')]));
    const result = defendArmyGroup('g', state, undefined, {
      divisionsByRegion: new Map([['front', Object.values(state.divisions)]]),
      engagedDivisionIds: new Set(['a', 'b', 'c']),
      canEnterByCountry: new Map(), isHostileByCountry: new Map(),
    })!;
    expect(result.movingUnits!.flatMap(m => m.divisionIds)).toEqual(['d']);
  });
});

describe('army groups on a puppet frontline', () => {
  function puppetFixture(mode: 'attack' | 'defend') {
    const state = fixture();
    state.regions = Object.fromEntries(([
      ['soviet-A', 'soviet'], ['iskolat-B', 'iskolat'], ['white-C', 'white'],
    ] as const).map(([id, owner]) => [id, { id, name: id, owner, countryIso3: 'TST' }]));
    state.adjacency = {
      'soviet-A': ['iskolat-B'], 'iskolat-B': ['soviet-A', 'white-C'], 'white-C': ['iskolat-B'],
    };
    state.relationships = [
      { fromCountry: 'soviet', toCountry: 'iskolat', type: 'autonomy' },
      { fromCountry: 'soviet', toCountry: 'white', type: 'war' },
    ];
    state.theaters = detectTheaters(state.regions, state.adjacency, 'soviet', [], state.relationships);
    expect(state.theaters[0].frontlineRegions).toEqual(['iskolat-B']);
    state.armyGroups = [{ ...state.armyGroups[0], mode: mode === 'attack' ? 'advance' : mode, theaterId: state.theaters[0].id }];
    state.divisions = { a: division('a', 'soviet-A') };
    state.gameEvents = [];
    return state;
  }

  it.each(['attack', 'defend'] as const)('%s sends rear divisions to the detected puppet front', mode => {
    const state = puppetFixture(mode);
    const first = applyArmyGroupActions(state);
    expect(first.movingUnits).toHaveLength(1);
    expect(first.movingUnits[0]).toMatchObject({ fromRegion: 'soviet-A', toRegion: 'iskolat-B' });
    expect(applyArmyGroupActions(first).movingUnits).toEqual(first.movingUnits);
    const arrived = { ...first, movingUnits: [], divisions: { a: { ...first.divisions.a, regionId: 'iskolat-B' } } };
    const afterArrival = applyArmyGroupActions(arrived);
    if (mode === 'attack') {
      expect(afterArrival.movingUnits[0]).toMatchObject({ fromRegion: 'iskolat-B', toRegion: 'white-C' });
    } else {
      expect(afterArrival.movingUnits).toHaveLength(0);
    }
  });

  it.each(['attack', 'defend'] as const)('%s cannot route through enemy or inaccessible territory', mode => {
    for (const owner of ['white', 'finland'] as const) {
      const state = puppetFixture(mode);
      state.regions = { ...state.regions, barrier: { id: 'barrier', name: 'barrier', owner, countryIso3: 'TST' } };
      state.adjacency = {
        ...state.adjacency, 'soviet-A': ['barrier'], barrier: ['soviet-A', 'iskolat-B'],
        'iskolat-B': ['barrier', 'white-C'],
      };
      expect(applyArmyGroupActions(state).movingUnits).toHaveLength(0);
    }
  });

  it.each(['attack', 'defend'] as const)('%s leaves foreign fronts alone when no theater is assigned', mode => {
    const state = puppetFixture(mode);
    state.armyGroups = [{ ...state.armyGroups[0], theaterId: null }];
    state.divisions = { a: division('a', 'iskolat-B') };
    expect(applyArmyGroupActions(state).movingUnits).toHaveLength(0);
  });

  it('attack dispatches idle divisions despite unrelated and group transit, and commits the full route', () => {
    const state = puppetFixture('attack');
    state.regions = { ...state.regions, mid: { id: 'mid', name: 'mid', owner: 'soviet', countryIso3: 'TST' } };
    state.adjacency = {
      ...state.adjacency, 'soviet-A': ['mid'], mid: ['soviet-A', 'iskolat-B'],
      'iskolat-B': ['mid', 'white-C'],
    };
    state.divisions = {
      a: division('a', 'soviet-A'), b: division('b', 'soviet-A'),
      other: division('other', 'soviet-A', 'other'),
    };
    state.movingUnits = [
      { ...movement('a', 'soviet-A', 'mid'), remainingPath: ['iskolat-B'], finalDestination: 'iskolat-B' },
      movement('other', 'soviet-A', 'mid'),
    ];
    const first = applyArmyGroupActions(state);
    expect(first.movingUnits).toHaveLength(3);
    expect(first.movingUnits[2]).toMatchObject({
      fromRegion: 'soviet-A', toRegion: 'mid', divisionIds: ['b'],
      remainingPath: ['iskolat-B'], finalDestination: 'iskolat-B',
    });
    expect(applyArmyGroupActions(first).movingUnits).toEqual(first.movingUnits);
  });
});
