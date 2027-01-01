import { describe, expect, it } from 'vitest';
import { createMissionPanelVisibility, getVisiblePanelMissions } from '../components/missionPanelVisibility';
import { sovietMissions } from '../data/missions/russia';

describe('main mission panel visibility', () => {
  it('keeps unfinished and ready-to-claim missions visible until claimed', () => {
    const visibility = createMissionPanelVisibility();
    const mission = { id: 'a', completed: false, claimed: false };
    visibility.update([mission], 0);
    expect(visibility.visible(mission, 5000)).toBe(true);
    mission.completed = true;
    visibility.update([mission], 5000);
    expect(visibility.visible(mission, 10000)).toBe(true);
    mission.claimed = true;
    visibility.update([mission], 10000);
    expect(visibility.visible(mission, 10999)).toBe(true);
    expect(visibility.visible(mission, 11000)).toBe(false);
    expect(mission.claimed).toBe(true);
  });

  it('gives already claimed missions one second when first observed', () => {
    const visibility = createMissionPanelVisibility();
    const mission = { id: 'a', claimed: true };
    visibility.update([mission], 100);
    expect(visibility.visible(mission, 1099)).toBe(true);
    expect(visibility.visible(mission, 1100)).toBe(false);
  });

  it('preserves deadlines across updates and schedules claims independently', () => {
    const visibility = createMissionPanelVisibility();
    const a = { id: 'a', claimed: true };
    const b = { id: 'b', claimed: false };
    visibility.update([a, b], 100);
    b.claimed = true;
    visibility.update([a, b], 600);
    expect(visibility.nextDelay(600)).toBe(500);
    expect(visibility.visible(a, 1100)).toBe(false);
    expect(visibility.visible(b, 1100)).toBe(true);
    expect(visibility.nextDelay(1100)).toBe(500);
    expect(visibility.visible(b, 1600)).toBe(false);
    expect(visibility.nextDelay(1600)).toBeUndefined();
  });

  it('starts a new deadline if a mission is reset or removed and reintroduced', () => {
    const visibility = createMissionPanelVisibility();
    const mission = { id: 'a', claimed: true };
    visibility.update([mission], 0);
    visibility.update([{ ...mission, claimed: false }], 2000);
    visibility.update([mission], 2100);
    expect(visibility.visible(mission, 2100)).toBe(true);
    visibility.update([], 2200);
    visibility.update([mission], 3000);
    expect(visibility.visible(mission, 3000)).toBe(true);
  });

  it('shows every eligible mission, using hidden claimed missions to unlock prerequisites', () => {
    const visibility = createMissionPanelVisibility();
    const missions = [
      { id: 'claimed', claimed: true, prerequisites: [] },
      { id: 'also-claimed', claimed: true, prerequisites: [] },
      ...['a', 'b', 'c', 'd', 'e'].map(id => ({ id, claimed: false, prerequisites: [] })),
      { id: 'unlocked', claimed: false, prerequisites: ['claimed', 'also-claimed'], completed: true },
      { id: 'not-yet', claimed: false, prerequisites: ['claimed', 'a'] },
      { id: 'missing', claimed: false, prerequisites: ['missing-id'] },
    ];
    visibility.update(missions, 0);
    expect(getVisiblePanelMissions(missions, visibility, 1000).map(m => m.id))
      .toEqual(['a', 'b', 'c', 'd', 'e', 'unlocked']);
  });

  it('shows Red Terror from the Soviet tree even after more than four eligible cards', () => {
    const visibility = createMissionPanelVisibility();
    const claimed = new Set(['soviet_mobilize', 'soviet_capture_kharkiv', 'soviet_secure_voronezh']);
    const missions = sovietMissions.map(mission =>
      claimed.has(mission.id) ? { ...mission, completed: true, claimed: true } : mission
    );
    visibility.update(missions, 0);
    const duringDelay = getVisiblePanelMissions(missions, visibility, 500);
    expect(duringDelay.findIndex(mission => mission.id === 'soviet_terror')).toBeGreaterThan(4);
    expect(getVisiblePanelMissions(missions, visibility, 1000).map(mission => mission.id))
      .toContain('soviet_terror');
  });
});
