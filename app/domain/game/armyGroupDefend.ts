import { Movement, Division } from '../../types/game';
import { findPath, buildCanEnterPredicate, buildIsHostilePredicate } from '../../utils/pathfinding';
import { calculateDistance, calculateTravelTime } from '../../utils/distance';
import { getCommittedDivisionIds } from './combatParticipation';
import { EngineSimulationState, SimulationLogger, noOpLogger } from './engine/types';
import type { ArmyGroupSharedContext } from './armyGroupAttack';

/**
 * Pure version of defendArmyGroup: returns state delta instead of calling setState.
 * Returns null if no movements were created.
 */
export function defendArmyGroup(
  groupId: string,
  state: EngineSimulationState,
  logger: SimulationLogger = noOpLogger(),
  shared?: ArmyGroupSharedContext,
): Partial<EngineSimulationState> | null {
  const { armyGroups, regions, adjacency, dateTime, movingUnits, theaters, relationships, divisions, regionCentroids, activeCombats } = state;

  const group = armyGroups.find(g => g.id === groupId);
  if (!group) return null;

  const countryId = group.owner;
  const isHostile = shared?.isHostileByCountry.get(countryId) ?? buildIsHostilePredicate(countryId, regions, relationships);
  const canEnter = shared?.canEnterByCountry.get(countryId) ?? buildCanEnterPredicate(countryId, regions, relationships);
  const canReposition = (id: string): boolean => {
    const region = regions[id];
    return !!region && canEnter(id) && !isHostile(id) && !relationships.some(r =>
      r.type === 'war' && ((r.fromCountry === countryId && r.toCountry === region.owner) ||
        (r.toCountry === countryId && r.fromCountry === region.owner)));
  };
  const theater = group.theaterId ? theaters.find(t => t.id === group.theaterId) : null;
  const frontlineSet = theater ? new Set(theater.frontlineRegions) : null;

  const sharedDivsByRegion = shared?.divisionsByRegion;
  const buildLocalDivsByRegion = (): Map<string, Division[]> => {
    const map = new Map<string, Division[]>();
    for (const div of Object.values(divisions)) {
      if (div.regionId) {
        if (!map.has(div.regionId)) map.set(div.regionId, []);
        map.get(div.regionId)!.push(div);
      }
    }
    return map;
  };
  const divisionsByRegion = sharedDivsByRegion ?? buildLocalDivsByRegion();
  const getDivsInRegion = (regionId: string): Division[] => divisionsByRegion.get(regionId) ?? [];
  const engagedDivisionIds = shared?.engagedDivisionIds ?? getCommittedDivisionIds([], activeCombats);

  // Step 1: Find border regions
  const allBorderRegions: string[] = [];
  for (const [regionId, region] of Object.entries(regions)) {
    if (!region || !canReposition(regionId) || (!frontlineSet && region.owner !== countryId)) continue;
    if (frontlineSet && !frontlineSet.has(regionId)) continue;
    const hasEnemyNeighbor = (adjacency[regionId] || []).some(neighborId => {
      const neighbor = regions[neighborId];
      return neighbor && neighbor.owner !== countryId && isHostile(neighborId);
    });
    if (hasEnemyNeighbor) allBorderRegions.push(regionId);
  }

  if (allBorderRegions.length === 0) return null;

  const borderSet = new Set(allBorderRegions);

  const inTransitDivisionIds = new Set<string>();
  movingUnits.forEach(m => {
    if (m.owner !== countryId) return;
    (m.divisionIds ?? []).forEach(id => { inTransitDivisionIds.add(id); });
  });

  // Departing divisions retain their source regionId, but are no longer present there.
  const committedAtBorder = new Map<string, number>();
  allBorderRegions.forEach(id => {
    const present = getDivsInRegion(id).filter(d =>
      d.armyGroupId === groupId && d.owner === countryId && !inTransitDivisionIds.has(d.id)
    ).length;
    committedAtBorder.set(id, present);
  });

  movingUnits.forEach(m => {
    if (m.owner !== countryId) return;
    const count = (m.divisionIds ?? []).filter(id => divisions[id]?.armyGroupId === groupId).length;
    const destination = m.finalDestination ?? m.remainingPath?.[m.remainingPath.length - 1] ?? m.toRegion;
    if (count > 0 && borderSet.has(destination)) {
      committedAtBorder.set(destination, (committedAtBorder.get(destination) ?? 0) + count);
    }
  });

  // Allocate within friendly connected components so an inaccessible front cannot
  // consume the target slots of divisions that can never reach it.
  const componentByRegion = new Map<string, string>();
  for (const [id, region] of Object.entries(regions)) {
    if (!region || !canReposition(id) || componentByRegion.has(id)) continue;
    const queue = [id];
    componentByRegion.set(id, id);
    for (let i = 0; i < queue.length; i++) {
      for (const neighbor of adjacency[queue[i]] ?? []) {
        if (canReposition(neighbor) && !componentByRegion.has(neighbor)) {
          componentByRegion.set(neighbor, id);
          queue.push(neighbor);
        }
      }
    }
  }
  const totals = new Map<string, number>();
  for (const d of Object.values(divisions)) {
    if (d.armyGroupId !== groupId || d.owner !== countryId || inTransitDivisionIds.has(d.id)) continue;
    const component = componentByRegion.get(d.regionId);
    if (component) totals.set(component, (totals.get(component) ?? 0) + 1);
  }
  for (const m of movingUnits) {
    if (m.owner !== countryId) continue;
    const component = componentByRegion.get(m.toRegion);
    if (!component) continue;
    for (const id of m.divisionIds ?? []) {
      if (divisions[id]?.armyGroupId === groupId && divisions[id]?.owner === countryId)
        totals.set(component, (totals.get(component) ?? 0) + 1);
    }
  }
  const allocationTarget = new Map<string, number>();
  const bordersByComponent = new Map<string, string[]>();
  for (const id of allBorderRegions) {
    const component = componentByRegion.get(id)!;
    const borders = bordersByComponent.get(component) ?? [];
    borders.push(id);
    bordersByComponent.set(component, borders);
  }
  for (const [component, borders] of bordersByComponent) {
    const total = totals.get(component) ?? 0;
    borders.forEach((id, i) => allocationTarget.set(id,
      Math.floor(total / borders.length) + (i < total % borders.length ? 1 : 0)));
  }

  // Step 4: Needy borders
  const needyBorders = allBorderRegions.filter(id =>
    (committedAtBorder.get(id) ?? 0) < (allocationTarget.get(id) ?? 0)
  );
  if (needyBorders.length === 0) return null;

  // Step 5: Available divisions
  const availableDivisions: { divisionId: string; regionId: string }[] = [];
  Object.entries(regions).forEach(([regionId, region]) => {
    if (!region) return;
    const groupDivs = getDivsInRegion(regionId).filter(
      d =>
        d.armyGroupId === groupId &&
        d.owner === countryId &&
        !inTransitDivisionIds.has(d.id) &&
        !engagedDivisionIds.has(d.id)
    );
    if (groupDivs.length === 0) return;
    if (borderSet.has(regionId)) {
      const target = allocationTarget.get(regionId) ?? 0;
      const committed = committedAtBorder.get(regionId) ?? 0;
      const excess = Math.max(0, committed - target);
      groupDivs.slice(Math.max(0, groupDivs.length - excess)).forEach(d =>
        availableDivisions.push({ divisionId: d.id, regionId })
      );
    } else {
      groupDivs.forEach(d => availableDivisions.push({ divisionId: d.id, regionId }));
    }
  });

  if (availableDivisions.length === 0) return null;

  // Step 6: Create movements
  const newMovements: Movement[] = [];
  const newRegions = { ...regions };
  const newDivisions = { ...divisions };
  const movedRegions = new Set<string>();
  const targetRegionSet = new Set<string>();

  const availBySource = new Map<string, string[]>();
  availableDivisions.forEach(({ divisionId, regionId }) => {
    if (!availBySource.has(regionId)) availBySource.set(regionId, []);
    availBySource.get(regionId)!.push(divisionId);
  });

  const pathCache = new Map<string, string[] | null>();
  const cachedPath = (from: string, to: string): string[] | null => {
    const key = `${from}|${to}`;
    if (pathCache.has(key)) return pathCache.get(key)!;
    const result = canReposition(from) ? findPath(from, to, adjacency, canReposition) : null;
    pathCache.set(key, result);
    return result;
  };

  for (const borderRegionId of needyBorders) {
    const target = allocationTarget.get(borderRegionId) ?? 0;
    let committed = committedAtBorder.get(borderRegionId) ?? 0;

    for (const [sourceRegionId, divIds] of availBySource) {
      if (committed >= target) break;
      if (divIds.length === 0) continue;

      if (sourceRegionId === borderRegionId) continue;

      const path = cachedPath(sourceRegionId, borderRegionId);
      if (!path?.length) {
        logger.warn(`[DEFEND] No valid path from ${sourceRegionId} to ${borderRegionId}`);
        continue;
      }
      const nextStep = path[0];
      if (!canReposition(nextStep)) continue;

      const deficit = target - committed;
      const sendCount = Math.min(deficit, divIds.length);
      const divIdsToSend = divIds.splice(0, sendCount);
      const divsToSend = divIdsToSend
        .map(id => divisions[id])
        .filter((d): d is NonNullable<typeof d> => d !== undefined);
      if (divsToSend.length === 0) continue;

      const distanceKm = calculateDistance(sourceRegionId, nextStep, regionCentroids);
      const travelTimeHours = calculateTravelTime(distanceKm, false);
      const arrivalTime = new Date(dateTime);
      arrivalTime.setHours(arrivalTime.getHours() + travelTimeHours);

      // Divisions keep their regionId — they are departing from this region.

      newMovements.push({
        id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}-${sourceRegionId}`,
        fromRegion: sourceRegionId,
        toRegion: nextStep,
        divisionIds: divsToSend.map(d => d.id),
        departureTime: new Date(dateTime),
        arrivalTime,
        owner: countryId,
        ...(path.length > 1 ? { remainingPath: path.slice(1), finalDestination: borderRegionId } : {}),
      });

      movedRegions.add(sourceRegionId);
      targetRegionSet.add(nextStep);
      divsToSend.forEach(d => inTransitDivisionIds.add(d.id));
      committed += divsToSend.length;
    }
  }

  if (newMovements.length === 0) return null;

  const updatedArmyGroups = armyGroups.map(g => {
    if (g.id === groupId) {
      const newRegionIds = new Set([...g.regionIds, ...Array.from(targetRegionSet)]);
      return { ...g, regionIds: Array.from(newRegionIds) };
    }
    return g;
  });

  return {
    divisions: newDivisions,
    regions: newRegions,
    movingUnits: [...movingUnits, ...newMovements],
    armyGroups: updatedArmyGroups,
  };
}
