/** Presentation-only claim times; mission progress remains in the game store. */
export function createMissionPanelVisibility() {
  const claimedAt = new Map<string, number>();

  return {
    update(missions: readonly { id: string; claimed: boolean }[], now: number) {
      const ids = new Set(missions.map(mission => mission.id));
      for (const id of claimedAt.keys()) {
        if (!ids.has(id)) claimedAt.delete(id);
      }
      for (const mission of missions) {
        if (!mission.claimed) claimedAt.delete(mission.id);
        else if (!claimedAt.has(mission.id)) claimedAt.set(mission.id, now);
      }
    },
    visible(mission: { id: string; claimed: boolean }, now: number) {
      const claimed = claimedAt.get(mission.id);
      return !mission.claimed || claimed === undefined || now - claimed < 1000;
    },
    nextDelay(now: number) {
      const deadlines = [...claimedAt.values()].map(time => time + 1000 - now).filter(delay => delay > 0);
      return deadlines.length ? Math.min(...deadlines) : undefined;
    },
  };
}

// Keep deadlines when navigating to the mission tree and back.
export const missionPanelVisibility = createMissionPanelVisibility();

/** Check prerequisites against the full country list, not just visible cards. */
export function getVisiblePanelMissions<T extends {
  id: string;
  claimed: boolean;
  prerequisites: string[];
}>(
  missions: readonly T[],
  visibility: ReturnType<typeof createMissionPanelVisibility>,
  now: number,
): T[] {
  const claimedIds = new Set(missions.filter(mission => mission.claimed).map(mission => mission.id));
  return missions.filter(mission =>
    mission.prerequisites.every(id => claimedIds.has(id)) && visibility.visible(mission, now)
  );
}
