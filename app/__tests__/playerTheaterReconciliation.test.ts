import { describe, expect, it, vi } from 'vitest';
import type { EngineSimulationState, SimulationContext, SimulationDeps } from '../domain/game/engine/types';
import { noOpLogger } from '../domain/game/engine/types';
import { processAIStep } from '../domain/game/engine/steps/processAIStep';
import { reconcilePlayerArmyGroupsStep } from '../domain/game/engine/steps/reconcilePlayerArmyGroupsStep';
import { detectTheatersForCountries } from '../utils/aiArmyGroupTheaters';
import { runPipeline } from '../domain/game/engine/pipeline';

vi.mock('../utils/aiArmyGroupTheaters', () => ({
  detectTheatersForCountries: vi.fn(),
  syncAIArmyGroupsToTheaters: vi.fn(),
}));
vi.mock('../domain/game/logic/aiTick', () => ({
  initializeAIStatesForNewCountries: () => [],
  getEffectiveAIStates: () => [],
  processAITick: vi.fn(),
}));

describe('player theater reconciliation after AI step', () => {
  const oldTheater = {
    id: 'old', owner: 'soviet', enemyCountry: 'enemy', frontlineRegions: ['front'],
  };
  const group = { id: 'group', owner: 'soviet', theaterId: 'old' };

  it.each([
    ['replacement', [{ id: 'new', owner: 'soviet', enemyCountry: 'enemy', frontlineRegions: ['front'] }], 'new'],
    ['removal', [], null],
  ])('handles theater %s', (_case, nextTheaters, expectedId) => {
    vi.mocked(detectTheatersForCountries).mockReturnValue(nextTheaters as never);
    const state = {
      selectedCountry: { id: 'soviet' }, isPlayerAIEnabled: false,
      theaters: [oldTheater], armyGroups: [group], aiStates: [], regions: {},
      adjacency: {}, relationships: [], divisions: {}, movingUnits: [],
      activeCombats: [], productionQueues: {},
    } as unknown as EngineSimulationState;
    const context: SimulationContext = {
      state, tickNum: 1, newDate: new Date(),
      changedOwnershipCountryIds: new Set(['soviet']),
    };
    const deps = {} as SimulationDeps;
    const afterAI = processAIStep(context, deps, noOpLogger());
    expect(afterAI.state.theaters).toBe(nextTheaters);
    const result = reconcilePlayerArmyGroupsStep(afterAI, deps, noOpLogger());
    expect(result.state.armyGroups[0].theaterId).toBe(expectedId);
  });

  it('reconciles before army group actions run', () => {
    const replacement = [{ id: 'new', owner: 'soviet', enemyCountry: 'enemy', frontlineRegions: ['front'] }];
    vi.mocked(detectTheatersForCountries).mockReturnValue(replacement as never);
    const state = {
      selectedCountry: { id: 'soviet' }, isPlayerAIEnabled: false,
      theaters: [oldTheater], armyGroups: [group], aiStates: [], regions: {},
      adjacency: {}, relationships: [], divisions: {}, movingUnits: [],
      activeCombats: [], productionQueues: {},
    } as unknown as EngineSimulationState;
    const context: SimulationContext = {
      state, tickNum: 1, newDate: new Date(),
      changedOwnershipCountryIds: new Set(['soviet']),
    };
    let actionObserved = false;
    runPipeline(context, {} as SimulationDeps, noOpLogger(), {
      wrapStep: (step, name) => (ctx, deps, logger) => {
        if (name === 'processAIStep' || name === 'reconcilePlayerArmyGroupsStep') {
          return step(ctx, deps, logger);
        }
        if (name === 'applyArmyGroupActionsStep') {
          actionObserved = true;
          expect(ctx.state.armyGroups[0].theaterId).toBe('new');
        }
        return ctx;
      },
    });
    expect(actionObserved).toBe(true);
  });
});
