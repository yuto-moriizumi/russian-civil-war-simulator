import { Movement, ActiveCombat, Division, Relationship } from '../../types/game';
import { findPath, buildCanEnterPredicate, buildIsHostilePredicate } from '../../utils/pathfinding';
import { calculateDistance, calculateTravelTime } from '../../utils/distance';
import { createActiveCombat } from './combat';
import {
  addCombatReinforcements,
  findActiveCombatOnBorder,
  getCommittedDivisionIds,
} from './combatParticipation';
import { createGameEvent } from './eventUtils';
import { getCombatDefenders } from './divisionState';
import { EngineSimulationState, SimulationLogger, noOpLogger } from './engine/types';

export interface ArmyGroupSharedContext {
  divisionsByRegion: Map<string, Division[]>;
  engagedDivisionIds: Set<string>;
  canEnterByCountry: Map<string, (regionId: string) => boolean>;
  isHostileByCountry: Map<string, (regionId: string) => boolean>;
}

function areCountriesAtWar(
  countryA: string,
  countryB: string,
  relationships: Relationship[],
): boolean {
  const aDeclaresB = relationships.find(
    r => r.fromCountry === countryA && r.toCountry === countryB,
  )?.type ?? 'neutral';
  const bDeclaresA = relationships.find(
    r => r.fromCountry === countryB && r.toCountry === countryA,
  )?.type ?? 'neutral';
  return aDeclaresB === 'war' || bDeclaresA === 'war';
}

/**
 * Pure version of attackArmyGroup: returns state delta instead of calling setState.
 * Returns null if no movements were created.
 */
export function attackArmyGroup(
  groupId: string,
  state: EngineSimulationState,
  logger: SimulationLogger = noOpLogger(),
  shared?: ArmyGroupSharedContext,
): Partial<EngineSimulationState> | null {
  const {
    armyGroups, regions, adjacency, dateTime, movingUnits,
    theaters, relationships, activeCombats,
    gameEvents, regionCentroids, divisions,
  } = state;

  const group = armyGroups.find(g => g.id === groupId);
  if (!group) return null;

  const countryId = group.owner;
  const canEnter = shared?.canEnterByCountry.get(countryId) ?? buildCanEnterPredicate(countryId, regions, relationships);
  const isHostile = shared?.isHostileByCountry.get(countryId) ?? buildIsHostilePredicate(countryId, regions, relationships);
  const canReposition = (id: string) => {
    const region = regions[id];
    return !!region && canEnter(id) && !isHostile(id) &&
      !areCountriesAtWar(countryId, region.owner, relationships);
  };
  const theater = group.theaterId ? theaters.find(t => t.id === group.theaterId) : null;
  const frontlineSet = theater ? new Set(theater.frontlineRegions) : null;

  const sharedDivsByRegion = shared?.divisionsByRegion;
  const buildLocalDivsByRegion = (): Map<string, Division[]> => {
    const map = new Map<string, Division[]>();
    for (const div of Object.values(divisions)) {
      if (!map.has(div.regionId)) map.set(div.regionId, []);
      map.get(div.regionId)!.push(div);
    }
    return map;
  };
  const divisionsByRegion = sharedDivsByRegion ?? buildLocalDivsByRegion();
  const getDivsInRegion = (regionId: string): Division[] => divisionsByRegion.get(regionId) ?? [];

  // Cache activeCombats array to avoid repeated spread
  let allCombats = [...activeCombats];
  const engagedDivisionIds = shared?.engagedDivisionIds ?? getCommittedDivisionIds([], activeCombats);

  // Phase 1 Step 1: Find border regions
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

  // Departures retain their source regionId and must not count as present.
  const committedAtBorder = new Map<string, number>();
  allBorderRegions.forEach(id => {
    const present = getDivsInRegion(id).filter(d =>
      d.armyGroupId === groupId && d.owner === countryId && !inTransitDivisionIds.has(d.id)
    ).length;
    committedAtBorder.set(id, present);
  });

  movingUnits.forEach(m => {
    if (m.owner !== countryId) return;
    const count = (m.divisionIds ?? []).filter(id => divisions[id]?.armyGroupId === groupId && divisions[id]?.owner === countryId).length;
    const destination = m.finalDestination ?? m.remainingPath?.[m.remainingPath.length - 1] ?? m.toRegion;
    if (count > 0 && borderSet.has(destination)) {
      committedAtBorder.set(destination, (committedAtBorder.get(destination) ?? 0) + count);
    }
  });

  // Phase 1 Step 3: Total group divisions
  let totalGroupDivisions = 0;
  Object.values(regions).forEach(region => {
    if (!region) return;
    totalGroupDivisions += getDivsInRegion(region.id).filter(
      d => d.armyGroupId === groupId && d.owner === countryId && !inTransitDivisionIds.has(d.id)
    ).length;
  });
  movingUnits.forEach(m => {
    if (m.owner !== countryId) return;
    totalGroupDivisions += m.divisionIds.filter(id => divisions[id]?.armyGroupId === groupId).length;
  });

  // Phase 1 Step 4: Allocation targets
  const targetPerBorder = Math.floor(totalGroupDivisions / allBorderRegions.length);
  const remainder = totalGroupDivisions % allBorderRegions.length;
  const allocationTarget = new Map<string, number>();
  allBorderRegions.forEach((id, i) => {
    allocationTarget.set(id, targetPerBorder + (i < remainder ? 1 : 0));
  });

  // Phase 1 Step 5: Needy borders
  const needyBorders = allBorderRegions.filter(id =>
    (committedAtBorder.get(id) ?? 0) < (allocationTarget.get(id) ?? 0)
  );

  // Phase 1 Step 6: Available divisions
  const availableDivisions: { divisionId: string; regionId: string }[] = [];
  Object.entries(regions).forEach(([regionId, region]) => {
    if (!region) return;
    const groupDivs = getDivsInRegion(regionId).filter(
      d =>
        d.armyGroupId === groupId &&
        d.owner === countryId &&
        !inTransitDivisionIds.has(d.id) &&
        !engagedDivisionIds.has(d.id) &&
        d.hp >= d.maxHp * 0.5
    );
    if (groupDivs.length === 0) return;
    if (borderSet.has(regionId)) {
      const target = allocationTarget.get(regionId) ?? 0;
      const committed = committedAtBorder.get(regionId) ?? 0;
      const excess = Math.max(0, committed - target);
      groupDivs.slice(groupDivs.length - excess).forEach(d =>
        availableDivisions.push({ divisionId: d.id, regionId })
      );
    } else {
      groupDivs.forEach(d => availableDivisions.push({ divisionId: d.id, regionId }));
    }
  });

  // Phase 1 Step 7: Assign to needy borders
  const newMovements: Movement[] = [];
  const newRegions = { ...regions };
  const newDivisions = { ...divisions };
  const movedRegions = new Set<string>();
  const targetRegionSet = new Set<string>();
  const bordersDispatchedInPhase1 = new Set<string>();

  if (needyBorders.length > 0) {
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
            logger.warn(`[ATTACK] No valid path from ${sourceRegionId} to ${borderRegionId}`);
            continue;
          }
          const nextStep = path[0];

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
          bordersDispatchedInPhase1.add(borderRegionId);
        }
      }
  }

  // Phase 2: Advance from border regions
  const newCombats: ActiveCombat[] = [];
  let newEvents = [...gameEvents];

  for (const borderRegionId of allBorderRegions) {
    const target = allocationTarget.get(borderRegionId) ?? 0;
    const stationaryDivs = getDivsInRegion(borderRegionId).filter(
      d =>
        d.armyGroupId === groupId &&
        d.owner === countryId &&
        !inTransitDivisionIds.has(d.id) &&
        !engagedDivisionIds.has(d.id) &&
        d.hp >= d.maxHp * 0.5
    );

    const attackTargets = (adjacency[borderRegionId] || []).filter(
      neighborId => {
        const neighbor = regions[neighborId];
        if (!neighbor) return false;
        if (!isHostile(neighborId) || !canEnter(neighborId)) return false;
        return areCountriesAtWar(countryId, neighbor.owner, relationships);
      }
    );
    if (attackTargets.length === 0) continue;

    const shouldAutoAdvanceSingleEnemy = attackTargets.length === 1 && stationaryDivs.length > 0;
    if (!shouldAutoAdvanceSingleEnemy && bordersDispatchedInPhase1.has(borderRegionId)) continue;
    if (!shouldAutoAdvanceSingleEnemy && movedRegions.has(borderRegionId)) continue;

    const surplus = Math.max(0, stationaryDivs.length - target);
    const effectiveAdvanceCount = surplus > 0 ? surplus : Math.max(0, stationaryDivs.length - 1);
    const attackDivisions = shouldAutoAdvanceSingleEnemy
      ? stationaryDivs
      : stationaryDivs.slice(stationaryDivs.length - effectiveAdvanceCount);
    if (attackDivisions.length === 0) continue;

    const divsByTarget = new Map<string, typeof attackDivisions>();
    attackTargets.forEach(t => divsByTarget.set(t, []));
    attackDivisions.forEach((div, i) => {
      const targetId = attackTargets[i % attackTargets.length];
      divsByTarget.get(targetId)!.push(div);
    });

    for (const [attackTargetId, divsForAttack] of divsByTarget) {
      if (divsForAttack.length === 0) continue;
      const destRegion = newRegions[attackTargetId];
      if (!destRegion) continue;

      const distanceKm = calculateDistance(borderRegionId, attackTargetId, regionCentroids);
      const travelTimeHours = calculateTravelTime(distanceKm, false);
      const arrivalTime = new Date(dateTime);
      arrivalTime.setHours(arrivalTime.getHours() + travelTimeHours);

      let pendingCombatId: string | undefined;
      const allKnownCombats = [...allCombats, ...newCombats];
      const existingCombat = findActiveCombatOnBorder(
        allKnownCombats,
        borderRegionId,
        attackTargetId,
      );
      if (existingCombat) {
        pendingCombatId = existingCombat.id;
        const combatIndex = newCombats.findIndex(c => c.id === existingCombat.id);
        if (combatIndex >= 0) {
          newCombats[combatIndex] = addCombatReinforcements(
            newCombats[combatIndex],
            countryId,
            divsForAttack,
          );
        } else {
          allCombats = allCombats.map(combat =>
            combat.id === existingCombat.id
              ? addCombatReinforcements(combat, countryId, divsForAttack)
              : combat,
          );
        }
      } else {
        // Divisions at the target region (including those currently moving away — regionId stays as source until arrival)
        // Include all divisions from countries at war with the attacker, not just the region owner's.
        const defenderDivisions = getDivsInRegion(attackTargetId).filter(d => areCountriesAtWar(countryId, d.owner, relationships));
        const hasActiveCombatAtDest = allKnownCombats.some(c => c.defenderRegionId === attackTargetId && !c.isComplete);
        const hasEnemyInTransitToDest = movingUnits.some(
          m => m.toRegion === attackTargetId && areCountriesAtWar(countryId, m.owner, relationships) && !m.pendingCombatId,
        );
        const hasEnemyInTransitFromDest = movingUnits.some(
          m => m.fromRegion === attackTargetId && areCountriesAtWar(countryId, m.owner, relationships) && !m.pendingCombatId,
        );
        if (defenderDivisions.length > 0 || hasActiveCombatAtDest || hasEnemyInTransitToDest || hasEnemyInTransitFromDest) {
          const otherCombatsOnRegion = allKnownCombats.filter(
            c => c.defenderRegionId === attackTargetId && !c.isComplete
          );
          const combatDefenderDivisions = otherCombatsOnRegion.length > 0
            ? getCombatDefenders(newDivisions, otherCombatsOnRegion[0])
            : defenderDivisions;

          const newCombat = createActiveCombat(
            borderRegionId,
            newRegions[borderRegionId]?.name ?? borderRegionId,
            attackTargetId,
            destRegion.name,
            countryId,
            destRegion.owner,
            divsForAttack,
            combatDefenderDivisions,
            dateTime
          );
          pendingCombatId = newCombat.id;
          newCombats.push(newCombat);
          // Defender divisions keep their regionId — they are defending this region.
          // Attacker divisions keep their regionId — they are departing from this region.

          const battleEvent = createGameEvent(
            'combat_victory',
            `Battle for ${destRegion.name} Begins!`,
            `${countryId} forces (${divsForAttack.length} div) advance on ${destRegion.owner} defenders (${defenderDivisions.length} div) at ${destRegion.name}.`,
            dateTime,
            countryId,
            attackTargetId
          );
          newEvents = [...newEvents, battleEvent];
        }
      }

      // Divisions keep their regionId — they are departing from this region.

      newMovements.push({
        id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}-${borderRegionId}-${attackTargetId}`,
        fromRegion: borderRegionId,
        toRegion: attackTargetId,
        divisionIds: divsForAttack.map(d => d.id),
        departureTime: new Date(dateTime),
        arrivalTime,
        owner: countryId,
        ...(pendingCombatId ? { pendingCombatId } : {}),
      });

      targetRegionSet.add(attackTargetId);
      movedRegions.add(borderRegionId);
      divsForAttack.forEach(d => inTransitDivisionIds.add(d.id));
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
    activeCombats: [...allCombats, ...newCombats],
    gameEvents: newEvents,
  };
}
