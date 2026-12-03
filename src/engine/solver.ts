import {
  BuildingType,
  BUILDING_TYPES,
  Coord,
  DeductionHint,
  HintStep,
  HypotheticalPlacement,
  isBuilding,
  isFixedObstacle,
  LevelDefinition,
  PlaceableType,
  PLACEABLE_TYPES,
  TileType
} from './types';
import {
  formatTileName,
  getOrthoNeighbors,
  getSurrounding8Neighbors,
  isRoadTileOnValidPath,
  validateBoard
} from './validator';

export interface DeductionResult {
  solved: boolean;
  steps: DeductionHint[];
  finalDomains: Set<TileType>[][];
  lookaheadCount: number;
}

/**
 * Formats grid coordinates (row, col) as human-friendly 1-based (X, Y) = (col + 1, row + 1).
 */
function xy(r: number, c: number): string {
  return `(${c + 1}, ${r + 1})`;
}

function createInitialDomains(
  level: LevelDefinition,
  currentGrid?: TileType[][],
  playerMarks?: boolean[][],
  playerBuildingMarks?: boolean[][]
): Set<TileType>[][] {
  const size = level.size;
  const activePlaceables = PLACEABLE_TYPES.filter(
    (t) => (level.inventory[t] ?? 0) > 0
  );

  return Array.from({ length: size }, (_, r) =>
    Array.from({ length: size }, (_, c) => {
      const initTile = level.initialGrid[r][c];
      if (isFixedObstacle(initTile)) {
        return new Set<TileType>([initTile]);
      }
      if (currentGrid && currentGrid[r][c] !== 'empty') {
        return new Set<TileType>([currentGrid[r][c]]);
      }
      if (playerBuildingMarks && playerBuildingMarks[r][c]) {
        // Player marked this cell as a generic Building!
        // It cannot be empty grass or road:
        const buildingsOnly = activePlaceables.filter((t) => isBuilding(t));
        return new Set<TileType>(buildingsOnly);
      }
      if (playerMarks && playerMarks[r][c]) {
        // Player marked this cell as clear ground (Grass).
        // No buildings can be placed here! Roads can still pass through if road inventory > 0.
        const nonBuildings: TileType[] = ['empty'];
        if (level.inventory.road > 0) nonBuildings.push('road');
        return new Set<TileType>(nonBuildings);
      }
      return new Set<TileType>(['empty', ...activePlaceables]);
    })
  );
}

function getLockedTile(domain: Set<TileType>): TileType | null {
  if (domain.size === 1) {
    return domain.values().next().value!;
  }
  return null;
}

function canBeAnyBuilding(domain: Set<TileType>): boolean {
  for (const b of BUILDING_TYPES) {
    if (domain.has(b)) return true;
  }
  return false;
}

function mustBeBuilding(domain: Set<TileType>): boolean {
  if (domain.size === 0) return false;
  for (const t of domain) {
    if (!isBuilding(t)) return false;
  }
  return true;
}

function removeBuildingsFromDomain(domain: Set<TileType>): boolean {
  let changed = false;
  for (const b of BUILDING_TYPES) {
    if (domain.delete(b)) changed = true;
  }
  return changed;
}

function canBeRoadEndpointOrRoad(domain: Set<TileType>): boolean {
  return (
    domain.has('road') ||
    domain.has('town_hall') ||
    domain.has('woodcutter') ||
    domain.has('farm')
  );
}

export interface ContradictionWaveStep {
  message: string;
  placements: HypotheticalPlacement[];
  focusCells?: Coord[];
  highlightLine?: { axis: 'row' | 'col'; index: number };
  affectedRows: number[];
  affectedCols: number[];
}

export interface ContradictionDetails {
  summary: string;
  waveCount: number;
  walkthroughSteps: ContradictionWaveStep[];
  contradictionMessage: string;
  contradictionCells?: Coord[];
  contradictionLine?: { axis: 'row' | 'col'; index: number };
}

export type EliminationReason =
  | { type: 'PLAYER_MARKED_EMPTY' }
  | { type: 'PLAYER_MARKED_BUILDING' }
  | { type: 'NO_ADJACENT_TREE' }
  | { type: 'NO_ADJACENT_HOUSE'; buildingType: 'woodcutter' | 'farm' }
  | { type: 'NO_ADJACENT_FARM' }
  | { type: 'NO_ADJACENT_WINDMILL' }
  | { type: 'NO_ADJACENT_PARTNER'; buildingType: 'house' }
  | {
      type: 'LINE_LIMIT_EXCEEDED';
      axis: 'row' | 'col';
      index: number;
      limit: number;
      forcedPartnerType: BuildingType;
      partnerCoords?: Coord[];
    }
  | {
      type: 'TOWN_HALL_PERIMETER_OBSTACLE';
      obstacleCoord: Coord;
      obstacleType: TileType;
    }
  | {
      type: 'IN_TOWN_HALL_PERIMETER';
      townHallCoord: Coord;
    }
  | {
      type: 'NO_ROAD_EXIT';
      buildingType: BuildingType;
    }
  | {
      type: 'TOWN_HALL_OVERFILLS_LINE';
      axis: 'row' | 'col';
      index: number;
      limit: number;
      explanation?: string;
      causalCoords?: Coord[];
    }
  | { type: 'LINE_CLUE_ZERO'; axis: 'row' | 'col'; index: number }
  | {
      type: 'LINE_QUOTA_SATISFIED';
      axis: 'row' | 'col';
      index: number;
      quota: number;
      placedDesc?: string[];
    }
  | {
      type: 'ONE_PER_LINE_RULE';
      axis: 'row' | 'col';
      index: number;
      existingCoord: Coord;
      buildingType: BuildingType;
    }
  | {
      type: 'NO_TOUCHING_SAME_BUILDING';
      existingCoord: Coord;
      buildingType: BuildingType;
    }
  | {
      type: 'POINTING_LINE';
      axis: 'row' | 'col';
      index: number;
      buildingType: BuildingType;
      spotsLabel: string;
      spotCoords?: Coord[];
      sourceCoord: Coord;
      sourceType: TileType;
    }
  | {
      type: 'PARTNER_FORCED';
      sourceCoord: Coord;
      sourceType: TileType;
      allowedTypes: BuildingType[];
    }
  | {
      type: 'BUILDING_PARTNER_REQUIRED';
      sourceCoord: Coord;
    }
  | {
      type: 'INVENTORY_EXHAUSTED';
      tileType: PlaceableType;
      count: number;
    }
  | {
      type: 'TOO_FAR_FROM_TOWN_HALL';
      maxRoads: number;
      townHallCoord?: Coord;
    }
  | { type: 'DEAD_END_ROAD' }
  | { type: 'NOT_ON_ROAD_PATH' }
  | {
      type: 'LINE_MUST_BE_FILLED';
      axis: 'row' | 'col';
      index: number;
      needed: number;
      spotText: string;
      discText: string;
    }
  | {
      type: 'CONTRADICTION';
      contradiction: string;
      details?: ContradictionDetails;
    };

function plural(n: number, singular: string, pluralForm?: string): string {
  return `${n} ${n === 1 ? singular : (pluralForm ?? `${singular}s`)}`;
}

function joinNames(names: string[], conj: 'or' | 'and' = 'or'): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} ${conj} ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, ${conj} ${names[names.length - 1]}`;
}

function formatBuildingList(
  buildings: BuildingType[],
  conj: 'or' | 'and' = 'or'
): string {
  return joinNames(buildings.map(formatTileName), conj);
}

function isBuildingExhaustedInTray(
  b: BuildingType,
  reason: EliminationReason | string | undefined,
  remainingInTray?: Partial<Record<BuildingType, number>>
): boolean {
  if (remainingInTray && (remainingInTray[b] ?? 0) <= 0) return true;
  if (
    reason &&
    typeof reason !== 'string' &&
    reason.type === 'INVENTORY_EXHAUSTED'
  ) {
    return true;
  }
  return false;
}

export function formatEliminationReason(
  r: number,
  c: number,
  tile: TileType,
  reason: EliminationReason | string
): string {
  if (typeof reason === 'string') return reason;
  switch (reason.type) {
    case 'PLAYER_MARKED_EMPTY':
      return 'marked as clear ground';
    case 'PLAYER_MARKED_BUILDING':
      return 'marked as Building';
    case 'NO_ADJACENT_TREE':
      return 'no adjacent Tree';
    case 'NO_ADJACENT_HOUSE':
      return 'no room for a House nearby';
    case 'NO_ADJACENT_FARM':
      return 'no adjacent Farm';
    case 'NO_ADJACENT_WINDMILL':
      return 'no adjacent Windmill';
    case 'NO_ADJACENT_PARTNER':
      return 'no adjacent Woodcutter or Farm';
    case 'LINE_LIMIT_EXCEEDED': {
      const lineName =
        reason.axis === 'row' ? `Row ${reason.index + 1}` : `Column ${reason.index + 1}`;
      const partnerName =
        reason.forcedPartnerType === 'house'
          ? 'House'
          : reason.forcedPartnerType === 'windmill'
            ? 'Windmill'
            : tile === 'windmill'
              ? 'Farm'
              : 'Woodcutter or Farm';
      return `its ${partnerName} would also be in ${lineName} (limit ${reason.limit})`;
    }
    case 'TOWN_HALL_PERIMETER_OBSTACLE':
      return `perimeter blocked by ${formatTileName(reason.obstacleType)} at ${xy(reason.obstacleCoord.r, reason.obstacleCoord.c)}`;
    case 'IN_TOWN_HALL_PERIMETER':
      return `too close to Town Hall at ${xy(reason.townHallCoord.r, reason.townHallCoord.c)}`;
    case 'NO_ROAD_EXIT':
      return 'no open exit for a Road';
    case 'TOWN_HALL_OVERFILLS_LINE': {
      if (reason.explanation) {
        return reason.explanation;
      }
      const lineName =
        reason.axis === 'row' ? `Row ${reason.index + 1}` : `Column ${reason.index + 1}`;
      return `would overfill ${lineName} (limit ${reason.limit})`;
    }
    case 'LINE_CLUE_ZERO': {
      const lineName =
        reason.axis === 'row' ? `Row ${reason.index + 1}` : `Column ${reason.index + 1}`;
      return `${lineName} needs 0 buildings`;
    }
    case 'LINE_QUOTA_SATISFIED': {
      const lineName =
        reason.axis === 'row' ? `Row ${reason.index + 1}` : `Column ${reason.index + 1}`;
      return `${lineName} already has ${reason.quota === 1 ? 'its 1 building' : `all ${reason.quota} buildings`}`;
    }
    case 'ONE_PER_LINE_RULE': {
      const lineName =
        reason.axis === 'row' ? `Row ${reason.index + 1}` : `Column ${reason.index + 1}`;
      return `${lineName} already has a ${formatTileName(reason.buildingType)}`;
    }
    case 'NO_TOUCHING_SAME_BUILDING':
      return `touches another ${formatTileName(reason.buildingType)}`;
    case 'POINTING_LINE': {
      const lineName =
        reason.axis === 'row' ? `Row ${reason.index + 1}` : `Column ${reason.index + 1}`;
      return `${lineName}'s ${formatTileName(reason.buildingType)} must sit next to the ${formatTileName(reason.sourceType)} at ${xy(reason.sourceCoord.r, reason.sourceCoord.c)}`;
    }
    case 'PARTNER_FORCED':
      return `must be a ${reason.allowedTypes.map(formatTileName).join(' or ')} for the ${formatTileName(reason.sourceType)} at ${xy(reason.sourceCoord.r, reason.sourceCoord.c)}`;
    case 'BUILDING_PARTNER_REQUIRED':
      return `must hold a partner for the building at ${xy(reason.sourceCoord.r, reason.sourceCoord.c)}`;
    case 'INVENTORY_EXHAUSTED':
      return `no ${formatTileName(reason.tileType)} left`;
    case 'TOO_FAR_FROM_TOWN_HALL':
      return `too far from Town Hall (${plural(reason.maxRoads, 'Road')} max)`;
    case 'DEAD_END_ROAD':
      return 'would be a dead-end Road';
    case 'NOT_ON_ROAD_PATH':
      return 'not on the Road path to Town Hall';
    case 'LINE_MUST_BE_FILLED': {
      const lineName =
        reason.axis === 'row' ? `Row ${reason.index + 1}` : `Column ${reason.index + 1}`;
      return `${lineName} needs ${plural(reason.needed, 'building')}, and ${reason.spotText}${reason.discText}`;
    }
    case 'CONTRADICTION':
      return reason.contradiction;
  }
}

export function formatDisqualifiedCellReason(
  r: number,
  c: number,
  reasons: Partial<Record<TileType, EliminationReason | string>>,
  level: LevelDefinition,
  remainingInTray?: Partial<Record<BuildingType, number>>
): string {
  if (level.rowClues[r] === 0) return `Row ${r + 1} needs 0 buildings`;
  if (level.colClues[c] === 0) return `Column ${c + 1} needs 0 buildings`;

  const activeBuildings = BUILDING_TYPES.filter(
    (b) =>
      (level.inventory[b] ?? 0) > 0 &&
      !isBuildingExhaustedInTray(b, reasons[b], remainingInTray)
  );
  const activeReasons = activeBuildings
    .map((b) => reasons[b])
    .filter((reason): reason is EliminationReason | string => Boolean(reason));

  const first = activeReasons[0];
  if (first && typeof first !== 'string') {
    if (first.type === 'LINE_CLUE_ZERO' || first.type === 'LINE_QUOTA_SATISFIED') {
      const allSame = activeReasons.every(
        (ar) =>
          typeof ar !== 'string' &&
          ar.type === first.type &&
          (ar as any).axis === (first as any).axis &&
          (ar as any).index === (first as any).index
      );
      if (allSame) {
        return formatEliminationReason(r, c, 'house', first);
      }
    }
  }

  const items: string[] = [];
  for (const b of activeBuildings) {
    const rObj = reasons[b];
    if (rObj) {
      items.push(`not ${formatTileName(b)}: ${formatEliminationReason(r, c, b, rObj)}`);
    }
  }

  if (items.length > 0) return items.join(', ');

  const allRecorded = Object.entries(reasons)
    .filter(
      ([t, reason]) =>
        isBuilding(t as TileType) &&
        !isBuildingExhaustedInTray(t as BuildingType, reason, remainingInTray)
    )
    .map(
      ([t, reason]) =>
        `not ${formatTileName(t as TileType)}: ${formatEliminationReason(r, c, t as TileType, reason!)}`
    );

  return allRecorded.length > 0 ? allRecorded.join(', ') : 'no building can fit here';
}

export function summarizeCellNonBuildingReason(
  r: number,
  c: number,
  reasons: Partial<Record<TileType, EliminationReason | string>>,
  level: LevelDefinition
): string {
  if (level.rowClues[r] === 0) return `Row ${r + 1} needs 0 buildings`;
  if (level.colClues[c] === 0) return `Column ${c + 1} needs 0 buildings`;

  const houseReason = reasons['house'];
  if (
    houseReason &&
    typeof houseReason !== 'string' &&
    houseReason.type === 'LINE_QUOTA_SATISFIED'
  ) {
    return formatEliminationReason(r, c, 'house', houseReason);
  }

  const parts: string[] = [];
  for (const b of BUILDING_TYPES) {
    const rObj = reasons[b];
    if (rObj && !isBuildingExhaustedInTray(b, rObj)) {
      const str = formatEliminationReason(r, c, b, rObj);
      if (!parts.includes(str)) {
        parts.push(str);
      }
    }
  }

  if (parts.length > 0) {
    return parts.join(', ');
  }

  return 'no building can fit here';
}

export function getDetailedCellDisqualificationPoints(
  r: number,
  c: number,
  reasons: Partial<Record<TileType, EliminationReason | string>>,
  level: LevelDefinition,
  remainingInTray?: Partial<Record<BuildingType, number>>
): string[] {
  const points: string[] = [];
  const activeBuildings = BUILDING_TYPES.filter(
    (b) =>
      (level.inventory[b] ?? 0) > 0 &&
      !isBuildingExhaustedInTray(b, reasons[b], remainingInTray)
  );

  for (const b of activeBuildings) {
    const rawReason = reasons[b];
    if (b === 'woodcutter') {
      const text = rawReason
        ? formatEliminationReason(r, c, 'woodcutter', rawReason)
        : 'no adjacent Tree';
      points.push(`Woodcutter: ${text}`);
    } else if (b === 'town_hall') {
      const text = rawReason
        ? formatEliminationReason(r, c, 'town_hall', rawReason)
        : 'perimeter blocked';
      points.push(`Town Hall: ${text}`);
    } else if (b === 'house') {
      const text = rawReason
        ? formatEliminationReason(r, c, 'house', rawReason)
        : 'no adjacent Woodcutter or Farm';
      points.push(`House: ${text}`);
    } else if (b === 'farm') {
      const text = rawReason
        ? formatEliminationReason(r, c, 'farm', rawReason)
        : 'no room for a House nearby';
      points.push(`Farm: ${text}`);
    } else if (b === 'windmill') {
      const text = rawReason
        ? formatEliminationReason(r, c, 'windmill', rawReason)
        : 'no adjacent Farm';
      points.push(`Windmill: ${text}`);
    }
  }

  return points;
}

/**
 * Builds a single visual-first elimination slide for one tile (or a grouped set of buildings
 * eliminated at (r, c) for the same reason). Automatically attaches rejected ghost sprites,
 * red conflict outlines, conflicting existing tiles, and 3x3 Town Hall perimeter shading.
 */
function buildVisualEliminationStep(
  r: number,
  c: number,
  tiles: PlaceableType[],
  reason: EliminationReason | string | undefined,
  title: string,
  extraFocus?: Coord[],
  customReasonText?: string
): HintStep {
  const isSingle = tiles.length === 1;
  const singleTile = isSingle ? tiles[0] : null;
  const reasonText =
    customReasonText ??
    (reason ? formatEliminationReason(r, c, singleTile ?? 'house', reason) : undefined);

  const subjectLabel = isSingle
    ? `a ${formatTileName(singleTile!)}`
    : `a ${joinNames(tiles.map(formatTileName), 'or')}`;

  const message = reasonText
    ? `${xy(r, c)} can't be ${subjectLabel} — ${reasonText}.`
    : `${xy(r, c)} can't be ${subjectLabel}.`;

  const step: HintStep = {
    title,
    message,
    discardedCells: [{ r, c }]
  };

  const focusList: Coord[] = extraFocus ? [...extraFocus] : [];
  const conflictList: Coord[] = [];
  const hypotheticals: HypotheticalPlacement[] = [];

  if (singleTile) {
    hypotheticals.push({ r, c, tileType: singleTile, style: 'rejected' });
  }

  if (reason && typeof reason !== 'string') {
    switch (reason.type) {
      case 'ONE_PER_LINE_RULE':
        step.highlightLine = {
          axis: reason.axis,
          index: reason.index,
          tone: 'conflict'
        };
        conflictList.push(reason.existingCoord);
        break;
      case 'NO_TOUCHING_SAME_BUILDING':
        conflictList.push(reason.existingCoord);
        break;
      case 'TOWN_HALL_PERIMETER_OBSTACLE':
        step.perimeterCenter = { r, c };
        conflictList.push(reason.obstacleCoord);
        break;
      case 'IN_TOWN_HALL_PERIMETER':
        step.perimeterCenter = reason.townHallCoord;
        conflictList.push(reason.townHallCoord);
        break;
      case 'LINE_LIMIT_EXCEEDED':
        step.highlightLine = {
          axis: reason.axis,
          index: reason.index,
          tone: 'conflict'
        };
        if (reason.partnerCoords && reason.partnerCoords.length > 0) {
          if (isSingle && reason.partnerCoords.length === 1) {
            const pCoord = reason.partnerCoords[0];
            const partnerPreview: TileType | 'building' =
              singleTile === 'house' ? 'building' : reason.forcedPartnerType;
            hypotheticals.push({
              r: pCoord.r,
              c: pCoord.c,
              tileType: partnerPreview,
              style: 'rejected'
            });
            step.candidateCells = [pCoord];
          } else {
            step.candidateCells = reason.partnerCoords;
          }
        }
        break;
      case 'POINTING_LINE':
        step.highlightLine = {
          axis: reason.axis,
          index: reason.index,
          tone: 'conflict'
        };
        if (
          !focusList.some(
            (f) => f.r === reason.sourceCoord.r && f.c === reason.sourceCoord.c
          )
        ) {
          focusList.push(reason.sourceCoord);
        }
        if (reason.spotCoords && reason.spotCoords.length > 0) {
          step.candidateCells = reason.spotCoords;
        }
        break;
      case 'TOO_FAR_FROM_TOWN_HALL':
        if (
          reason.townHallCoord &&
          !focusList.some(
            (f) =>
              f.r === reason.townHallCoord!.r && f.c === reason.townHallCoord!.c
          )
        ) {
          focusList.push(reason.townHallCoord);
        }
        break;
      case 'LINE_CLUE_ZERO':
      case 'LINE_QUOTA_SATISFIED':
        step.highlightLine = {
          axis: reason.axis,
          index: reason.index,
          tone: 'conflict'
        };
        break;
      default:
        break;
    }
  }

  if (focusList.length > 0) {
    step.focusCells = focusList;
  }
  if (conflictList.length > 0) {
    step.conflictCells = conflictList;
  }
  if (hypotheticals.length > 0) {
    step.hypotheticalPlacements = hypotheticals;
  }

  return step;
}

interface EliminationGroup {
  key: string;
  buildings: BuildingType[];
  representativeReason: EliminationReason | string | undefined;
  customReasonText?: string;
}

function getEliminationGroupMeta(
  r: number,
  c: number,
  b: BuildingType,
  reason: EliminationReason | string | undefined
): { key: string; reasonObj: EliminationReason | string | undefined } {
  if (!reason) {
    return { key: `FALLBACK:${b}`, reasonObj: undefined };
  }
  if (typeof reason === 'string') {
    return { key: `STR:${reason}`, reasonObj: reason };
  }
  switch (reason.type) {
    case 'NO_ADJACENT_HOUSE':
    case 'NO_ADJACENT_PARTNER':
    case 'NO_ADJACENT_FARM':
    case 'NO_ADJACENT_WINDMILL':
      return { key: 'NO_ADJACENT_PARTNER_GROUP', reasonObj: reason };
    case 'LINE_LIMIT_EXCEEDED':
      return {
        key: `LINE_LIMIT_EXCEEDED:${reason.axis}:${reason.index}:${reason.limit}`,
        reasonObj: reason
      };
    case 'IN_TOWN_HALL_PERIMETER':
      return {
        key: `IN_TOWN_HALL_PERIMETER:${reason.townHallCoord.r},${reason.townHallCoord.c}`,
        reasonObj: reason
      };
    case 'NO_ROAD_EXIT':
      return { key: 'NO_ROAD_EXIT', reasonObj: reason };
    case 'TOO_FAR_FROM_TOWN_HALL':
      return {
        key: `TOO_FAR_FROM_TOWN_HALL:${reason.maxRoads}`,
        reasonObj: reason
      };
    case 'LINE_CLUE_ZERO':
      return {
        key: `LINE_CLUE_ZERO:${reason.axis}:${reason.index}`,
        reasonObj: reason
      };
    case 'LINE_QUOTA_SATISFIED':
      return {
        key: `LINE_QUOTA_SATISFIED:${reason.axis}:${reason.index}`,
        reasonObj: reason
      };
    default:
      return {
        key: `SINGLE:${b}:${reason.type}:${formatEliminationReason(r, c, b, reason)}`,
        reasonObj: reason
      };
  }
}

/**
 * Groups multiple eliminated building types at (r, c) that share the same logical reason
 * into concise, visual HintSteps. Automatically skips buildings with 0 remaining in the tray.
 */
function buildGroupedEliminationSteps(
  r: number,
  c: number,
  candidateBuildings: BuildingType[],
  reasons: Partial<Record<TileType, EliminationReason | string>>,
  title: string,
  remainingInTray?: Partial<Record<BuildingType, number>>,
  extraFocus?: Coord[]
): HintStep[] {
  const directGroups = new Map<string, EliminationGroup>();
  const contradictionBuildings: Array<{
    building: BuildingType;
    reason: Extract<EliminationReason, { type: 'CONTRADICTION' }>;
  }> = [];

  for (const b of candidateBuildings) {
    const rawReason = reasons[b];
    if (isBuildingExhaustedInTray(b, rawReason, remainingInTray)) {
      continue;
    }
    if (
      rawReason &&
      typeof rawReason !== 'string' &&
      rawReason.type === 'CONTRADICTION'
    ) {
      contradictionBuildings.push({ building: b, reason: rawReason });
      continue;
    }

    const { key, reasonObj } = getEliminationGroupMeta(r, c, b, rawReason);
    const existing = directGroups.get(key);
    if (existing) {
      existing.buildings.push(b);
    } else {
      directGroups.set(key, {
        key,
        buildings: [b],
        representativeReason: reasonObj
      });
    }
  }

  const slides: HintStep[] = [];

  for (const group of directGroups.values()) {
    let customReasonText: string | undefined = undefined;
    if (group.key === 'NO_ADJACENT_PARTNER_GROUP') {
      const typesInGroup = new Set(
        group.buildings
          .map((b) => reasons[b])
          .filter((ro): ro is EliminationReason => Boolean(ro && typeof ro !== 'string'))
          .map((ro) => ro.type)
      );
      if (typesInGroup.size === 1) {
        const onlyType = typesInGroup.values().next().value!;
        if (onlyType === 'NO_ADJACENT_HOUSE') {
          customReasonText = 'no room for a House nearby';
        } else if (onlyType === 'NO_ADJACENT_PARTNER') {
          customReasonText = 'no adjacent Woodcutter or Farm';
        } else if (onlyType === 'NO_ADJACENT_FARM') {
          customReasonText = 'no adjacent Farm';
        } else if (onlyType === 'NO_ADJACENT_WINDMILL') {
          customReasonText = 'no adjacent Windmill';
        }
      } else {
        customReasonText = 'no adjacent spot for a partner building';
      }
    } else if (
      group.buildings.length > 1 &&
      group.representativeReason &&
      typeof group.representativeReason !== 'string' &&
      group.representativeReason.type === 'LINE_LIMIT_EXCEEDED'
    ) {
      const lr = group.representativeReason;
      const lineName = lr.axis === 'row' ? `Row ${lr.index + 1}` : `Column ${lr.index + 1}`;
      const partnerTypes = new Set(
        group.buildings
          .map((b) => reasons[b])
          .filter(
            (ro): ro is Extract<EliminationReason, { type: 'LINE_LIMIT_EXCEEDED' }> =>
              Boolean(ro && typeof ro !== 'string' && ro.type === 'LINE_LIMIT_EXCEEDED')
          )
          .map((ro) => ro.forcedPartnerType)
      );
      const partnerLabel =
        partnerTypes.size === 1 && partnerTypes.has('house')
          ? 'their House'
          : 'their partner';
      customReasonText = `${partnerLabel} would also be in ${lineName} (limit ${lr.limit})`;
    }

    slides.push(
      buildVisualEliminationStep(
        r,
        c,
        group.buildings,
        group.representativeReason,
        title,
        extraFocus,
        customReasonText
      )
    );
  }

  for (const cb of contradictionBuildings) {
    if (cb.reason.details) {
      slides.push(
        ...buildContradictionWalkthroughSlides(
          r,
          c,
          cb.building,
          cb.reason.details,
          `What If ${formatTileName(cb.building)}?`
        )
      );
    } else {
      const rawText = cb.reason.contradiction;
      const parts = rawText
        .split(/(?<=\.)\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const highlightCells: Coord[] = [{ r, c }];
      for (const m of rawText.matchAll(/\((\d+),\s*(\d+)\)/g)) {
        const pt = { r: parseInt(m[2], 10) - 1, c: parseInt(m[1], 10) - 1 };
        if (!highlightCells.some((h) => h.r === pt.r && h.c === pt.c)) {
          highlightCells.push(pt);
        }
      }
      if (parts.length > 1) {
        parts.forEach((part, idx) => {
          const isFirst = idx === 0;
          const isLast = idx === parts.length - 1;
          slides.push({
            title: `What If ${formatTileName(cb.building)}?`,
            message: isFirst
              ? `${formatTileName(cb.building)} at ${xy(r, c)} would ${part}`
              : part,
            focusCells: [{ r, c }],
            candidateCells: highlightCells,
            discardedCells: isLast ? [{ r, c }] : undefined,
            hypotheticalPlacements: [
              {
                r,
                c,
                tileType: cb.building,
                style: isLast ? 'rejected' : 'whatif'
              }
            ]
          });
        });
      } else {
        slides.push({
          title: `What If ${formatTileName(cb.building)}?`,
          message: `${formatTileName(cb.building)} at ${xy(r, c)} would ${rawText}`,
          focusCells: [{ r, c }],
          candidateCells: highlightCells.length > 1 ? highlightCells : undefined,
          discardedCells: [{ r, c }],
          hypotheticalPlacements: [{ r, c, tileType: cb.building, style: 'rejected' }]
        });
      }
    }
  }

  return slides;
}

export function buildContradictionWalkthroughSlides(
  r: number,
  c: number,
  candidate: TileType,
  details: ContradictionDetails,
  baseTitle: string
): HintStep[] {
  const slides: HintStep[] = [];
  const activeMap = new Map<string, HypotheticalPlacement>();

  const setPlacement = (p: HypotheticalPlacement) => {
    activeMap.set(`${p.r},${p.c}`, p);
  };
  const currentList = () => Array.from(activeMap.values());

  setPlacement({ r, c, tileType: candidate, style: 'whatif' });

  // 1. "Suppose..." slide
  slides.push({
    title: `${baseTitle} — What If?`,
    message:
      candidate === 'empty'
        ? `Suppose ${xy(r, c)} were left empty...`
        : `Suppose we placed a ${formatTileName(candidate)} at ${xy(r, c)}...`,
    focusCells: [{ r, c }],
    hypotheticalPlacements: currentList()
  });

  // 2. Intermediate forced wave slides (1–2 steps)
  for (const wStep of details.walkthroughSteps) {
    for (const p of wStep.placements) {
      setPlacement({ ...p, style: 'whatif' });
    }
    slides.push({
      title: `${baseTitle} — Consequence`,
      message: wStep.message,
      focusCells: wStep.focusCells ?? [{ r, c }],
      highlightLine: wStep.highlightLine,
      hypotheticalPlacements: currentList()
    });
  }

  // 3. Contradiction slide
  slides.push({
    title: `${baseTitle} — Contradiction!`,
    message: `${details.contradictionMessage} So ${xy(r, c)} can't be ${
      candidate === 'empty' ? 'empty' : `a ${formatTileName(candidate)}`
    }.`,
    focusCells: [{ r, c }],
    discardedCells:
      details.contradictionCells && details.contradictionCells.length > 0
        ? details.contradictionCells
        : [{ r, c }],
    highlightLine: details.contradictionLine
      ? { ...details.contradictionLine, tone: 'conflict' }
      : undefined,
    hypotheticalPlacements: currentList()
  });

  return slides;
}

export function buildCannotHoldBuildingWalkthroughSteps(
  r: number,
  c: number,
  reasons: Partial<Record<TileType, EliminationReason | string>>,
  level: LevelDefinition,
  ruleName: string,
  remainingInTray?: Partial<Record<BuildingType, number>>
): HintStep[] {
  const activeBuildings = BUILDING_TYPES.filter(
    (b) => (level.inventory[b] ?? 0) > 0
  );

  const elimSlides = buildGroupedEliminationSteps(
    r,
    c,
    activeBuildings,
    reasons,
    ruleName,
    remainingInTray
  );

  // If every active building failed due to a single row/col rule, collapse to 1 slide!
  if (elimSlides.length === 1 && elimSlides[0].highlightLine) {
    const onlySlide = elimSlides[0];
    const r0 = reasons[activeBuildings[0]];
    if (
      r0 &&
      typeof r0 !== 'string' &&
      (r0.type === 'LINE_CLUE_ZERO' || r0.type === 'LINE_QUOTA_SATISFIED')
    ) {
      return [
        {
          title: ruleName,
          message: `${formatEliminationReason(r, c, 'house', r0)} — mark ${xy(r, c)} as clear ground.`,
          highlightLine: onlySlide.highlightLine,
          targetCell: { r, c }
        }
      ];
    }
  }

  if (elimSlides.length === 0) {
    return [
      {
        title: ruleName,
        message: `All buildings are already placed — mark ${xy(r, c)} as clear ground.`,
        targetCell: { r, c }
      }
    ];
  }

  return [
    ...elimSlides,
    {
      title: 'Mark Clear Ground',
      message: `No building fits at ${xy(r, c)} — mark it as clear ground.`,
      targetCell: { r, c },
      hypotheticalPlacements: []
    }
  ];
}

function buildPartnerForceSteps(
  sourceCoord: Coord,
  target: Coord,
  partnerType: PlaceableType,
  title: string,
  premiseMessage: string,
  singleSpotMessage: string,
  finalMessage: string,
  otherEmpty: Coord[],
  cellElimReasons: Record<string, Partial<Record<TileType, EliminationReason>>>
): HintStep[] {
  const targetPreview: HypotheticalPlacement[] = [
    { r: target.r, c: target.c, tileType: partnerType, style: 'target' }
  ];

  // Trivial case: all other neighbors are visibly occupied/obstacles/marked -> 1 crisp slide!
  if (otherEmpty.length === 0) {
    return [
      {
        title,
        message: singleSpotMessage,
        focusCells: [sourceCoord],
        targetCell: target,
        hypotheticalPlacements: targetPreview
      }
    ];
  }

  const steps: HintStep[] = [
    {
      title,
      message: premiseMessage,
      focusCells: [sourceCoord],
      candidateCells: [target, ...otherEmpty]
    }
  ];

  for (const n of otherEmpty) {
    const reasonObj =
      cellElimReasons[`${n.r},${n.c}`]?.[partnerType] ??
      cellElimReasons[`${n.r},${n.c}`]?.['empty'];
    steps.push(
      buildVisualEliminationStep(
        n.r,
        n.c,
        [partnerType],
        reasonObj,
        title,
        [sourceCoord]
      )
    );
  }

  steps.push({
    title,
    message: finalMessage,
    focusCells: [sourceCoord],
    targetCell: target,
    hypotheticalPlacements: targetPreview
  });

  return steps;
}

function shortestPossibleRoadDistance(
  domains: Set<TileType>[][],
  sr: number,
  sc: number,
  tr: number,
  tc: number,
  forbiddenCell?: Coord
): number {
  const size = domains.length;
  const dist = Array.from({ length: size }, () => Array(size).fill(Infinity));
  const queue: Coord[] = [];

  for (const n of getOrthoNeighbors(size, sr, sc)) {
    if (forbiddenCell && n.r === forbiddenCell.r && n.c === forbiddenCell.c) {
      continue;
    }
    if (domains[n.r][n.c].has('road')) {
      dist[n.r][n.c] = 1;
      queue.push(n);
    }
  }

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const d = dist[curr.r][curr.c];

    for (const n of getOrthoNeighbors(size, curr.r, curr.c)) {
      if (n.r === tr && n.c === tc) {
        return d;
      }
      if (forbiddenCell && n.r === forbiddenCell.r && n.c === forbiddenCell.c) {
        continue;
      }
      if (domains[n.r][n.c].has('road') && dist[n.r][n.c] === Infinity) {
        dist[n.r][n.c] = d + 1;
        queue.push(n);
      }
    }
  }

  return Infinity;
}

/**
 * Fast connected-road-subgraph enumerator (Redelmeier-style) from Town Hall.
 */
export function findValidRoadNetworksForBuildings(
  baseGrid: TileType[][],
  targetRoads: number,
  maxFound = 2
): Coord[][] {
  const size = baseGrid.length;
  const results: Coord[][] = [];
  if (targetRoads === 0) return [[]];

  let th: Coord | null = null;
  const requiredTerminals: Coord[] = [];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const t = baseGrid[r][c];
      if (t === 'town_hall') th = { r, c };
      else if (t === 'woodcutter' || t === 'farm') {
        requiredTerminals.push({ r, c });
      }
    }
  }

  if (!th || requiredTerminals.length === 0) return [];

  for (const term of [th, ...requiredTerminals]) {
    if (
      !getOrthoNeighbors(size, term.r, term.c).some(
        (n) => baseGrid[n.r][n.c] === 'empty' || baseGrid[n.r][n.c] === 'road'
      )
    ) {
      return [];
    }
  }

  const grid = baseGrid.map((r) => [...r]);
  const initialFrontier = getOrthoNeighbors(size, th.r, th.c).filter(
    (n) => grid[n.r][n.c] === 'empty'
  );

  function recurse(chosen: Coord[], untried: Coord[], forbidden: Set<string>) {
    if (results.length >= maxFound) return;

    if (chosen.length === targetRoads) {
      for (const term of requiredTerminals) {
        const connected = getOrthoNeighbors(size, term.r, term.c).some(
          (n) => grid[n.r][n.c] === 'road'
        );
        if (!connected) return;
      }
      for (const rc of chosen) {
        if (!isRoadTileOnValidPath(grid, rc.r, rc.c)) return;
      }
      results.push(chosen.map((c) => ({ ...c })));
      return;
    }

    const remBudget = targetRoads - chosen.length;
    for (const term of requiredTerminals) {
      let minStepsNeeded = Infinity;
      for (const n of getOrthoNeighbors(size, term.r, term.c)) {
        if (grid[n.r][n.c] === 'road') {
          minStepsNeeded = 0;
          break;
        }
        if (grid[n.r][n.c] === 'empty') {
          if (chosen.length === 0) {
            for (const f of initialFrontier) {
              const d = Math.abs(n.r - f.r) + Math.abs(n.c - f.c) + 1;
              if (d < minStepsNeeded) minStepsNeeded = d;
            }
          } else {
            for (const ch of chosen) {
              const d = Math.abs(n.r - ch.r) + Math.abs(n.c - ch.c);
              if (d < minStepsNeeded) minStepsNeeded = d;
            }
          }
        }
      }
      if (minStepsNeeded > remBudget) return;
    }

    const localForbidden = new Set(forbidden);
    for (let i = 0; i < untried.length; i++) {
      const nextCell = untried[i];
      const key = `${nextCell.r},${nextCell.c}`;
      localForbidden.add(key);

      grid[nextCell.r][nextCell.c] = 'road';
      const nextChosen = [...chosen, nextCell];

      const nextUntried = untried.slice(i + 1);
      for (const n of getOrthoNeighbors(size, nextCell.r, nextCell.c)) {
        const nKey = `${n.r},${n.c}`;
        if (
          grid[n.r][n.c] === 'empty' &&
          !localForbidden.has(nKey) &&
          !nextUntried.some((u) => u.r === n.r && u.c === n.c)
        ) {
          nextUntried.push(n);
        }
      }

      recurse(nextChosen, nextUntried, localForbidden);
      grid[nextCell.r][nextCell.c] = 'empty';
      if (results.length >= maxFound) return;
    }
  }

  recurse([], initialFrontier, new Set());
  return results;
}

/**
 * Purely deductive human-rule solver (no guessing / no arbitrary trial-and-error).
 * Tracks per-cell elimination reasons so that if a cell is solved by process of elimination,
 * the hint clearly explains BOTH why the cell must be a building AND why all other buildings were ruled out.
 */
export function solveByDeduction(
  level: LevelDefinition,
  startingGrid?: TileType[][],
  playerMarks?: boolean[][],
  playerBuildingMarks?: boolean[][]
): DeductionResult {
  const size = level.size;
  const domains = createInitialDomains(level, startingGrid, playerMarks, playerBuildingMarks);
  const steps: DeductionHint[] = [];
  let lookaheadCount = 0;
  const hasTownHall = level.inventory.town_hall > 0;
  const maxRoads = level.inventory.road;

  // Store concise structured reasons why specific candidates were eliminated at each cell (r, c)
  const cellElimReasons: Record<string, Partial<Record<TileType, EliminationReason>>> = {};
  const recordedDisqualifiedCells = new Set<string>();
  const recordedMarkedBuildingCells = new Set<string>();
  const lookaheadEliminatedCells = new Set<string>();

  const currentBoardGrid: TileType[][] = startingGrid
    ? startingGrid.map((row) => [...row])
    : level.initialGrid.map((row) => [...row]);
  const currentBoardBuildingMarks: boolean[][] = playerBuildingMarks
    ? playerBuildingMarks.map((row) => [...row])
    : Array.from({ length: size }, () => Array(size).fill(false));

  // Track how many of each building remain unplaced in the player's tray on the starting board
  const remainingInTray: Record<BuildingType, number> = {
    house: level.inventory.house ?? 0,
    woodcutter: level.inventory.woodcutter ?? 0,
    farm: level.inventory.farm ?? 0,
    windmill: level.inventory.windmill ?? 0,
    town_hall: level.inventory.town_hall ?? 0
  };
  if (startingGrid) {
    for (let rr = 0; rr < size; rr++) {
      for (let cc = 0; cc < size; cc++) {
        const t = startingGrid[rr][cc];
        if (isBuilding(t)) {
          remainingInTray[t] = Math.max(0, remainingInTray[t] - 1);
        }
      }
    }
  }

  /**
   * Filters orthogonal neighbors to only non-obvious open candidates that actually need explaining.
   * - For buildings: skips fixed obstacles, placed tiles, AND player-marked grass (visually clear).
   * - For roads: skips fixed obstacles, placed tiles, AND player-marked building foundations
   *   (grass does NOT block roads, so grass cells are never filtered out for roads!).
   */
  const getExplainableOtherNeighbors = (
    centerR: number,
    centerC: number,
    chosenNeighbor: Coord,
    targetType: TileType
  ): Coord[] => {
    const isRoadTarget = targetType === 'road';
    return getOrthoNeighbors(size, centerR, centerC).filter((n) => {
      if (n.r === chosenNeighbor.r && n.c === chosenNeighbor.c) return false;
      if (isFixedObstacle(level.initialGrid[n.r][n.c])) return false;
      if (startingGrid && startingGrid[n.r][n.c] !== 'empty') return false;
      if (!isRoadTarget && playerMarks?.[n.r]?.[n.c]) return false;
      if (isRoadTarget && playerBuildingMarks?.[n.r]?.[n.c]) return false;
      return true;
    });
  };

  const recordElimReason = (
    r: number,
    c: number,
    eliminatedType: TileType,
    reason: EliminationReason
  ) => {
    const key = `${r},${c}`;
    if (!cellElimReasons[key]) cellElimReasons[key] = {};
    if (!cellElimReasons[key][eliminatedType]) {
      cellElimReasons[key][eliminatedType] = reason;
    }
  };

  if (playerBuildingMarks) {
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (playerBuildingMarks[r][c]) {
          recordElimReason(r, c, 'empty', { type: 'PLAYER_MARKED_BUILDING' });
          recordElimReason(r, c, 'road', { type: 'PLAYER_MARKED_BUILDING' });
        }
      }
    }
  }

  if (playerMarks) {
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (playerMarks[r][c]) {
          for (const b of BUILDING_TYPES) {
            recordElimReason(r, c, b, { type: 'PLAYER_MARKED_EMPTY' });
          }
        }
      }
    }
  }

  /**
   * Summarizes why other currently-empty neighbors of (centerR, centerC) cannot hold `targetType`.
   */
  const explainWhyOtherOrthoNeighborsWereRuledOut = (
    centerR: number,
    centerC: number,
    chosenNeighbor: Coord,
    targetType: TileType
  ): string => {
    const otherEmpty = getExplainableOtherNeighbors(
      centerR,
      centerC,
      chosenNeighbor,
      targetType
    );
    if (otherEmpty.length === 0) return '';

    const parts = otherEmpty.map((n) => {
      const reasonObj =
        cellElimReasons[`${n.r},${n.c}`]?.[targetType] ??
        cellElimReasons[`${n.r},${n.c}`]?.['empty'];
      return reasonObj
        ? `${xy(n.r, n.c)} can't be a ${formatTileName(targetType)} (${formatEliminationReason(n.r, n.c, targetType, reasonObj)})`
        : `${xy(n.r, n.c)} can't be a ${formatTileName(targetType)}`;
    });

    return ` — ${parts.join('; ')}`;
  };

  /**
   * Called when a rule directly locks (r, c) or eliminates the last alternative.
   * If `isDirectForce` is false (locked via process of elimination), builds a clear summary
   * explaining why the remaining tile is the only possibility left at (r, c)!
   */
  const recordLockIfNew = (
    r: number,
    c: number,
    prevSize: number,
    ruleName: string,
    explanation: string,
    isDirectForce = false,
    customSteps?: HintStep[]
  ) => {
    if (prevSize > 1 && domains[r][c].size === 1) {
      const locked = getLockedTile(domains[r][c])!;
      currentBoardGrid[r][c] = locked;
      if (currentBoardBuildingMarks[r][c] && locked !== 'empty') {
        currentBoardBuildingMarks[r][c] = false;
      }
      if (locked === 'empty') {
        let finalRuleName = ruleName;
        let finalExplanation = explanation;
        let finalSteps = customSteps;

        if (!isDirectForce) {
          const reasons = cellElimReasons[`${r},${c}`] ?? {};
          const points = getDetailedCellDisqualificationPoints(
            r,
            c,
            reasons,
            level,
            remainingInTray
          );

          finalRuleName = 'No Buildings Fit';
          finalExplanation = `No building can fit at ${xy(r, c)} (${points.join('; ')}), so mark it as clear ground.`;

          if (!finalSteps) {
            finalSteps = buildCannotHoldBuildingWalkthroughSteps(
              r,
              c,
              reasons,
              level,
              finalRuleName,
              remainingInTray
            );
          }
        } else if (!finalSteps) {
          const rowMatch = explanation.match(/Row (\d+)/i);
          const colMatch = explanation.match(/Column (\d+)/i);
          const highlightLine = rowMatch
            ? { axis: 'row' as const, index: parseInt(rowMatch[1], 10) - 1 }
            : colMatch
              ? { axis: 'col' as const, index: parseInt(colMatch[1], 10) - 1 }
              : undefined;

          finalSteps = [
            {
              title: ruleName,
              message: explanation,
              highlightLine,
              targetCell: { r, c }
            }
          ];
        }

        steps.push({
          r,
          c,
          action: 'mark_empty',
          ruleName: finalRuleName,
          explanation: finalExplanation,
          steps: finalSteps
        });
      } else if (locked !== 'tree' && locked !== 'rock') {
        currentBoardGrid[r][c] = locked;
        let finalRuleName = ruleName;
        let finalExplanation = explanation;
        let finalSteps = customSteps;
        const targetPreview: HypotheticalPlacement[] = [
          { r, c, tileType: locked, style: 'target' }
        ];

        if (!isDirectForce) {
          // Locked by eliminating the last alternative! Build a concise, visual walkthrough.
          const reasons = cellElimReasons[`${r},${c}`] ?? {};
          const otherBuildings = BUILDING_TYPES.filter(
            (b) =>
              b !== locked &&
              (level.inventory[b] ?? 0) > 0 &&
              !isBuildingExhaustedInTray(b, reasons[b], remainingInTray)
          );
          const ruledOutNotes = otherBuildings
            .map((b) => {
              const rObj = reasons[b];
              return rObj
                ? `not ${formatTileName(b)} (${formatEliminationReason(r, c, b, rObj)})`
                : `not ${formatTileName(b)}`;
            })
            .join(', ');

          const mustBeBuildingReason =
            ruleName === 'Row Must Be Filled' || ruleName === 'Column Must Be Filled'
              ? explanation
              : (reasons['empty']
                  ? formatEliminationReason(r, c, 'empty', reasons['empty'])
                  : explanation ?? 'this spot must hold a building');

          if (isBuilding(locked)) {
            finalRuleName = `Only ${formatTileName(locked)} Fits`;
            finalExplanation = ruledOutNotes
              ? `${xy(r, c)} must be a ${formatTileName(locked)}: ${mustBeBuildingReason}, and it is ${ruledOutNotes}.`
              : `${xy(r, c)} must be a ${formatTileName(locked)}: ${mustBeBuildingReason}.`;

            if (!finalSteps) {
              let highlightLine: { axis: 'row' | 'col'; index: number } | undefined = undefined;
              if (ruleName === 'Row Must Be Filled') {
                highlightLine = { axis: 'row', index: r };
              } else if (ruleName === 'Column Must Be Filled') {
                highlightLine = { axis: 'col', index: c };
              } else {
                const isContradiction =
                  lookaheadEliminatedCells.has(`${r},${c}`) ||
                  mustBeBuildingReason.includes("wouldn't have") ||
                  mustBeBuildingReason.includes('would exceed') ||
                  mustBeBuildingReason.includes('would lead');

                if (!isContradiction) {
                  const rowMatch = mustBeBuildingReason.match(/Row (\d+)/i);
                  const colMatch = mustBeBuildingReason.match(/Column (\d+)/i);
                  const matched = rowMatch
                    ? { axis: 'row' as const, index: parseInt(rowMatch[1], 10) - 1 }
                    : colMatch
                      ? { axis: 'col' as const, index: parseInt(colMatch[1], 10) - 1 }
                      : undefined;
                  if (matched) {
                    const isCellInLine =
                      matched.axis === 'row' ? r === matched.index : c === matched.index;
                    if (isCellInLine) {
                      highlightLine = matched;
                    }
                  }
                }
              }

              const allOpenInLine: Coord[] = [];
              const openDisqualifiedInLine: Coord[] = [];
              if (highlightLine) {
                if (highlightLine.axis === 'row') {
                  const lr = highlightLine.index;
                  for (let cc = 0; cc < size; cc++) {
                    const isObstacle = isFixedObstacle(level.initialGrid[lr][cc]);
                    const isPlaced = startingGrid && startingGrid[lr][cc] !== 'empty';
                    const isMarked = playerMarks && playerMarks[lr][cc];
                    if (!isObstacle && !isPlaced && !isMarked) {
                      allOpenInLine.push({ r: lr, c: cc });
                      if (!canBeAnyBuilding(domains[lr][cc])) {
                        openDisqualifiedInLine.push({ r: lr, c: cc });
                      }
                    }
                  }
                } else {
                  const lc = highlightLine.index;
                  for (let rr = 0; rr < size; rr++) {
                    const isObstacle = isFixedObstacle(level.initialGrid[rr][lc]);
                    const isPlaced = startingGrid && startingGrid[rr][lc] !== 'empty';
                    const isMarked = playerMarks && playerMarks[rr][lc];
                    if (!isObstacle && !isPlaced && !isMarked) {
                      allOpenInLine.push({ r: rr, c: lc });
                      if (!canBeAnyBuilding(domains[rr][lc])) {
                        openDisqualifiedInLine.push({ r: rr, c: lc });
                      }
                    }
                  }
                }
              }

              const elimSlides = buildGroupedEliminationSteps(
                r,
                c,
                otherBuildings,
                reasons,
                finalRuleName,
                remainingInTray
              );

              const alreadyMarkedBuilding = Boolean(playerBuildingMarks?.[r]?.[c]);
              finalSteps = [];

              if (openDisqualifiedInLine.length > 0) {
                openDisqualifiedInLine.sort((a, b) => (a.r === b.r ? a.c - b.c : a.r - b.r));
                allOpenInLine.sort((a, b) => (a.r === b.r ? a.c - b.c : a.r - b.r));
                const linePremise = mustBeBuildingReason.replace(/, and .*/i, '');

                finalSteps.push({
                  title: finalRuleName,
                  message: `${linePremise}.`,
                  highlightLine,
                  candidateCells: allOpenInLine
                });

                for (const disc of openDisqualifiedInLine) {
                  const discReasons = cellElimReasons[`${disc.r},${disc.c}`] ?? {};
                  const discReasonText = formatDisqualifiedCellReason(
                    disc.r,
                    disc.c,
                    discReasons,
                    level,
                    remainingInTray
                  );
                  finalSteps.push({
                    title: finalRuleName,
                    message: `${xy(disc.r, disc.c)} can't hold a building (${discReasonText}).`,
                    highlightLine,
                    focusCells: [disc],
                    discardedCells: [disc]
                  });
                }

                const lineAxisName = highlightLine!.axis === 'row' ? 'Row' : 'Column';
                const lineNum = highlightLine!.index + 1;
                const remainingBuildingSpots = allOpenInLine.filter((coord) =>
                  canBeAnyBuilding(domains[coord.r][coord.c])
                );

                const transitionMsg =
                  remainingBuildingSpots.length <= 1
                    ? `${xy(r, c)} is the only remaining spot in ${lineAxisName} ${lineNum} for a building.`
                    : `${lineAxisName} ${lineNum} needs ${plural(remainingBuildingSpots.length, 'building')}, so ${xy(r, c)} must hold one.`;

                finalSteps.push({
                  title: finalRuleName,
                  message: transitionMsg,
                  highlightLine,
                  focusCells: [{ r, c }],
                  candidateCells: remainingBuildingSpots
                });
              } else {
                const emptyReasonObj = reasons['empty'];
                if (
                  emptyReasonObj &&
                  typeof emptyReasonObj !== 'string' &&
                  emptyReasonObj.type === 'CONTRADICTION' &&
                  emptyReasonObj.details
                ) {
                  finalSteps.push(
                    ...buildContradictionWalkthroughSlides(
                      r,
                      c,
                      'empty',
                      emptyReasonObj.details,
                      finalRuleName
                    )
                  );
                } else if (!alreadyMarkedBuilding && elimSlides.length > 0) {
                  // Only show a separate premise slide when there are follow-up elimination steps
                  const premiseMsg =
                    lookaheadEliminatedCells.has(`${r},${c}`) ||
                    mustBeBuildingReason.includes("wouldn't have") ||
                    mustBeBuildingReason.includes('would exceed')
                      ? `Leaving ${xy(r, c)} empty causes a contradiction (${mustBeBuildingReason}), so it needs a building.`
                      : `${xy(r, c)} needs a building (${mustBeBuildingReason}).`;

                  finalSteps.push({
                    title: finalRuleName,
                    message: premiseMsg,
                    highlightLine,
                    focusCells: [{ r, c }],
                    candidateCells: [{ r, c }]
                  });
                }
              }

              finalSteps.push(...elimSlides);

              const finalMsg =
                finalSteps.length === 0
                  ? alreadyMarkedBuilding
                    ? `Only ${formatTileName(locked)} is left — place a ${formatTileName(locked)} at ${xy(r, c)}.`
                    : `${xy(r, c)} needs a building (${mustBeBuildingReason}), and only ${formatTileName(locked)} is left!`
                  : `Place a ${formatTileName(locked)} at ${xy(r, c)}.`;

              finalSteps.push({
                title: finalRuleName,
                message: finalMsg,
                highlightLine: finalSteps.length === 0 ? highlightLine : undefined,
                targetCell: { r, c },
                hypotheticalPlacements: targetPreview
              });
            }
          } else {
            finalRuleName = `Must Be Road`;
            finalExplanation = `${xy(r, c)} can't be a building or empty (${explanation}), so it must be a Road.`;
            if (!finalSteps) {
              finalSteps = [
                {
                  title: finalRuleName,
                  message: `${explanation} — place a Road at ${xy(r, c)}.`,
                  targetCell: { r, c },
                  hypotheticalPlacements: targetPreview
                }
              ];
            }
          }
        }

        if (!finalSteps) {
          finalSteps = [
            {
              title: finalRuleName,
              message: finalExplanation,
              targetCell: { r, c },
              hypotheticalPlacements: targetPreview
            }
          ];
        }

        steps.push({
          r,
          c,
          action: 'place',
          tileType: locked,
          ruleName: finalRuleName,
          explanation: finalExplanation,
          steps: finalSteps
        });
      }
    }
  };

  let progress = true;
  while (progress) {
    progress = false;

    // --- RULE 1: Row & Column Clue Zero / Completed Elimination ---
    for (let r = 0; r < size; r++) {
      let placedInRow = 0;
      const placedDesc: string[] = [];
      for (let cc = 0; cc < size; cc++) {
        const t = currentBoardGrid[r][cc];
        if (isBuilding(t)) {
          placedInRow++;
          placedDesc.push(`${formatTileName(t)} at ${xy(r, cc)}`);
        } else if (currentBoardBuildingMarks[r][cc]) {
          placedInRow++;
          placedDesc.push(`Building at ${xy(r, cc)}`);
        }
      }
      const isFullyPlaced = placedInRow === level.rowClues[r];
      const isZero = level.rowClues[r] === 0;

      if (isZero || isFullyPlaced) {
        for (let c = 0; c < size; c++) {
          if (isBuilding(currentBoardGrid[r][c]) || currentBoardBuildingMarks[r][c]) {
            continue;
          }
          if (domains[r][c].size > 1 && canBeAnyBuilding(domains[r][c])) {
            const prev = domains[r][c].size;
            const reason: EliminationReason = isZero
              ? { type: 'LINE_CLUE_ZERO', axis: 'row', index: r }
              : { type: 'LINE_QUOTA_SATISFIED', axis: 'row', index: r, quota: level.rowClues[r], placedDesc };
            for (const b of BUILDING_TYPES) {
              recordElimReason(r, c, b, reason);
            }
            if (removeBuildingsFromDomain(domains[r][c])) {
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Row Clue Complete',
                isZero
                  ? `Row ${r + 1} has a clue of 0, so no buildings can be placed in Row ${r + 1}.`
                  : `Row ${r + 1} already has all ${level.rowClues[r]} of its placed buildings, so ${xy(r, c)} cannot be a building.`,
                true
              );
            }
          }
        }
      }
    }

    for (let c = 0; c < size; c++) {
      let placedInCol = 0;
      const placedDesc: string[] = [];
      for (let rr = 0; rr < size; rr++) {
        const t = currentBoardGrid[rr][c];
        if (isBuilding(t)) {
          placedInCol++;
          placedDesc.push(`${formatTileName(t)} at ${xy(rr, c)}`);
        } else if (currentBoardBuildingMarks[rr][c]) {
          placedInCol++;
          placedDesc.push(`Building at ${xy(rr, c)}`);
        }
      }
      const isFullyPlaced = placedInCol === level.colClues[c];
      const isZero = level.colClues[c] === 0;

      if (isZero || isFullyPlaced) {
        for (let r = 0; r < size; r++) {
          if (isBuilding(currentBoardGrid[r][c]) || currentBoardBuildingMarks[r][c]) {
            continue;
          }
          if (domains[r][c].size > 1 && canBeAnyBuilding(domains[r][c])) {
            const prev = domains[r][c].size;
            const reason: EliminationReason = isZero
              ? { type: 'LINE_CLUE_ZERO', axis: 'col', index: c }
              : { type: 'LINE_QUOTA_SATISFIED', axis: 'col', index: c, quota: level.colClues[c], placedDesc };
            for (const b of BUILDING_TYPES) {
              recordElimReason(r, c, b, reason);
            }
            if (removeBuildingsFromDomain(domains[r][c])) {
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Column Clue Complete',
                isZero
                  ? `Column ${c + 1} has a clue of 0, so no buildings can be placed in Column ${c + 1}.`
                  : `Column ${c + 1} already has all ${level.colClues[c]} of its placed buildings, so ${xy(r, c)} cannot be a building.`,
                true
              );
            }
          }
        }
      }
    }

    // --- RULE 3: Adjacency & Neighborhood Pruning ---
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const dom = domains[r][c];
        const prev = dom.size;
        const ortho = getOrthoNeighbors(size, r, c);
        const surr8 = getSurrounding8Neighbors(size, r, c);

        if (dom.has('woodcutter')) {
          const hasTree = ortho.some((n) => domains[n.r][n.c].has('tree'));
          const houseSpots = ortho.filter((n) => domains[n.r][n.c].has('house'));
          if (!hasTree || houseSpots.length === 0) {
            dom.delete('woodcutter');
            const elimReason: EliminationReason = !hasTree
              ? { type: 'NO_ADJACENT_TREE' }
              : { type: 'NO_ADJACENT_HOUSE', buildingType: 'woodcutter' };
            recordElimReason(r, c, 'woodcutter', elimReason);
            progress = true;
            recordLockIfNew(
              r,
              c,
              prev,
              !hasTree ? 'Woodcutter Needs Tree' : 'Woodcutter Needs House',
              !hasTree
                ? `${xy(r, c)} is not orthogonally next to a Tree, so it cannot be a Woodcutter.`
                : `${xy(r, c)} has no adjacent spot for a House, so it cannot be a Woodcutter.`
            );
          } else {
            const allHouseInSameRow = houseSpots.every((n) => n.r === r);
            const allHouseInSameCol = houseSpots.every((n) => n.c === c);
            if (allHouseInSameRow && level.rowClues[r] < 2) {
              dom.delete('woodcutter');
              const elimReason: EliminationReason = {
                type: 'LINE_LIMIT_EXCEEDED',
                axis: 'row',
                index: r,
                limit: level.rowClues[r],
                forcedPartnerType: 'house',
                partnerCoords: houseSpots
              };
              recordElimReason(r, c, 'woodcutter', elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Row Limit Exceeded',
                `${xy(r, c)} cannot be a Woodcutter because its adjacent House would also have to be in Row ${r + 1}, exceeding Row ${r + 1}'s limit of ${level.rowClues[r]} building.`
              );
            } else if (allHouseInSameCol && level.colClues[c] < 2) {
              dom.delete('woodcutter');
              const elimReason: EliminationReason = {
                type: 'LINE_LIMIT_EXCEEDED',
                axis: 'col',
                index: c,
                limit: level.colClues[c],
                forcedPartnerType: 'house',
                partnerCoords: houseSpots
              };
              recordElimReason(r, c, 'woodcutter', elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Column Limit Exceeded',
                `${xy(r, c)} cannot be a Woodcutter because its adjacent House would also have to be in Column ${c + 1}, exceeding Column ${c + 1}'s limit of ${level.colClues[c]} building.`
              );
            }
          }
        }

        if (dom.has('town_hall')) {
          const blocker = surr8.find((n) => {
            const nd = domains[n.r][n.c];
            return nd.has('tree') || nd.has('rock') || mustBeBuilding(nd);
          });
          if (blocker) {
            dom.delete('town_hall');
            const initT = level.initialGrid[blocker.r][blocker.c];
            const lockedT = getLockedTile(domains[blocker.r][blocker.c]);
            const obstacleType = isFixedObstacle(initT)
              ? initT
              : lockedT && isBuilding(lockedT)
                ? lockedT
                : 'rock';
            const elimReason: EliminationReason = {
              type: 'TOWN_HALL_PERIMETER_OBSTACLE',
              obstacleCoord: blocker,
              obstacleType
            };
            recordElimReason(
              r,
              c,
              'town_hall',
              elimReason
            );
            progress = true;
            recordLockIfNew(
              r,
              c,
              prev,
              'Town Hall Perimeter',
              `Town Hall requires all 8 surrounding squares to be clear, and ${xy(blocker.r, blocker.c)} is in its perimeter.`
            );
          }
        }

        if (dom.has('house')) {
          const partnerSpots = ortho.filter(
            (n) =>
              domains[n.r][n.c].has('woodcutter') ||
              domains[n.r][n.c].has('farm')
          );
          if (partnerSpots.length === 0) {
            dom.delete('house');
            const elimReason: EliminationReason = {
              type: 'NO_ADJACENT_PARTNER',
              buildingType: 'house'
            };
            recordElimReason(
              r,
              c,
              'house',
              elimReason
            );
            progress = true;
            recordLockIfNew(
              r,
              c,
              prev,
              'House Adjacency',
              `${xy(r, c)} has no adjacent spot for a Woodcutter or Farm, so it cannot be a House.`
            );
          } else {
            const allPartnerInSameRow = partnerSpots.every((n) => n.r === r);
            const allPartnerInSameCol = partnerSpots.every((n) => n.c === c);
            if (allPartnerInSameRow && level.rowClues[r] < 2) {
              dom.delete('house');
              const elimReason: EliminationReason = {
                type: 'LINE_LIMIT_EXCEEDED',
                axis: 'row',
                index: r,
                limit: level.rowClues[r],
                forcedPartnerType: 'farm',
                partnerCoords: partnerSpots
              };
              recordElimReason(r, c, 'house', elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Row Limit Exceeded',
                `${xy(r, c)} cannot be a House because its adjacent Woodcutter or Farm would also have to be in Row ${r + 1}, exceeding Row ${r + 1}'s limit of ${level.rowClues[r]} building.`
              );
            } else if (allPartnerInSameCol && level.colClues[c] < 2) {
              dom.delete('house');
              const elimReason: EliminationReason = {
                type: 'LINE_LIMIT_EXCEEDED',
                axis: 'col',
                index: c,
                limit: level.colClues[c],
                forcedPartnerType: 'farm',
                partnerCoords: partnerSpots
              };
              recordElimReason(r, c, 'house', elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Column Limit Exceeded',
                `${xy(r, c)} cannot be a House because its adjacent Woodcutter or Farm would also have to be in Column ${c + 1}, exceeding Column ${c + 1}'s limit of ${level.colClues[c]} building.`
              );
            }
          }
        }

        if (dom.has('farm')) {
          const houseSpots = ortho.filter((n) => domains[n.r][n.c].has('house'));
          if (houseSpots.length === 0) {
            dom.delete('farm');
            const elimReason: EliminationReason = {
              type: 'NO_ADJACENT_HOUSE',
              buildingType: 'farm'
            };
            recordElimReason(r, c, 'farm', elimReason);
            progress = true;
            recordLockIfNew(
              r,
              c,
              prev,
              'Farm Adjacency',
              `${xy(r, c)} has no adjacent spot for a House, so it cannot be a Farm.`
            );
          } else {
            const allHouseInSameRow = houseSpots.every((n) => n.r === r);
            const allHouseInSameCol = houseSpots.every((n) => n.c === c);
            if (allHouseInSameRow && level.rowClues[r] < 2) {
              dom.delete('farm');
              const elimReason: EliminationReason = {
                type: 'LINE_LIMIT_EXCEEDED',
                axis: 'row',
                index: r,
                limit: level.rowClues[r],
                forcedPartnerType: 'house',
                partnerCoords: houseSpots
              };
              recordElimReason(r, c, 'farm', elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Row Limit Exceeded',
                `${xy(r, c)} cannot be a Farm because its adjacent House would also have to be in Row ${r + 1}, exceeding Row ${r + 1}'s limit of ${level.rowClues[r]} building.`
              );
            } else if (allHouseInSameCol && level.colClues[c] < 2) {
              dom.delete('farm');
              const elimReason: EliminationReason = {
                type: 'LINE_LIMIT_EXCEEDED',
                axis: 'col',
                index: c,
                limit: level.colClues[c],
                forcedPartnerType: 'house',
                partnerCoords: houseSpots
              };
              recordElimReason(r, c, 'farm', elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Column Limit Exceeded',
                `${xy(r, c)} cannot be a Farm because its adjacent House would also have to be in Column ${c + 1}, exceeding Column ${c + 1}'s limit of ${level.colClues[c]} building.`
              );
            }
          }

          if (
            dom.has('farm') &&
            (level.inventory.windmill ?? 0) > 0 &&
            level.inventory.windmill === level.inventory.farm
          ) {
            const wmSpots = ortho.filter((n) => domains[n.r][n.c].has('windmill'));
            const distinctPairPossible = houseSpots.some((h) =>
              wmSpots.some((w) => h.r !== w.r || h.c !== w.c)
            );
            if (wmSpots.length === 0 || !distinctPairPossible) {
              dom.delete('farm');
              const elimReason: EliminationReason = {
                type: 'NO_ADJACENT_WINDMILL'
              };
              recordElimReason(r, c, 'farm', elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Farm Adjacency',
                `${xy(r, c)} has no adjacent spot for a Windmill, so it cannot be a Farm.`
              );
            } else {
              const allWmInSameRow = wmSpots.every((n) => n.r === r);
              const allWmInSameCol = wmSpots.every((n) => n.c === c);
              if (allWmInSameRow && level.rowClues[r] < 2) {
                dom.delete('farm');
                const elimReason: EliminationReason = {
                  type: 'LINE_LIMIT_EXCEEDED',
                  axis: 'row',
                  index: r,
                  limit: level.rowClues[r],
                  forcedPartnerType: 'windmill',
                  partnerCoords: wmSpots
                };
                recordElimReason(r, c, 'farm', elimReason);
                progress = true;
                recordLockIfNew(
                  r,
                  c,
                  prev,
                  'Row Limit Exceeded',
                  `${xy(r, c)} cannot be a Farm because its adjacent Windmill would also have to be in Row ${r + 1}, exceeding Row ${r + 1}'s limit of ${level.rowClues[r]} building.`
                );
              } else if (allWmInSameCol && level.colClues[c] < 2) {
                dom.delete('farm');
                const elimReason: EliminationReason = {
                  type: 'LINE_LIMIT_EXCEEDED',
                  axis: 'col',
                  index: c,
                  limit: level.colClues[c],
                  forcedPartnerType: 'windmill',
                  partnerCoords: wmSpots
                };
                recordElimReason(r, c, 'farm', elimReason);
                progress = true;
                recordLockIfNew(
                  r,
                  c,
                  prev,
                  'Column Limit Exceeded',
                  `${xy(r, c)} cannot be a Farm because its adjacent Windmill would also have to be in Column ${c + 1}, exceeding Column ${c + 1}'s limit of ${level.colClues[c]} building.`
                );
              }
            }
          }
        }

        if (dom.has('windmill')) {
          const farmSpots = ortho.filter((n) => domains[n.r][n.c].has('farm'));
          if (farmSpots.length === 0) {
            dom.delete('windmill');
            const elimReason: EliminationReason = {
              type: 'NO_ADJACENT_FARM'
            };
            recordElimReason(r, c, 'windmill', elimReason);
            progress = true;
            recordLockIfNew(
              r,
              c,
              prev,
              'Windmill Adjacency',
              `${xy(r, c)} has no adjacent spot for a Farm, so it cannot be a Windmill.`
            );
          } else {
            const allFarmInSameRow = farmSpots.every((n) => n.r === r);
            const allFarmInSameCol = farmSpots.every((n) => n.c === c);
            if (allFarmInSameRow && level.rowClues[r] < 2) {
              dom.delete('windmill');
              const elimReason: EliminationReason = {
                type: 'LINE_LIMIT_EXCEEDED',
                axis: 'row',
                index: r,
                limit: level.rowClues[r],
                forcedPartnerType: 'farm',
                partnerCoords: farmSpots
              };
              recordElimReason(r, c, 'windmill', elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Row Limit Exceeded',
                `${xy(r, c)} cannot be a Windmill because its adjacent Farm would also have to be in Row ${r + 1}, exceeding Row ${r + 1}'s limit of ${level.rowClues[r]} building.`
              );
            } else if (allFarmInSameCol && level.colClues[c] < 2) {
              dom.delete('windmill');
              const elimReason: EliminationReason = {
                type: 'LINE_LIMIT_EXCEEDED',
                axis: 'col',
                index: c,
                limit: level.colClues[c],
                forcedPartnerType: 'farm',
                partnerCoords: farmSpots
              };
              recordElimReason(r, c, 'windmill', elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Column Limit Exceeded',
                `${xy(r, c)} cannot be a Windmill because its adjacent Farm would also have to be in Column ${c + 1}, exceeding Column ${c + 1}'s limit of ${level.colClues[c]} building.`
              );
            }
          }
        }

        if (hasTownHall) {
          for (const roadBuilding of [
            'woodcutter',
            'farm',
            'town_hall'
          ] as const) {
            if (dom.has(roadBuilding)) {
              const hasRoadNeighbor = ortho.some((n) =>
                domains[n.r][n.c].has('road')
              );
              if (!hasRoadNeighbor) {
                dom.delete(roadBuilding);
                const elimReason: EliminationReason = {
                  type: 'NO_ROAD_EXIT',
                  buildingType: roadBuilding
                };
                recordElimReason(
                  r,
                  c,
                  roadBuilding,
                  elimReason
                );
                progress = true;
                recordLockIfNew(
                  r,
                  c,
                  prev,
                  'Road Connection Required',
                  `${formatTileName(roadBuilding)} at ${xy(r, c)} would have no way to connect to a Road.`
                );
              }
            }
          }

          if (dom.has('road')) {
            const connNeighbors = ortho.filter((n) =>
              canBeRoadEndpointOrRoad(domains[n.r][n.c])
            );
            if (connNeighbors.length < 2) {
              dom.delete('road');
              const elimReason: EliminationReason = {
                type: 'DEAD_END_ROAD'
              };
              recordElimReason(r, c, 'road', elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Dead-End Road Elimination',
                `A Road at ${xy(r, c)} would be a dead end and cannot connect two points.`
              );
            }
          }
        }
      }
    }

    // --- RULE 4: Confirmed Building Eliminations ---
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const locked = getLockedTile(domains[r][c]);
        if (!locked || !isBuilding(locked)) continue;

        for (let cc = 0; cc < size; cc++) {
          if (cc !== c && domains[r][cc].has(locked)) {
            const prev = domains[r][cc].size;
            domains[r][cc].delete(locked);
            const elimReason: EliminationReason = {
              type: 'ONE_PER_LINE_RULE',
              axis: 'row',
              index: r,
              existingCoord: { r, c },
              buildingType: locked
            };
            recordElimReason(r, cc, locked, elimReason);
            progress = true;
            recordLockIfNew(
              r,
              cc,
              prev,
              'One Per Row Rule',
              `Row ${r + 1} already has a ${formatTileName(locked)} at ${xy(r, c)}.`
            );
          }
        }
        for (let rr = 0; rr < size; rr++) {
          if (rr !== r && domains[rr][c].has(locked)) {
            const prev = domains[rr][c].size;
            domains[rr][c].delete(locked);
            const elimReason: EliminationReason = {
              type: 'ONE_PER_LINE_RULE',
              axis: 'col',
              index: c,
              existingCoord: { r, c },
              buildingType: locked
            };
            recordElimReason(rr, c, locked, elimReason);
            progress = true;
            recordLockIfNew(
              rr,
              c,
              prev,
              'One Per Column Rule',
              `Column ${c + 1} already has a ${formatTileName(locked)} at ${xy(r, c)}.`
            );
          }
        }

        for (const n of getSurrounding8Neighbors(size, r, c)) {
          if (domains[n.r][n.c].has(locked)) {
            const prev = domains[n.r][n.c].size;
            domains[n.r][n.c].delete(locked);
            const elimReason: EliminationReason = {
              type: 'NO_TOUCHING_SAME_BUILDING',
              existingCoord: { r, c },
              buildingType: locked
            };
            recordElimReason(n.r, n.c, locked, elimReason);
            progress = true;
            recordLockIfNew(
              n.r,
              n.c,
              prev,
              'No Touching Same Building',
              `Cannot place a ${formatTileName(locked)} adjacent to the ${formatTileName(locked)} at ${xy(r, c)}.`
            );
          }
          if (locked === 'town_hall' && canBeAnyBuilding(domains[n.r][n.c])) {
            const prev = domains[n.r][n.c].size;
            const elimReason: EliminationReason = {
              type: 'IN_TOWN_HALL_PERIMETER',
              townHallCoord: { r, c }
            };
            for (const b of BUILDING_TYPES) {
              recordElimReason(n.r, n.c, b, elimReason);
            }
            if (removeBuildingsFromDomain(domains[n.r][n.c])) {
              progress = true;
              recordLockIfNew(
                n.r,
                n.c,
                prev,
                'Town Hall Perimeter',
                `Squares surrounding the Town Hall at ${xy(r, c)} cannot contain buildings.`
              );
            }
          }
        }
      }
    }

    // --- RULE 5: Forced Adjacency Partners & Line Claiming ---
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const locked = getLockedTile(domains[r][c]);
        const ortho = getOrthoNeighbors(size, r, c);

        // 6a. Tree needs a Woodcutter
        if (locked === 'tree') {
          const wcNeighbors = ortho.filter((n) =>
            domains[n.r][n.c].has('woodcutter')
          );
          if (wcNeighbors.length === 1) {
            const target = wcNeighbors[0];
            const dom = domains[target.r][target.c];
            if (dom.size > 1) {
              const prev = dom.size;
              dom.clear();
              dom.add('woodcutter');
              progress = true;
              const otherWhy = explainWhyOtherOrthoNeighborsWereRuledOut(
                r,
                c,
                target,
                'woodcutter'
              );
              const otherEmpty = getExplainableOtherNeighbors(
                r,
                c,
                target,
                'woodcutter'
              );
              const customSteps = buildPartnerForceSteps(
                { r, c },
                target,
                'woodcutter',
                'Tree Needs Woodcutter',
                `The Tree at ${xy(r, c)} needs an adjacent Woodcutter.`,
                `The Tree at ${xy(r, c)} needs a Woodcutter — ${xy(target.r, target.c)} is its only open neighbor.`,
                `Place a Woodcutter at ${xy(target.r, target.c)}.`,
                otherEmpty,
                cellElimReasons
              );

              recordLockIfNew(
                target.r,
                target.c,
                prev,
                'Tree Needs Woodcutter',
                `Every Tree must have a Woodcutter next to it, so ${xy(target.r, target.c)} is the only valid spot next to the Tree at ${xy(r, c)}${otherWhy}.`,
                true,
                customSteps
              );
            }
          } else if (wcNeighbors.length > 1) {
            const spotsLabel = wcNeighbors
              .map((n) => xy(n.r, n.c))
              .join(' or ');
            const sharedRow = wcNeighbors.every(
              (n) => n.r === wcNeighbors[0].r
            )
              ? wcNeighbors[0].r
              : -1;
            const sharedCol = wcNeighbors.every(
              (n) => n.c === wcNeighbors[0].c
            )
              ? wcNeighbors[0].c
              : -1;

            if (sharedRow !== -1) {
              for (let cc = 0; cc < size; cc++) {
                if (
                  !wcNeighbors.some((n) => n.c === cc) &&
                  domains[sharedRow][cc].has('woodcutter')
                ) {
                  const prev = domains[sharedRow][cc].size;
                  domains[sharedRow][cc].delete('woodcutter');
                  const elimReason: EliminationReason = {
                    type: 'POINTING_LINE',
                    axis: 'row',
                    index: sharedRow,
                    buildingType: 'woodcutter',
                    spotsLabel,
                    spotCoords: wcNeighbors,
                    sourceCoord: { r, c },
                    sourceType: 'tree'
                  };
                  recordElimReason(sharedRow, cc, 'woodcutter', elimReason);
                  progress = true;
                  recordLockIfNew(
                    sharedRow,
                    cc,
                    prev,
                    'Row Woodcutter Claimed',
                    formatEliminationReason(sharedRow, cc, 'woodcutter', elimReason)
                  );
                }
              }
            }
            if (sharedCol !== -1) {
              for (let rr = 0; rr < size; rr++) {
                if (
                  !wcNeighbors.some((n) => n.r === rr) &&
                  domains[rr][sharedCol].has('woodcutter')
                ) {
                  const prev = domains[rr][sharedCol].size;
                  domains[rr][sharedCol].delete('woodcutter');
                  const elimReason: EliminationReason = {
                    type: 'POINTING_LINE',
                    axis: 'col',
                    index: sharedCol,
                    buildingType: 'woodcutter',
                    spotsLabel,
                    spotCoords: wcNeighbors,
                    sourceCoord: { r, c },
                    sourceType: 'tree'
                  };
                  recordElimReason(rr, sharedCol, 'woodcutter', elimReason);
                  progress = true;
                  recordLockIfNew(
                    rr,
                    sharedCol,
                    prev,
                    'Column Woodcutter Claimed',
                    formatEliminationReason(rr, sharedCol, 'woodcutter', elimReason)
                  );
                }
              }
            }
          }
        }

        // 6b. Woodcutter and Farm each need a House
        if (locked === 'farm' || locked === 'woodcutter') {
          // If startingGrid is provided, only deduce a neighbor for buildings ACTUALLY placed on the player's board!
          if (startingGrid && startingGrid[r][c] !== locked) {
            continue;
          }

          const houseNeighbors = ortho.filter((n) =>
            domains[n.r][n.c].has('house')
          );
          if (houseNeighbors.length === 1) {
            const target = houseNeighbors[0];
            const dom = domains[target.r][target.c];
            if (dom.size > 1) {
              const prev = dom.size;
              dom.clear();
              dom.add('house');
              progress = true;
              const otherWhy = explainWhyOtherOrthoNeighborsWereRuledOut(
                r,
                c,
                target,
                'house'
              );
              const otherEmpty = getExplainableOtherNeighbors(
                r,
                c,
                target,
                'house'
              );
              const customSteps = buildPartnerForceSteps(
                { r, c },
                target,
                'house',
                `${formatTileName(locked)} Needs House`,
                `The ${formatTileName(locked)} at ${xy(r, c)} needs an adjacent House.`,
                `The ${formatTileName(locked)} at ${xy(r, c)} needs a House — ${xy(target.r, target.c)} is its only open neighbor.`,
                `Place a House at ${xy(target.r, target.c)}.`,
                otherEmpty,
                cellElimReasons
              );

              recordLockIfNew(
                target.r,
                target.c,
                prev,
                `${formatTileName(locked)} Needs House`,
                `The ${formatTileName(locked)} at ${xy(r, c)} must touch a House, and ${xy(target.r, target.c)} is its only valid neighbor${otherWhy}.`,
                true,
                customSteps
              );
            }
          } else if (houseNeighbors.length > 1) {
            const spotsLabel = houseNeighbors
              .map((n) => xy(n.r, n.c))
              .join(' or ');
            const sharedRow = houseNeighbors.every(
              (n) => n.r === houseNeighbors[0].r
            )
              ? houseNeighbors[0].r
              : -1;
            const sharedCol = houseNeighbors.every(
              (n) => n.c === houseNeighbors[0].c
            )
              ? houseNeighbors[0].c
              : -1;

            if (sharedRow !== -1) {
              for (let cc = 0; cc < size; cc++) {
                if (
                  !houseNeighbors.some((n) => n.c === cc) &&
                  domains[sharedRow][cc].has('house')
                ) {
                  const prev = domains[sharedRow][cc].size;
                  domains[sharedRow][cc].delete('house');
                  const elimReason: EliminationReason = {
                    type: 'POINTING_LINE',
                    axis: 'row',
                    index: sharedRow,
                    buildingType: 'house',
                    spotsLabel,
                    spotCoords: houseNeighbors,
                    sourceCoord: { r, c },
                    sourceType: locked
                  };
                  recordElimReason(sharedRow, cc, 'house', elimReason);
                  progress = true;
                  recordLockIfNew(
                    sharedRow,
                    cc,
                    prev,
                    'Row House Claimed',
                    formatEliminationReason(sharedRow, cc, 'house', elimReason)
                  );
                }
              }
            }
            if (sharedCol !== -1) {
              for (let rr = 0; rr < size; rr++) {
                if (
                  !houseNeighbors.some((n) => n.r === rr) &&
                  domains[rr][sharedCol].has('house')
                ) {
                  const prev = domains[rr][sharedCol].size;
                  domains[rr][sharedCol].delete('house');
                  const elimReason: EliminationReason = {
                    type: 'POINTING_LINE',
                    axis: 'col',
                    index: sharedCol,
                    buildingType: 'house',
                    spotsLabel,
                    spotCoords: houseNeighbors,
                    sourceCoord: { r, c },
                    sourceType: locked
                  };
                  recordElimReason(rr, sharedCol, 'house', elimReason);
                  progress = true;
                  recordLockIfNew(
                    rr,
                    sharedCol,
                    prev,
                    'Column House Claimed',
                    formatEliminationReason(rr, sharedCol, 'house', elimReason)
                  );
                }
              }
            }
          }
        }

        if (locked === 'windmill') {
          if (startingGrid && startingGrid[r][c] !== 'windmill') {
            continue;
          }

          const farmNeighbors = ortho.filter((n) =>
            domains[n.r][n.c].has('farm')
          );
          if (farmNeighbors.length === 1) {
            const target = farmNeighbors[0];
            const dom = domains[target.r][target.c];
            if (dom.size > 1) {
              const prev = dom.size;
              dom.clear();
              dom.add('farm');
              progress = true;
              const otherWhy = explainWhyOtherOrthoNeighborsWereRuledOut(
                r,
                c,
                target,
                'farm'
              );
              const otherEmpty = getExplainableOtherNeighbors(
                r,
                c,
                target,
                'farm'
              );
              const customSteps = buildPartnerForceSteps(
                { r, c },
                target,
                'farm',
                'Windmill Needs Farm',
                `The Windmill at ${xy(r, c)} needs an adjacent Farm.`,
                `The Windmill at ${xy(r, c)} needs a Farm — ${xy(target.r, target.c)} is its only open neighbor.`,
                `Place a Farm at ${xy(target.r, target.c)}.`,
                otherEmpty,
                cellElimReasons
              );

              recordLockIfNew(
                target.r,
                target.c,
                prev,
                'Windmill Needs Farm',
                `The Windmill at ${xy(r, c)} must touch a Farm, and ${xy(target.r, target.c)} is its only valid neighbor${otherWhy}.`,
                true,
                customSteps
              );
            }
          } else if (farmNeighbors.length > 1) {
            const spotsLabel = farmNeighbors
              .map((n) => xy(n.r, n.c))
              .join(' or ');
            const sharedRow = farmNeighbors.every(
              (n) => n.r === farmNeighbors[0].r
            )
              ? farmNeighbors[0].r
              : -1;
            const sharedCol = farmNeighbors.every(
              (n) => n.c === farmNeighbors[0].c
            )
              ? farmNeighbors[0].c
              : -1;

            if (sharedRow !== -1) {
              for (let cc = 0; cc < size; cc++) {
                if (
                  !farmNeighbors.some((n) => n.c === cc) &&
                  domains[sharedRow][cc].has('farm')
                ) {
                  const prev = domains[sharedRow][cc].size;
                  domains[sharedRow][cc].delete('farm');
                  const elimReason: EliminationReason = {
                    type: 'POINTING_LINE',
                    axis: 'row',
                    index: sharedRow,
                    buildingType: 'farm',
                    spotsLabel,
                    spotCoords: farmNeighbors,
                    sourceCoord: { r, c },
                    sourceType: 'windmill'
                  };
                  recordElimReason(sharedRow, cc, 'farm', elimReason);
                  progress = true;
                  recordLockIfNew(
                    sharedRow,
                    cc,
                    prev,
                    'Row Farm Claimed',
                    formatEliminationReason(sharedRow, cc, 'farm', elimReason)
                  );
                }
              }
            }
            if (sharedCol !== -1) {
              for (let rr = 0; rr < size; rr++) {
                if (
                  !farmNeighbors.some((n) => n.r === rr) &&
                  domains[rr][sharedCol].has('farm')
                ) {
                  const prev = domains[rr][sharedCol].size;
                  domains[rr][sharedCol].delete('farm');
                  const elimReason: EliminationReason = {
                    type: 'POINTING_LINE',
                    axis: 'col',
                    index: sharedCol,
                    buildingType: 'farm',
                    spotsLabel,
                    spotCoords: farmNeighbors,
                    sourceCoord: { r, c },
                    sourceType: 'windmill'
                  };
                  recordElimReason(rr, sharedCol, 'farm', elimReason);
                  progress = true;
                  recordLockIfNew(
                    rr,
                    sharedCol,
                    prev,
                    'Column Farm Claimed',
                    formatEliminationReason(rr, sharedCol, 'farm', elimReason)
                  );
                }
              }
            }
          }
        }

        if (
          locked === 'farm' &&
          (level.inventory.windmill ?? 0) > 0 &&
          level.inventory.windmill === level.inventory.farm
        ) {
          if (startingGrid && startingGrid[r][c] !== 'farm') {
            continue;
          }

          const wmNeighbors = ortho.filter((n) =>
            domains[n.r][n.c].has('windmill')
          );
          if (wmNeighbors.length === 1) {
            const target = wmNeighbors[0];
            const dom = domains[target.r][target.c];
            if (dom.size > 1) {
              const prev = dom.size;
              dom.clear();
              dom.add('windmill');
              progress = true;
              const otherWhy = explainWhyOtherOrthoNeighborsWereRuledOut(
                r,
                c,
                target,
                'windmill'
              );
              const otherEmpty = getExplainableOtherNeighbors(
                r,
                c,
                target,
                'windmill'
              );
              const customSteps = buildPartnerForceSteps(
                { r, c },
                target,
                'windmill',
                'Farm Needs Windmill',
                `The Farm at ${xy(r, c)} needs an adjacent Windmill.`,
                `The Farm at ${xy(r, c)} needs a Windmill — ${xy(target.r, target.c)} is its only open neighbor.`,
                `Place a Windmill at ${xy(target.r, target.c)}.`,
                otherEmpty,
                cellElimReasons
              );

              recordLockIfNew(
                target.r,
                target.c,
                prev,
                'Farm Needs Windmill',
                `The Farm at ${xy(r, c)} must touch a Windmill, and ${xy(target.r, target.c)} is its only valid neighbor${otherWhy}.`,
                true,
                customSteps
              );
            }
          } else if (wmNeighbors.length > 1) {
            const spotsLabel = wmNeighbors
              .map((n) => xy(n.r, n.c))
              .join(' or ');
            const sharedRow = wmNeighbors.every(
              (n) => n.r === wmNeighbors[0].r
            )
              ? wmNeighbors[0].r
              : -1;
            const sharedCol = wmNeighbors.every(
              (n) => n.c === wmNeighbors[0].c
            )
              ? wmNeighbors[0].c
              : -1;

            if (sharedRow !== -1) {
              for (let cc = 0; cc < size; cc++) {
                if (
                  !wmNeighbors.some((n) => n.c === cc) &&
                  domains[sharedRow][cc].has('windmill')
                ) {
                  const prev = domains[sharedRow][cc].size;
                  domains[sharedRow][cc].delete('windmill');
                  const elimReason: EliminationReason = {
                    type: 'POINTING_LINE',
                    axis: 'row',
                    index: sharedRow,
                    buildingType: 'windmill',
                    spotsLabel,
                    spotCoords: wmNeighbors,
                    sourceCoord: { r, c },
                    sourceType: 'farm'
                  };
                  recordElimReason(sharedRow, cc, 'windmill', elimReason);
                  progress = true;
                  recordLockIfNew(
                    sharedRow,
                    cc,
                    prev,
                    'Row Windmill Claimed',
                    formatEliminationReason(sharedRow, cc, 'windmill', elimReason)
                  );
                }
              }
            }
            if (sharedCol !== -1) {
              for (let rr = 0; rr < size; rr++) {
                if (
                  !wmNeighbors.some((n) => n.r === rr) &&
                  domains[rr][sharedCol].has('windmill')
                ) {
                  const prev = domains[rr][sharedCol].size;
                  domains[rr][sharedCol].delete('windmill');
                  const elimReason: EliminationReason = {
                    type: 'POINTING_LINE',
                    axis: 'col',
                    index: sharedCol,
                    buildingType: 'windmill',
                    spotsLabel,
                    spotCoords: wmNeighbors,
                    sourceCoord: { r, c },
                    sourceType: 'farm'
                  };
                  recordElimReason(rr, sharedCol, 'windmill', elimReason);
                  progress = true;
                  recordLockIfNew(
                    rr,
                    sharedCol,
                    prev,
                    'Column Windmill Claimed',
                    formatEliminationReason(rr, sharedCol, 'windmill', elimReason)
                  );
                }
              }
            }
          }
        }

        if (locked === 'house') {
          if (startingGrid && startingGrid[r][c] !== 'house') {
            continue;
          }

          const partnerNeighbors = ortho.filter(
            (n) =>
              domains[n.r][n.c].has('woodcutter') ||
              domains[n.r][n.c].has('farm')
          );
          if (partnerNeighbors.length === 1) {
            const target = partnerNeighbors[0];
            const dom = domains[target.r][target.c];
            const prev = dom.size;
            let modified = false;
            const elimReason: EliminationReason = {
              type: 'PARTNER_FORCED',
              sourceCoord: { r, c },
              sourceType: 'house',
              allowedTypes: ['woodcutter', 'farm']
            };
            for (const t of Array.from(dom)) {
              if (t !== 'woodcutter' && t !== 'farm') {
                dom.delete(t);
                recordElimReason(
                  target.r,
                  target.c,
                  t,
                  elimReason
                );
                modified = true;
              }
            }
            if (modified) {
              progress = true;
              recordLockIfNew(
                target.r,
                target.c,
                prev,
                'House Needs Partner',
                `The House at ${xy(r, c)} must touch a Woodcutter or Farm, so ${xy(target.r, target.c)} must be one.`
              );
            }
          }
        }

        // 6c. Any cell that must be a building (Farm/House) needs an adjacent partner building
        if (mustBeBuilding(domains[r][c])) {
          const canBeWc =
            domains[r][c].has('woodcutter') &&
            ortho.some((n) => domains[n.r][n.c].has('tree'));
          const canBeTH = domains[r][c].has('town_hall');
          if (!canBeWc && !canBeTH) {
            // (r, c) must be Farm or House, both of which require an adjacent building!
            const partnerNeighbors = ortho.filter((n) =>
              canBeAnyBuilding(domains[n.r][n.c])
            );
            if (partnerNeighbors.length === 1) {
              const target = partnerNeighbors[0];
              const dom = domains[target.r][target.c];
              if (!mustBeBuilding(dom)) {
                const prev = dom.size;
                const remEmpty = dom.delete('empty');
                const remRoad = dom.delete('road');
                if (remEmpty || remRoad) {
                  progress = true;
                  const elimReason: EliminationReason = {
                    type: 'BUILDING_PARTNER_REQUIRED',
                    sourceCoord: { r, c }
                  };
                  recordElimReason(target.r, target.c, 'empty', elimReason);
                  recordElimReason(target.r, target.c, 'road', elimReason);
                  recordLockIfNew(
                    target.r,
                    target.c,
                    prev,
                    'Building Partner Required',
                    `The building at ${xy(r, c)} requires an adjacent partner building, and ${xy(target.r, target.c)} is its only available neighbor.`,
                    false
                  );
                }
              }
            }
          }
        }

        if (
          hasTownHall &&
          (locked === 'woodcutter' ||
            locked === 'farm' ||
            locked === 'town_hall')
        ) {
          if (startingGrid && startingGrid[r][c] !== locked) {
            continue;
          }

          const roadNeighbors = ortho.filter((n) =>
            domains[n.r][n.c].has('road')
          );
          if (roadNeighbors.length === 1) {
            const target = roadNeighbors[0];
            const dom = domains[target.r][target.c];
            if (dom.size > 1) {
              const prev = dom.size;
              dom.clear();
              dom.add('road');
              progress = true;
              const otherWhy = explainWhyOtherOrthoNeighborsWereRuledOut(
                r,
                c,
                target,
                'road'
              );
              const otherEmpty = getExplainableOtherNeighbors(
                r,
                c,
                target,
                'road'
              );
              const connTarget =
                locked === 'town_hall' ? 'connect to the village' : 'reach the Town Hall';
              const customSteps = buildPartnerForceSteps(
                { r, c },
                target,
                'road',
                'Road Entry Point',
                `The ${formatTileName(locked)} at ${xy(r, c)} needs a Road to ${connTarget}.`,
                `The ${formatTileName(locked)} at ${xy(r, c)} needs a Road to ${connTarget} — ${xy(target.r, target.c)} is its only exit.`,
                `Place a Road at ${xy(target.r, target.c)}.`,
                otherEmpty,
                cellElimReasons
              );

              recordLockIfNew(
                target.r,
                target.c,
                prev,
                'Road Entry Point',
                `The ${formatTileName(locked)} at ${xy(r, c)} needs a Road connection, and ${xy(target.r, target.c)} is its only available exit${otherWhy}.`,
                true,
                customSteps
              );
            }
          }
        }
      }
    }

    // --- RULE 5.5: Row & Column Full Building Forcing ---
    for (let r = 0; r < size; r++) {
      const buildingCandidates: number[] = [];
      for (let c = 0; c < size; c++) {
        if (canBeAnyBuilding(domains[r][c])) buildingCandidates.push(c);
      }
      let placedInRow = 0;
      for (let c = 0; c < size; c++) {
        if (isBuilding(currentBoardGrid[r][c]) || currentBoardBuildingMarks[r][c]) {
          placedInRow++;
        }
      }
      const quota = level.rowClues[r];
      const remainingNeeded = quota - placedInRow;

      if (remainingNeeded > 0) {
        const openCandidates = buildingCandidates.filter(
          (c) =>
            !isBuilding(currentBoardGrid[r][c]) &&
            !currentBoardBuildingMarks[r][c]
        );
        if (openCandidates.length === remainingNeeded) {
          const needText =
            placedInRow > 0
              ? remainingNeeded === 1
                ? `Row ${r + 1} needs 1 more building`
                : `Row ${r + 1} needs ${remainingNeeded} more buildings`
              : quota === 1
                ? `Row ${r + 1} needs 1 building`
                : `Row ${r + 1} needs ${quota} buildings`;

          const spotText =
            openCandidates.length === 1
              ? `${xy(r, openCandidates[0])} is its only valid spot`
              : `only ${openCandidates.map((cc) => xy(r, cc)).join(' and ')} can hold buildings`;

          // Check if any disqualified cell in this line should be explained first
          let foundDisqualifiedCell = false;
          for (let c = 0; c < size; c++) {
            const isObstacle = isFixedObstacle(level.initialGrid[r][c]);
            const isPlaced = currentBoardGrid[r][c] !== 'empty';
            const isMarked = playerMarks && playerMarks[r][c];
            if (!isObstacle && !isPlaced && !isMarked && !openCandidates.includes(c) && !canBeAnyBuilding(domains[r][c])) {
              const cellKey = `${r},${c}`;
              if (!recordedDisqualifiedCells.has(cellKey)) {
                recordedDisqualifiedCells.add(cellKey);
                foundDisqualifiedCell = true;
                const reasons = cellElimReasons[cellKey] ?? {};
                const points = getDetailedCellDisqualificationPoints(
                  r,
                  c,
                  reasons,
                  level,
                  remainingInTray
                );
                steps.push({
                  r,
                  c,
                  action: 'mark_empty',
                  ruleName: 'Cannot Hold Building',
                  explanation: `No building can fit at ${xy(r, c)} (${points.join('; ')}), so mark it as clear ground.`,
                  steps: buildCannotHoldBuildingWalkthroughSteps(
                    r,
                    c,
                    reasons,
                    level,
                    'Cannot Hold Building',
                    remainingInTray
                  )
                });
                progress = true;
                break;
              }
            }
          }
          if (foundDisqualifiedCell) {
            break;
          }

          const reason: EliminationReason = {
            type: 'LINE_MUST_BE_FILLED',
            axis: 'row',
            index: r,
            needed: remainingNeeded,
            spotText,
            discText: ''
          };

          for (const c of openCandidates) {
            const prev = domains[r][c].size;
            const removedEmpty = domains[r][c].delete('empty');
            const removedRoad = domains[r][c].delete('road');
            if (removedEmpty || removedRoad) {
              progress = true;
              recordElimReason(r, c, 'empty', reason);
              recordElimReason(r, c, 'road', reason);

              if (domains[r][c].size === 1) {
                const locked = getLockedTile(domains[r][c])!;
                currentBoardGrid[r][c] = locked;
                recordLockIfNew(
                  r,
                  c,
                  prev,
                  quota === 1 ? 'Row Needs Building' : 'Row Full Building Forcing',
                  `${needText}, and ${spotText}`,
                  false
                );
              } else {
                currentBoardBuildingMarks[r][c] = true;
                const cellKey = `${r},${c}`;
                if (!recordedMarkedBuildingCells.has(cellKey)) {
                  recordedMarkedBuildingCells.add(cellKey);
                  const ruleName = 'Row Needs Building';
                  const msg = `${needText}, and ${spotText} — mark ${xy(r, c)} as a Building.`;
                  steps.push({
                    r,
                    c,
                    action: 'mark_building',
                    ruleName,
                    explanation: msg,
                    steps: [
                      {
                        title: ruleName,
                        message: msg,
                        highlightLine: { axis: 'row', index: r },
                        candidateCells: openCandidates.map((cc) => ({ r, c: cc })),
                        targetCell: { r, c },
                        hypotheticalPlacements: [
                          { r, c, tileType: 'building', style: 'target' }
                        ]
                      }
                    ]
                  });
                }
              }
            }
          }
        }
      }
    }

    for (let c = 0; c < size; c++) {
      const buildingCandidates: number[] = [];
      for (let r = 0; r < size; r++) {
        if (canBeAnyBuilding(domains[r][c])) buildingCandidates.push(r);
      }
      let placedInCol = 0;
      for (let r = 0; r < size; r++) {
        if (isBuilding(currentBoardGrid[r][c]) || currentBoardBuildingMarks[r][c]) {
          placedInCol++;
        }
      }
      const quota = level.colClues[c];
      const remainingNeeded = quota - placedInCol;

      if (remainingNeeded > 0) {
        const openCandidates = buildingCandidates.filter(
          (r) =>
            !isBuilding(currentBoardGrid[r][c]) &&
            !currentBoardBuildingMarks[r][c]
        );
        if (openCandidates.length === remainingNeeded) {
          const needText =
            placedInCol > 0
              ? remainingNeeded === 1
                ? `Column ${c + 1} needs 1 more building`
                : `Column ${c + 1} needs ${remainingNeeded} more buildings`
              : quota === 1
                ? `Column ${c + 1} needs 1 building`
                : `Column ${c + 1} needs ${quota} buildings`;

          const spotText =
            openCandidates.length === 1
              ? `${xy(openCandidates[0], c)} is its only valid spot`
              : `only ${openCandidates.map((rr) => xy(rr, c)).join(' and ')} can hold buildings`;

          // Check if any disqualified cell in this line should be explained first
          let foundDisqualifiedCell = false;
          for (let r = 0; r < size; r++) {
            const isObstacle = isFixedObstacle(level.initialGrid[r][c]);
            const isPlaced = currentBoardGrid[r][c] !== 'empty';
            const isMarked = playerMarks && playerMarks[r][c];
            if (!isObstacle && !isPlaced && !isMarked && !openCandidates.includes(r) && !canBeAnyBuilding(domains[r][c])) {
              const cellKey = `${r},${c}`;
              if (!recordedDisqualifiedCells.has(cellKey)) {
                recordedDisqualifiedCells.add(cellKey);
                foundDisqualifiedCell = true;
                const reasons = cellElimReasons[cellKey] ?? {};
                const points = getDetailedCellDisqualificationPoints(
                  r,
                  c,
                  reasons,
                  level,
                  remainingInTray
                );
                steps.push({
                  r,
                  c,
                  action: 'mark_empty',
                  ruleName: 'Cannot Hold Building',
                  explanation: `No building can fit at ${xy(r, c)} (${points.join('; ')}), so mark it as clear ground.`,
                  steps: buildCannotHoldBuildingWalkthroughSteps(
                    r,
                    c,
                    reasons,
                    level,
                    'Cannot Hold Building',
                    remainingInTray
                  )
                });
                progress = true;
                break;
              }
            }
          }
          if (foundDisqualifiedCell) {
            break;
          }

          const reason: EliminationReason = {
            type: 'LINE_MUST_BE_FILLED',
            axis: 'col',
            index: c,
            needed: remainingNeeded,
            spotText,
            discText: ''
          };

          for (const r of openCandidates) {
            const prev = domains[r][c].size;
            const removedEmpty = domains[r][c].delete('empty');
            const removedRoad = domains[r][c].delete('road');
            if (removedEmpty || removedRoad) {
              progress = true;
              recordElimReason(r, c, 'empty', reason);
              recordElimReason(r, c, 'road', reason);

              if (domains[r][c].size === 1) {
                const locked = getLockedTile(domains[r][c])!;
                currentBoardGrid[r][c] = locked;
                recordLockIfNew(
                  r,
                  c,
                  prev,
                  quota === 1 ? 'Column Needs Building' : 'Column Full Building Forcing',
                  `${needText}, and ${spotText}`,
                  false
                );
              } else {
                currentBoardBuildingMarks[r][c] = true;
                const cellKey = `${r},${c}`;
                if (!recordedMarkedBuildingCells.has(cellKey)) {
                  recordedMarkedBuildingCells.add(cellKey);
                  const ruleName = 'Column Needs Building';
                  const msg = `${needText}, and ${spotText} — mark ${xy(r, c)} as a Building.`;
                  steps.push({
                    r,
                    c,
                    action: 'mark_building',
                    ruleName,
                    explanation: msg,
                    steps: [
                      {
                        title: ruleName,
                        message: msg,
                        highlightLine: { axis: 'col', index: c },
                        candidateCells: openCandidates.map((rr) => ({ r: rr, c })),
                        targetCell: { r, c },
                        hypotheticalPlacements: [
                          { r, c, tileType: 'building', style: 'target' }
                        ]
                      }
                    ]
                  });
                }
              }
            }
          }
        }
      }
    }

    // --- RULE 6: Inventory Exhaustion & Hidden Singles ---
    for (const pType of PLACEABLE_TYPES) {
      const targetCount = level.inventory[pType] ?? 0;
      if (targetCount === 0) continue;

      const confirmedCells: Coord[] = [];
      const candidateCells: Coord[] = [];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (getLockedTile(domains[r][c]) === pType) {
            confirmedCells.push({ r, c });
          }
          if (domains[r][c].has(pType)) {
            candidateCells.push({ r, c });
          }
        }
      }

      if (confirmedCells.length === targetCount) {
        for (const cell of candidateCells) {
          if (getLockedTile(domains[cell.r][cell.c]) !== pType) {
            const prev = domains[cell.r][cell.c].size;
            domains[cell.r][cell.c].delete(pType);
            const elimReason: EliminationReason = {
              type: 'INVENTORY_EXHAUSTED',
              tileType: pType,
              count: targetCount
            };
            recordElimReason(
              cell.r,
              cell.c,
              pType,
              elimReason
            );
            progress = true;
            recordLockIfNew(
              cell.r,
              cell.c,
              prev,
              'Inventory Complete',
              `All ${targetCount} ${formatTileName(pType)} tile(s) have already been placed.`
            );
          }
        }
      }

      if (candidateCells.length === targetCount) {
        for (const cell of candidateCells) {
          const dom = domains[cell.r][cell.c];
          if (dom.size > 1) {
            const prev = dom.size;
            dom.clear();
            dom.add(pType);
            progress = true;
            recordLockIfNew(
              cell.r,
              cell.c,
              prev,
              'Only Remaining Spot',
              `${xy(cell.r, cell.c)} is the only remaining valid spot on the board for the required ${formatTileName(pType)}.`,
              true
            );
          }
        }
      }
    }

    // --- RULE 7: Road Distance & Unique Road Network Deduction ---
    if (hasTownHall) {
      const thCandidates: Coord[] = [];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (domains[r][c].has('town_hall')) thCandidates.push({ r, c });
        }
      }

      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          for (const bType of ['woodcutter', 'farm'] as const) {
            if (!domains[r][c].has(bType)) continue;
            const canReachAnyTH = thCandidates.some(
              (th) =>
                shortestPossibleRoadDistance(domains, r, c, th.r, th.c) <=
                maxRoads
            );
            if (!canReachAnyTH) {
              const prev = domains[r][c].size;
              domains[r][c].delete(bType);
              const elimReason: EliminationReason = {
                type: 'TOO_FAR_FROM_TOWN_HALL',
                maxRoads,
                townHallCoord: thCandidates.length === 1 ? thCandidates[0] : undefined
              };
              recordElimReason(r, c, bType, elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Road Distance Limit',
                `A ${formatTileName(bType)} at ${xy(r, c)} cannot reach the Town Hall within ${maxRoads} Road tile(s).`
              );
            }
          }
        }
      }

      if (!progress) {
        const placedSources: { r: number; c: number; type: TileType }[] = [];
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            const isRoad =
              (domains[r][c].size === 1 && domains[r][c].has('road')) ||
              (startingGrid && startingGrid[r][c] === 'road');
            if (isRoad) {
              placedSources.push({ r, c, type: 'road' });
            } else if (
              startingGrid &&
              (startingGrid[r][c] === 'woodcutter' ||
                startingGrid[r][c] === 'farm')
            ) {
              placedSources.push({ r, c, type: startingGrid[r][c] });
            }
          }
        }

        bottleneckLoop: for (const src of placedSources) {
          const touchesTH = thCandidates.some(
            (th) =>
              (src.r === th.r && src.c === th.c) ||
              Math.abs(src.r - th.r) + Math.abs(src.c - th.c) === 1
          );
          if (touchesTH) continue;

          const ortho = getOrthoNeighbors(size, src.r, src.c);
          const roadNeighbors = ortho.filter(
            (n) => domains[n.r][n.c].has('road') && domains[n.r][n.c].size > 1
          );

          for (const cand of roadNeighbors) {
            const q: Coord[] = [{ r: src.r, c: src.c }];
            const visited = new Set<string>([`${src.r},${src.c}`]);
            let canReachTH = false;

            while (q.length > 0) {
              const curr = q.shift()!;
              for (const th of thCandidates) {
                if (
                  (curr.r === th.r && curr.c === th.c) ||
                  Math.abs(curr.r - th.r) + Math.abs(curr.c - th.c) === 1
                ) {
                  canReachTH = true;
                  break;
                }
              }
              if (canReachTH) break;

              for (const n of getOrthoNeighbors(size, curr.r, curr.c)) {
                if (n.r === cand.r && n.c === cand.c) continue;
                const nKey = `${n.r},${n.c}`;
                if (visited.has(nKey)) continue;

                if (domains[n.r][n.c].has('road')) {
                  visited.add(nKey);
                  q.push(n);
                }
              }
            }

            if (!canReachTH) {
              const prev = domains[cand.r][cand.c].size;
              domains[cand.r][cand.c].clear();
              domains[cand.r][cand.c].add('road');
              progress = true;

              const otherNeighbors = roadNeighbors.filter(
                (n) => n.r !== cand.r || n.c !== cand.c
              );
              const customSteps: HintStep[] = [
                {
                  title: 'Required Road Path',
                  message:
                    otherNeighbors.length > 0
                      ? `Every valid Road path from the ${formatTileName(src.type)} at ${xy(src.r, src.c)} to the Town Hall must pass through ${xy(cand.r, cand.c)}.`
                      : `The ${formatTileName(src.type)} at ${xy(src.r, src.c)} must connect to the Town Hall through ${xy(cand.r, cand.c)}.`,
                  focusCells: [{ r: src.r, c: src.c }],
                  discardedCells: otherNeighbors.length > 0 ? otherNeighbors : undefined,
                  targetCell: cand,
                  hypotheticalPlacements: [
                    { r: cand.r, c: cand.c, tileType: 'road', style: 'target' }
                  ]
                }
              ];

              recordLockIfNew(
                cand.r,
                cand.c,
                prev,
                'Required Road Path',
                `The ${formatTileName(src.type)} at ${xy(src.r, src.c)} must connect to the Town Hall, and every valid path must pass through ${xy(cand.r, cand.c)}.`,
                true,
                customSteps
              );
              break bottleneckLoop;
            }
          }
        }
      }

      let allBuildingsLocked = true;
      for (const b of BUILDING_TYPES) {
        let count = 0;
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            if (getLockedTile(domains[r][c]) === b) count++;
          }
        }
        if (count !== level.inventory[b]) {
          allBuildingsLocked = false;
          break;
        }
      }

      if (allBuildingsLocked) {
        const partialGrid: TileType[][] = domains.map((row) =>
          row.map((d) => {
            const locked = getLockedTile(d);
            if (locked && locked !== 'road') return locked;
            return 'empty';
          })
        );
        const validNetworks = findValidRoadNetworksForBuildings(
          partialGrid,
          maxRoads,
          4
        ).filter((net) => {
          const netSet = new Set(net.map((c) => `${c.r},${c.c}`));
          for (let r = 0; r < size; r++) {
            for (let c = 0; c < size; c++) {
              const key = `${r},${c}`;
              if (netSet.has(key) && !domains[r][c].has('road')) return false;
              if (!netSet.has(key) && getLockedTile(domains[r][c]) === 'road') {
                return false;
              }
            }
          }
          return true;
        });

        if (validNetworks.length > 0) {
          for (let r = 0; r < size; r++) {
            for (let c = 0; c < size; c++) {
              if (domains[r][c].size <= 1) continue;
              const inAll = validNetworks.every((net) =>
                net.some((cell) => cell.r === r && cell.c === c)
              );
              const inNone = validNetworks.every(
                (net) => !net.some((cell) => cell.r === r && cell.c === c)
              );
              if (inAll && domains[r][c].has('road')) {
                const prev = domains[r][c].size;
                domains[r][c].clear();
                domains[r][c].add('road');
                progress = true;
                recordLockIfNew(
                  r,
                  c,
                  prev,
                  'Required Road Path',
                  `${xy(r, c)} is required to connect the village buildings to the Town Hall within ${maxRoads} Road tile(s).`,
                  true
                );
              } else if (inNone && domains[r][c].has('road')) {
                const prev = domains[r][c].size;
                domains[r][c].delete('road');
                const elimReason: EliminationReason = {
                  type: 'NOT_ON_ROAD_PATH'
                };
                recordElimReason(r, c, 'road', elimReason);
                progress = true;
                recordLockIfNew(
                  r,
                  c,
                  prev,
                  'Unneeded for Road Path',
                  `${xy(r, c)} is not part of the ${maxRoads}-tile Road path to the Town Hall.`,
                  true
                );
              }
            }
          }
        }
      }
    }

    // --- RULE 7.5: Mark Cells Where No Buildings Fit ---
    // Before falling back to multi-step proof-by-contradiction lookahead,
    // check if any unplaced, unmarked cells have had all village building types eliminated.
    // If so, prompt the player to mark that cell as clear ground (Grass),
    // which simplifies the board and often reveals direct line-filling placements naturally!
    if (!progress) {
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          const cellKey = `${r},${c}`;
          const isObstacle = isFixedObstacle(level.initialGrid[r][c]);
          const isPlaced = startingGrid && startingGrid[r][c] !== 'empty';
          const isMarked = playerMarks && playerMarks[r][c];
          if (
            !isObstacle &&
            !isPlaced &&
            !isMarked &&
            domains[r][c].size > 1 &&
            !recordedDisqualifiedCells.has(cellKey)
          ) {
            if (!canBeAnyBuilding(domains[r][c])) {
              recordedDisqualifiedCells.add(cellKey);
              const reasons = cellElimReasons[cellKey] ?? {};
              const points = getDetailedCellDisqualificationPoints(
                r,
                c,
                reasons,
                level,
                remainingInTray
              );
              const ruleName = 'No Buildings Fit';
              const explanation = `No building can fit at ${xy(r, c)} (${points.join('; ')}), so mark it as clear ground.`;

              steps.push({
                r,
                c,
                action: 'mark_empty',
                ruleName,
                explanation,
                steps: buildCannotHoldBuildingWalkthroughSteps(
                  r,
                  c,
                  reasons,
                  level,
                  ruleName,
                  remainingInTray
                )
              });
              progress = true;
              break;
            }
          }
        }
        if (progress) break;
      }
    }

    // --- RULE 7.8: Generic Building Foundation Deduction ---
    // If no concrete tile was locked to size 1, but we know a cell must contain a building,
    // prompt the player to mark it as a Building foundation!
    if (!progress) {
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          const isObstacle = isFixedObstacle(level.initialGrid[r][c]);
          const isPlaced = startingGrid && startingGrid[r][c] !== 'empty';
          const isMarkedBuilding = playerBuildingMarks && playerBuildingMarks[r][c];

          const cellKey = `${r},${c}`;
          if (
            !isObstacle &&
            !isPlaced &&
            !isMarkedBuilding &&
            domains[r][c].size > 1 &&
            !recordedMarkedBuildingCells.has(cellKey) &&
            mustBeBuilding(domains[r][c])
          ) {
            recordedMarkedBuildingCells.add(cellKey);
            currentBoardBuildingMarks[r][c] = true;
            const emptyReasonObj = cellElimReasons[cellKey]?.['empty'];
            const emptyReason = emptyReasonObj
              ? formatEliminationReason(r, c, 'empty', emptyReasonObj)
              : 'quota requirements force a building here';

            let ruleName = 'Building Foundation';
            let axis: { axis: 'row' | 'col'; index: number } | undefined = undefined;
            if (emptyReasonObj && typeof emptyReasonObj !== 'string') {
              if (emptyReasonObj.type === 'LINE_MUST_BE_FILLED') {
                ruleName =
                  emptyReasonObj.axis === 'row'
                    ? 'Row Needs Building'
                    : 'Column Needs Building';
                axis = { axis: emptyReasonObj.axis, index: emptyReasonObj.index };
              }
            } else {
              if (emptyReason.includes('Column')) {
                ruleName = 'Column Needs Building';
                axis = { axis: 'col', index: c };
              } else if (emptyReason.includes('Row')) {
                ruleName = 'Row Needs Building';
                axis = { axis: 'row', index: r };
              }
            }

            const foundationSteps: HintStep[] =
              emptyReasonObj &&
              typeof emptyReasonObj !== 'string' &&
              emptyReasonObj.type === 'CONTRADICTION' &&
              emptyReasonObj.details
                ? [
                    ...buildContradictionWalkthroughSlides(
                      r,
                      c,
                      'empty',
                      emptyReasonObj.details,
                      ruleName
                    ),
                    {
                      title: ruleName,
                      message: `So ${xy(r, c)} must hold a building — mark it as a Building.`,
                      highlightLine: axis,
                      targetCell: { r, c },
                      hypotheticalPlacements: [
                        { r, c, tileType: 'building', style: 'target' }
                      ]
                    }
                  ]
                : [
                    {
                      title: ruleName,
                      message: `${emptyReason} — mark ${xy(r, c)} as a Building.`,
                      highlightLine: axis,
                      targetCell: { r, c },
                      hypotheticalPlacements: [
                        { r, c, tileType: 'building', style: 'target' }
                      ]
                    }
                  ];

            steps.push({
              r,
              c,
              action: 'mark_building',
              ruleName,
              explanation: `${emptyReason}. Mark ${xy(r, c)} as a Building.`,
              steps: foundationSteps
            });
            progress = true;
            break;
          }
        }
        if (progress) break;
      }
    }

    // --- RULE 8: Specific Contradiction Lookahead (Bounded to 1–2 Waves) ---
    if (!progress) {
      outerLookahead: for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (domains[r][c].size <= 1) continue;
          for (const candidate of Array.from(domains[r][c])) {
            const contradictionDetails = findSpecificAssignmentContradiction(
              domains,
              level,
              r,
              c,
              candidate
            );
            if (contradictionDetails !== null) {
              lookaheadCount++;
              const prev = domains[r][c].size;
              domains[r][c].delete(candidate);
              lookaheadEliminatedCells.add(`${r},${c}`);
              const elimReason: EliminationReason = {
                type: 'CONTRADICTION',
                contradiction: contradictionDetails.summary,
                details: contradictionDetails
              };
              recordElimReason(r, c, candidate, elimReason);
              progress = true;
              recordLockIfNew(
                r,
                c,
                prev,
                'Logical Elimination',
                candidate === 'empty'
                  ? `${xy(r, c)} cannot be empty because ${contradictionDetails.summary}.`
                  : `${xy(r, c)} cannot be ${formatTileName(candidate)} because ${contradictionDetails.summary}.`,
                false
              );
              break outerLookahead;
            }
          }
        }
      }
    }
  }

  const solved = domains.every((row) => row.every((dom) => dom.size === 1));

  return {
    solved,
    steps,
    finalDomains: domains,
    lookaheadCount
  };
}

/**
 * Tests if setting (testR, testC) = candidate leads to a direct logical contradiction
 * within at most 2 causal propagation waves, and returns structured "What-If" walkthrough steps.
 */
function findSpecificAssignmentContradiction(
  baseDomains: Set<TileType>[][],
  level: LevelDefinition,
  testR: number,
  testC: number,
  candidate: TileType
): ContradictionDetails | null {
  const size = level.size;
  const domains: Set<TileType>[][] = baseDomains.map((row) =>
    row.map((s) => new Set(s))
  );
  domains[testR][testC] = new Set([candidate]);

  const everyFarmNeedsWindmill =
    (level.inventory.windmill ?? 0) > 0 &&
    level.inventory.windmill === level.inventory.farm;

  interface ForcedStep {
    text: string;
    targetR: number;
    targetC: number;
  }
  const forcedSteps: ForcedStep[] = [];
  const waveSteps: ContradictionWaveStep[] = [];
  const recordedStepKeys = new Set<string>();
  const causalRows = new Set<number>([testR]);
  const causalCols = new Set<number>([testC]);
  const causalCells = new Set<string>([`${testR},${testC}`]);

  const markCellCausal = (r: number, c: number) => {
    causalRows.add(r);
    causalCols.add(c);
    causalCells.add(`${r},${c}`);
  };

  const addWaveStep = (key: string, step: ContradictionWaveStep) => {
    if (recordedStepKeys.has(key)) return;
    recordedStepKeys.add(key);
    waveSteps.push(step);
  };

  const selectWalkthroughSteps = (
    conflictRow?: number,
    conflictCol?: number
  ): ContradictionWaveStep[] => {
    if (waveSteps.length === 0) return [];
    // Prioritize steps directly affecting the contradicting row/column so irrelevant
    // side-effects (like another line filling up) don't crowd out the real cause.
    const directConflictSteps = waveSteps.filter(
      (s) =>
        (conflictRow !== undefined && s.affectedRows.includes(conflictRow)) ||
        (conflictCol !== undefined && s.affectedCols.includes(conflictCol))
    );
    if (directConflictSteps.length > 0) {
      return directConflictSteps.slice(0, 3);
    }
    const relevant = waveSteps.filter(
      (s) =>
        s.affectedRows.includes(testR) ||
        s.affectedCols.includes(testC)
    );
    const chosen = relevant.length > 0 ? relevant : waveSteps;
    return chosen.slice(0, 2);
  };

  const makeDetails = (
    wave: number,
    summary: string,
    contradictionMessage: string,
    contradictionCells?: Coord[],
    contradictionLine?: { axis: 'row' | 'col'; index: number }
  ): ContradictionDetails => {
    const conflictRow =
      contradictionLine?.axis === 'row'
        ? contradictionLine.index
        : contradictionLine
          ? undefined
          : contradictionCells?.[0]?.r;
    const conflictCol =
      contradictionLine?.axis === 'col'
        ? contradictionLine.index
        : contradictionLine
          ? undefined
          : contradictionCells?.[0]?.c;
    const walkthroughSteps = selectWalkthroughSteps(conflictRow, conflictCol);
    return {
      summary,
      waveCount: wave,
      walkthroughSteps,
      contradictionMessage,
      contradictionCells,
      contradictionLine
    };
  };

  const MAX_LOOKAHEAD_WAVES = 2;
  let changed = true;
  let wave = 0;

  while (changed && wave < MAX_LOOKAHEAD_WAVES) {
    wave++;
    changed = false;

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (domains[r][c].size === 0) {
          return makeDetails(
            wave,
            `${xy(r, c)} would have no valid tile options left`,
            `Wait — that leaves ${xy(r, c)} with no valid tile options at all!`,
            [{ r, c }]
          );
        }
      }
    }

    // 1. Row building count bounds
    for (let r = 0; r < size; r++) {
      let minB = 0;
      let maxB = 0;
      const mustCoords: Coord[] = [];
      for (let c = 0; c < size; c++) {
        if (mustBeBuilding(domains[r][c])) {
          minB++;
          mustCoords.push({ r, c });
        }
        if (canBeAnyBuilding(domains[r][c])) maxB++;
      }
      if (minB > level.rowClues[r]) {
        const relevant = forcedSteps.filter((s) => s.targetR === r);
        const stepsToUse = relevant.length > 0 ? relevant : forcedSteps;
        let summary = `Row ${r + 1} would exceed its limit of ${level.rowClues[r]} building(s)`;
        if (stepsToUse.length > 0) {
          const fillCol =
            candidate === 'town_hall' || isBuilding(candidate)
              ? `fill Column ${testC + 1}, `
              : '';
          const otherMustCols: number[] = [];
          for (let cc = 0; cc < size; cc++) {
            if (
              mustBeBuilding(domains[r][cc]) &&
              !stepsToUse.some((s) => s.targetC === cc && s.targetR === r)
            ) {
              otherMustCols.push(cc);
            }
          }
          if (otherMustCols.length > 0) {
            const names = otherMustCols.map((cc) => {
              const alreadyLocked = getLockedTile(baseDomains[r][cc]);
              if (alreadyLocked && isBuilding(alreadyLocked)) {
                return `${formatTileName(alreadyLocked)} at ${xy(r, cc)}`;
              }
              return `${xy(r, cc)} (needed for Column ${cc + 1})`;
            });
            summary = `${fillCol}${stepsToUse.map((s) => s.text).join(', ')}. Along with ${names.join(' and ')}, Row ${r + 1} would have ${minB} buildings, exceeding its limit of ${level.rowClues[r]} building(s)`;
          } else {
            summary = `${fillCol}${stepsToUse.map((s) => s.text).join(', ')}, which causes Row ${r + 1} to exceed its limit of ${level.rowClues[r]} building(s)`;
          }
        }
        return makeDetails(
          wave,
          summary,
          `Row ${r + 1} would have ${plural(minB, 'building')}, exceeding its limit of ${level.rowClues[r]}.`,
          mustCoords,
          { axis: 'row', index: r }
        );
      }
      if (maxB < level.rowClues[r]) {
        let alreadyPlacedInRow = 0;
        for (let cc = 0; cc < size; cc++) {
          const lockedBase = getLockedTile(baseDomains[r][cc]);
          if (lockedBase && isBuilding(lockedBase)) alreadyPlacedInRow++;
        }
        const remNeeded = level.rowClues[r] - alreadyPlacedInRow;
        const remSpots = Math.max(0, maxB - alreadyPlacedInRow);
        const msg =
          alreadyPlacedInRow > 0
            ? `Row ${r + 1} still needs ${plural(remNeeded, 'more building')}, but only ${plural(remSpots, 'spot')} would be left.`
            : `Row ${r + 1} needs ${plural(level.rowClues[r], 'building')}, but only ${plural(maxB, 'spot')} would be left.`;
        return makeDetails(
          wave,
          `Row ${r + 1} wouldn't have enough valid spots left for ${plural(level.rowClues[r], 'building')}`,
          msg,
          [{ r: testR, c: testC }],
          { axis: 'row', index: r }
        );
      }
      if (minB === level.rowClues[r]) {
        const isRowCausal = causalRows.has(r);
        const clearedInRow: Coord[] = [];
        for (let c = 0; c < size; c++) {
          if (
            !mustBeBuilding(domains[r][c]) &&
            canBeAnyBuilding(domains[r][c]) &&
            removeBuildingsFromDomain(domains[r][c])
          ) {
            changed = true;
            clearedInRow.push({ r, c });
            if (isRowCausal) markCellCausal(r, c);
          }
        }
        if (isRowCausal && clearedInRow.length > 0) {
          addWaveStep(`row-full-${r}`, {
            message:
              clearedInRow.length === 1
                ? `That fills Row ${r + 1} (limit ${level.rowClues[r]}), clearing ${xy(clearedInRow[0].r, clearedInRow[0].c)}.`
                : `That fills Row ${r + 1} (limit ${level.rowClues[r]}), clearing the rest of Row ${r + 1}.`,
            placements: clearedInRow.map((p) => ({
              r: p.r,
              c: p.c,
              tileType: 'empty'
            })),
            focusCells: clearedInRow,
            highlightLine: { axis: 'row', index: r },
            affectedRows: [r],
            affectedCols: clearedInRow.map((p) => p.c)
          });
        }
      }
      if (maxB === level.rowClues[r]) {
        const isRowCausal = causalRows.has(r);
        const forcedInRow: Coord[] = [];
        for (let c = 0; c < size; c++) {
          if (canBeAnyBuilding(domains[r][c]) && !mustBeBuilding(domains[r][c])) {
            const remE = domains[r][c].delete('empty');
            const remR = domains[r][c].delete('road');
            if (remE || remR) {
              changed = true;
              forcedInRow.push({ r, c });
              if (isRowCausal) markCellCausal(r, c);
            }
          }
        }
        if (isRowCausal && forcedInRow.length > 0) {
          addWaveStep(`row-force-${r}`, {
            message: `Row ${r + 1} needs ${plural(level.rowClues[r], 'building')}, forcing ${joinNames(forcedInRow.map((p) => xy(p.r, p.c)), 'and')} to hold a building.`,
            placements: forcedInRow.map((p) => ({
              r: p.r,
              c: p.c,
              tileType: getLockedTile(domains[p.r][p.c]) ?? 'building'
            })),
            focusCells: forcedInRow,
            highlightLine: { axis: 'row', index: r },
            affectedRows: [r],
            affectedCols: forcedInRow.map((p) => p.c)
          });
        }
      }
    }

    // 2. Column building count bounds
    for (let c = 0; c < size; c++) {
      let minB = 0;
      let maxB = 0;
      const mustCoords: Coord[] = [];
      for (let r = 0; r < size; r++) {
        if (mustBeBuilding(domains[r][c])) {
          minB++;
          mustCoords.push({ r, c });
        }
        if (canBeAnyBuilding(domains[r][c])) maxB++;
      }
      if (minB > level.colClues[c]) {
        const relevant = forcedSteps.filter((s) => s.targetC === c);
        const stepsToUse = relevant.length > 0 ? relevant : forcedSteps;
        let summary = `Column ${c + 1} would exceed its limit of ${level.colClues[c]} building(s)`;
        if (stepsToUse.length > 0) {
          const fillRow =
            candidate === 'town_hall' || isBuilding(candidate)
              ? `fill Row ${testR + 1}, `
              : '';
          const otherMustRows: number[] = [];
          for (let rr = 0; rr < size; rr++) {
            if (
              mustBeBuilding(domains[rr][c]) &&
              !stepsToUse.some((s) => s.targetR === rr && s.targetC === c)
            ) {
              otherMustRows.push(rr);
            }
          }
          if (otherMustRows.length > 0) {
            const names = otherMustRows.map((rr) => {
              const alreadyLocked = getLockedTile(baseDomains[rr][c]);
              if (alreadyLocked && isBuilding(alreadyLocked)) {
                return `${formatTileName(alreadyLocked)} at ${xy(rr, c)}`;
              }
              return `${xy(rr, c)} (needed for Row ${rr + 1})`;
            });
            summary = `${fillRow}${stepsToUse.map((s) => s.text).join(', ')}. Along with ${names.join(' and ')}, Column ${c + 1} would have ${minB} buildings, exceeding its limit of ${level.colClues[c]} building(s)`;
          } else {
            summary = `${fillRow}${stepsToUse.map((s) => s.text).join(', ')}, which causes Column ${c + 1} to exceed its limit of ${level.colClues[c]} building(s)`;
          }
        }
        return makeDetails(
          wave,
          summary,
          `Column ${c + 1} would have ${plural(minB, 'building')}, exceeding its limit of ${level.colClues[c]}.`,
          mustCoords,
          { axis: 'col', index: c }
        );
      }
      if (maxB < level.colClues[c]) {
        let alreadyPlacedInCol = 0;
        for (let rr = 0; rr < size; rr++) {
          const lockedBase = getLockedTile(baseDomains[rr][c]);
          if (lockedBase && isBuilding(lockedBase)) alreadyPlacedInCol++;
        }
        const remNeeded = level.colClues[c] - alreadyPlacedInCol;
        const remSpots = Math.max(0, maxB - alreadyPlacedInCol);
        const msg =
          alreadyPlacedInCol > 0
            ? `Column ${c + 1} still needs ${plural(remNeeded, 'more building')}, but only ${plural(remSpots, 'spot')} would be left.`
            : `Column ${c + 1} needs ${plural(level.colClues[c], 'building')}, but only ${plural(maxB, 'spot')} would be left.`;
        return makeDetails(
          wave,
          `Column ${c + 1} wouldn't have enough valid spots left for ${plural(level.colClues[c], 'building')}`,
          msg,
          [{ r: testR, c: testC }],
          { axis: 'col', index: c }
        );
      }
      if (minB === level.colClues[c]) {
        const isColCausal = causalCols.has(c);
        const clearedInCol: Coord[] = [];
        for (let r = 0; r < size; r++) {
          if (
            !mustBeBuilding(domains[r][c]) &&
            canBeAnyBuilding(domains[r][c]) &&
            removeBuildingsFromDomain(domains[r][c])
          ) {
            changed = true;
            clearedInCol.push({ r, c });
            if (isColCausal) markCellCausal(r, c);
          }
        }
        if (isColCausal && clearedInCol.length > 0) {
          addWaveStep(`col-full-${c}`, {
            message:
              clearedInCol.length === 1
                ? `That fills Column ${c + 1} (limit ${level.colClues[c]}), clearing ${xy(clearedInCol[0].r, clearedInCol[0].c)}.`
                : `That fills Column ${c + 1} (limit ${level.colClues[c]}), clearing the rest of Column ${c + 1}.`,
            placements: clearedInCol.map((p) => ({
              r: p.r,
              c: p.c,
              tileType: 'empty'
            })),
            focusCells: clearedInCol,
            highlightLine: { axis: 'col', index: c },
            affectedRows: clearedInCol.map((p) => p.r),
            affectedCols: [c]
          });
        }
      }
      if (maxB === level.colClues[c]) {
        const isColCausal = causalCols.has(c);
        const forcedInCol: Coord[] = [];
        for (let r = 0; r < size; r++) {
          if (canBeAnyBuilding(domains[r][c]) && !mustBeBuilding(domains[r][c])) {
            const remE = domains[r][c].delete('empty');
            const remR = domains[r][c].delete('road');
            if (remE || remR) {
              changed = true;
              forcedInCol.push({ r, c });
              if (isColCausal) markCellCausal(r, c);
            }
          }
        }
        if (isColCausal && forcedInCol.length > 0) {
          addWaveStep(`col-force-${c}`, {
            message: `Column ${c + 1} needs ${plural(level.colClues[c], 'building')}, forcing ${joinNames(forcedInCol.map((p) => xy(p.r, p.c)), 'and')} to hold a building.`,
            placements: forcedInCol.map((p) => ({
              r: p.r,
              c: p.c,
              tileType: getLockedTile(domains[p.r][p.c]) ?? 'building'
            })),
            focusCells: forcedInCol,
            highlightLine: { axis: 'col', index: c },
            affectedRows: forcedInCol.map((p) => p.r),
            affectedCols: [c]
          });
        }
      }
    }

    // 3. Adjacency & locked propagation
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const dom = domains[r][c];
        if (dom.size === 0) {
          return makeDetails(
            wave,
            `${xy(r, c)} would have no valid tile options left`,
            `Wait — that leaves ${xy(r, c)} with no valid tile options at all!`,
            [{ r, c }]
          );
        }
        const ortho = getOrthoNeighbors(size, r, c);
        const surr8 = getSurrounding8Neighbors(size, r, c);
        const hadBuildingBeforeAdj = canBeAnyBuilding(dom);
        let lastPrunedBuilding: BuildingType | null = null;

        if (
          dom.has('woodcutter') &&
          (!ortho.some((n) => domains[n.r][n.c].has('tree')) ||
            !ortho.some((n) => domains[n.r][n.c].has('house')))
        ) {
          dom.delete('woodcutter');
          lastPrunedBuilding = 'woodcutter';
          changed = true;
        }
        if (
          dom.has('house') &&
          !ortho.some(
            (n) =>
              domains[n.r][n.c].has('woodcutter') ||
              domains[n.r][n.c].has('farm')
          )
        ) {
          dom.delete('house');
          lastPrunedBuilding = 'house';
          changed = true;
        }
        if (
          dom.has('farm') &&
          (!ortho.some((n) => domains[n.r][n.c].has('house')) ||
            (everyFarmNeedsWindmill &&
              !ortho.some((n) => domains[n.r][n.c].has('windmill'))))
        ) {
          dom.delete('farm');
          lastPrunedBuilding = 'farm';
          changed = true;
        }
        if (
          dom.has('windmill') &&
          !ortho.some((n) => domains[n.r][n.c].has('farm'))
        ) {
          dom.delete('windmill');
          lastPrunedBuilding = 'windmill';
          changed = true;
        }
        if (
          dom.has('town_hall') &&
          surr8.some(
            (n) =>
              domains[n.r][n.c].has('tree') ||
              domains[n.r][n.c].has('rock') ||
              mustBeBuilding(domains[n.r][n.c])
          )
        ) {
          dom.delete('town_hall');
          lastPrunedBuilding = 'town_hall';
          changed = true;
        }

        if (
          hadBuildingBeforeAdj &&
          !canBeAnyBuilding(dom) &&
          lastPrunedBuilding &&
          surr8.some((n) => causalCells.has(`${n.r},${n.c}`))
        ) {
          markCellCausal(r, c);
          const adjReasonMsg =
            lastPrunedBuilding === 'windmill'
              ? `Without an adjacent Farm, ${xy(r, c)} can't be a Windmill either — leaving no valid building there.`
              : lastPrunedBuilding === 'farm'
                ? `Without a valid adjacent partner, ${xy(r, c)} can't be a Farm — leaving no valid building there.`
                : lastPrunedBuilding === 'house'
                  ? `Without an adjacent Woodcutter or Farm, ${xy(r, c)} can't be a House — leaving no valid building there.`
                  : lastPrunedBuilding === 'woodcutter'
                    ? `Without an adjacent House, ${xy(r, c)} can't be a Woodcutter — leaving no valid building there.`
                    : `With its perimeter blocked, ${xy(r, c)} can't be a Town Hall — leaving no valid building there.`;
          addWaveStep(`adj-clear-${r},${c}`, {
            message: adjReasonMsg,
            placements: [{ r, c, tileType: 'empty' }],
            focusCells: [{ r, c }],
            affectedRows: [r],
            affectedCols: [c]
          });
        }

        const locked = getLockedTile(dom);
        if (locked === 'tree') {
          const wcNeighbors = ortho.filter((n) =>
            domains[n.r][n.c].has('woodcutter')
          );
          if (wcNeighbors.length === 0) {
            return makeDetails(
              wave,
              `the Tree at ${xy(r, c)} would have no valid spot for its required Woodcutter`,
              `Contradiction! The Tree at ${xy(r, c)} would have no valid adjacent spot left for its required Woodcutter.`,
              [{ r, c }]
            );
          }
          if (wcNeighbors.length === 1) {
            const target = wcNeighbors[0];
            if (domains[target.r][target.c].size > 1) {
              domains[target.r][target.c].clear();
              domains[target.r][target.c].add('woodcutter');
              changed = true;
              markCellCausal(target.r, target.c);
              addWaveStep(`tree-wc-${r},${c}`, {
                message: `Then the Tree at ${xy(r, c)} would force its Woodcutter into ${xy(target.r, target.c)}.`,
                placements: [{ r: target.r, c: target.c, tileType: 'woodcutter' }],
                focusCells: [{ r, c }, target],
                affectedRows: [r, target.r],
                affectedCols: [c, target.c]
              });
            }
          }
        }

        if (locked === 'woodcutter' || locked === 'farm') {
          const houseNeighbors = ortho.filter((n) =>
            domains[n.r][n.c].has('house')
          );
          if (houseNeighbors.length === 0) {
            return makeDetails(
              wave,
              `the ${formatTileName(locked)} at ${xy(r, c)} would have no valid spot for its required House`,
              `Contradiction! The ${formatTileName(locked)} at ${xy(r, c)} would have no valid adjacent spot left for its required House.`,
              [{ r, c }]
            );
          }
          if (houseNeighbors.length === 1) {
            const target = houseNeighbors[0];
            if (domains[target.r][target.c].size > 1) {
              domains[target.r][target.c].clear();
              domains[target.r][target.c].add('house');
              changed = true;
              markCellCausal(target.r, target.c);
              forcedSteps.push({
                text: `forcing ${formatTileName(locked)} at ${xy(r, c)}'s House into ${xy(target.r, target.c)}`,
                targetR: target.r,
                targetC: target.c
              });
              addWaveStep(`need-house-${r},${c}`, {
                message: `Then the ${formatTileName(locked)} at ${xy(r, c)} would force its required House into ${xy(target.r, target.c)}.`,
                placements: [{ r: target.r, c: target.c, tileType: 'house' }],
                focusCells: [{ r, c }, target],
                affectedRows: [r, target.r],
                affectedCols: [c, target.c]
              });
            }
          }
        }

        if (locked === 'farm' && everyFarmNeedsWindmill) {
          const wmNeighbors = ortho.filter((n) =>
            domains[n.r][n.c].has('windmill')
          );
          if (wmNeighbors.length === 0) {
            return makeDetails(
              wave,
              `the Farm at ${xy(r, c)} would have no valid spot for its required Windmill`,
              `Contradiction! The Farm at ${xy(r, c)} would have no valid adjacent spot left for its required Windmill.`,
              [{ r, c }]
            );
          }
          if (wmNeighbors.length === 1) {
            const target = wmNeighbors[0];
            if (domains[target.r][target.c].size > 1) {
              domains[target.r][target.c].clear();
              domains[target.r][target.c].add('windmill');
              changed = true;
              markCellCausal(target.r, target.c);
              forcedSteps.push({
                text: `forcing Farm at ${xy(r, c)}'s Windmill into ${xy(target.r, target.c)}`,
                targetR: target.r,
                targetC: target.c
              });
              addWaveStep(`need-wm-${r},${c}`, {
                message: `Then the Farm at ${xy(r, c)} would force its required Windmill into ${xy(target.r, target.c)}.`,
                placements: [{ r: target.r, c: target.c, tileType: 'windmill' }],
                focusCells: [{ r, c }, target],
                affectedRows: [r, target.r],
                affectedCols: [c, target.c]
              });
            }
          }
        }

        if (locked === 'windmill') {
          const farmNeighbors = ortho.filter((n) =>
            domains[n.r][n.c].has('farm')
          );
          if (farmNeighbors.length === 0) {
            return makeDetails(
              wave,
              `the Windmill at ${xy(r, c)} would have no valid spot for its required Farm`,
              `Contradiction! The Windmill at ${xy(r, c)} would have no valid adjacent spot left for its required Farm.`,
              [{ r, c }]
            );
          }
          if (farmNeighbors.length === 1) {
            const target = farmNeighbors[0];
            if (domains[target.r][target.c].size > 1) {
              domains[target.r][target.c].clear();
              domains[target.r][target.c].add('farm');
              changed = true;
              markCellCausal(target.r, target.c);
              forcedSteps.push({
                text: `forcing Windmill at ${xy(r, c)}'s Farm into ${xy(target.r, target.c)}`,
                targetR: target.r,
                targetC: target.c
              });
              addWaveStep(`need-farm-${r},${c}`, {
                message: `Then the Windmill at ${xy(r, c)} would force its required Farm into ${xy(target.r, target.c)}.`,
                placements: [{ r: target.r, c: target.c, tileType: 'farm' }],
                focusCells: [{ r, c }, target],
                affectedRows: [r, target.r],
                affectedCols: [c, target.c]
              });
            }
          }
        }

        if (locked && isBuilding(locked)) {
          const isLockCausal = causalCells.has(`${r},${c}`);
          const clearedInRowBySame: Coord[] = [];
          for (let cc = 0; cc < size; cc++) {
            if (cc !== c) {
              const hadBuilding = canBeAnyBuilding(domains[r][cc]);
              if (domains[r][cc].delete(locked)) {
                changed = true;
                if (isLockCausal) markCellCausal(r, cc);
                if (hadBuilding && !canBeAnyBuilding(domains[r][cc])) {
                  clearedInRowBySame.push({ r, c: cc });
                }
              }
            }
          }
          if (isLockCausal && clearedInRowBySame.length > 0) {
            addWaveStep(`one-per-row-${locked}-${r}`, {
              message: `With a ${formatTileName(locked)} at ${xy(r, c)}, ${joinNames(clearedInRowBySame.map((p) => xy(p.r, p.c)), 'and')} can't be a ${formatTileName(locked)} either — leaving no valid building there.`,
              placements: clearedInRowBySame.map((p) => ({
                r: p.r,
                c: p.c,
                tileType: 'empty'
              })),
              focusCells: [{ r, c }, ...clearedInRowBySame],
              highlightLine: { axis: 'row', index: r },
              affectedRows: [r],
              affectedCols: clearedInRowBySame.map((p) => p.c)
            });
          }
          const clearedInColBySame: Coord[] = [];
          for (let rr = 0; rr < size; rr++) {
            if (rr !== r) {
              const hadBuilding = canBeAnyBuilding(domains[rr][c]);
              if (domains[rr][c].delete(locked)) {
                changed = true;
                if (isLockCausal) markCellCausal(rr, c);
                if (hadBuilding && !canBeAnyBuilding(domains[rr][c])) {
                  clearedInColBySame.push({ r: rr, c });
                }
              }
            }
          }
          if (isLockCausal && clearedInColBySame.length > 0) {
            addWaveStep(`one-per-col-${locked}-${c}`, {
              message: `With a ${formatTileName(locked)} at ${xy(r, c)}, ${joinNames(clearedInColBySame.map((p) => xy(p.r, p.c)), 'and')} can't be a ${formatTileName(locked)} either — leaving no valid building there.`,
              placements: clearedInColBySame.map((p) => ({
                r: p.r,
                c: p.c,
                tileType: 'empty'
              })),
              focusCells: [{ r, c }, ...clearedInColBySame],
              highlightLine: { axis: 'col', index: c },
              affectedRows: clearedInColBySame.map((p) => p.r),
              affectedCols: [c]
            });
          }
          const clearedPerim: Coord[] = [];
          for (const n of surr8) {
            if (domains[n.r][n.c].delete(locked)) {
              changed = true;
              if (isLockCausal) markCellCausal(n.r, n.c);
            }
            if (
              locked === 'town_hall' &&
              canBeAnyBuilding(domains[n.r][n.c]) &&
              removeBuildingsFromDomain(domains[n.r][n.c])
            ) {
              changed = true;
              if (isLockCausal) markCellCausal(n.r, n.c);
              clearedPerim.push(n);
            }
          }
          if (isLockCausal && clearedPerim.length > 0) {
            addWaveStep(`th-perim-${r},${c}`, {
              message: `Town Hall at ${xy(r, c)} requires a clear 8-square perimeter, forcing ${clearedPerim.map((p) => xy(p.r, p.c)).join(', ')} to be clear ground.`,
              placements: clearedPerim.map((p) => ({
                r: p.r,
                c: p.c,
                tileType: 'empty'
              })),
              focusCells: [{ r, c }, ...clearedPerim],
              affectedRows: Array.from(new Set([r, ...clearedPerim.map((p) => p.r)])),
              affectedCols: Array.from(new Set([c, ...clearedPerim.map((p) => p.c)]))
            });
          }
        }
      }
    }

    // 4. Inventory bounds
    for (const pType of PLACEABLE_TYPES) {
      const target = level.inventory[pType] ?? 0;
      let minCount = 0;
      let maxCount = 0;
      const lockedCells: Coord[] = [];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (getLockedTile(domains[r][c]) === pType) {
            minCount++;
            lockedCells.push({ r, c });
          }
          if (domains[r][c].has(pType)) maxCount++;
        }
      }
      if (minCount > target) {
        return makeDetails(
          wave,
          `more than ${target} ${formatTileName(pType)}(s) would be forced`,
          `Contradiction! That would force ${minCount} ${formatTileName(pType)}(s) on the board, but the level only has ${target}.`,
          lockedCells
        );
      }
      if (maxCount < target) {
        return makeDetails(
          wave,
          `there wouldn't be enough valid spots left to place all ${target} required ${formatTileName(pType)}(s)`,
          `Contradiction! That would leave only ${maxCount} valid spot(s) on the board for the ${target} required ${formatTileName(pType)}(s).`,
          [{ r: testR, c: testC }]
        );
      }
      if (minCount === target) {
        const clearedByInv: Coord[] = [];
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            if (getLockedTile(domains[r][c]) !== pType) {
              const hadBuilding = canBeAnyBuilding(domains[r][c]);
              if (domains[r][c].delete(pType)) {
                changed = true;
                if (isBuilding(pType) && hadBuilding && !canBeAnyBuilding(domains[r][c])) {
                  clearedByInv.push({ r, c });
                }
              }
            }
          }
        }
        if (isBuilding(pType) && clearedByInv.length > 0) {
          addWaveStep(`inv-exhausted-${pType}`, {
            message: `That uses the last ${formatTileName(pType)}, leaving no valid building for ${joinNames(clearedByInv.map((p) => xy(p.r, p.c)), 'and')}.`,
            placements: clearedByInv.map((p) => ({
              r: p.r,
              c: p.c,
              tileType: 'empty'
            })),
            focusCells: clearedByInv,
            affectedRows: Array.from(new Set(clearedByInv.map((p) => p.r))),
            affectedCols: Array.from(new Set(clearedByInv.map((p) => p.c)))
          });
        }
      }
      if (maxCount === target && target > 0) {
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            if (domains[r][c].has(pType) && domains[r][c].size > 1) {
              domains[r][c].clear();
              domains[r][c].add(pType);
              changed = true;
            }
          }
        }
      }
    }
  }

  const allLocked = domains.every((row) => row.every((d) => d.size === 1));
  if (allLocked) {
    const grid = domains.map((row) => row.map((d) => getLockedTile(d)!));
    const val = validateBoard(grid, level);
    if (!val.isSolved) {
      return makeDetails(
        wave,
        `the road network could not connect all Woodcutters and Farms to the Town Hall within ${level.inventory.road} Road tile(s)`,
        `Contradiction! The road network could not connect all Woodcutters and Farms to the Town Hall within ${level.inventory.road} Road tile(s).`
      );
    }
    return null;
  }

  if (level.inventory.town_hall > 0) {
    const thCells: Coord[] = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (domains[r][c].has('town_hall')) thCells.push({ r, c });
      }
    }
    if (thCells.length === 0) {
      return makeDetails(
        wave,
        `no valid spot would remain for the Town Hall`,
        `Contradiction! No valid spot with a clear 8-square perimeter would remain for the Town Hall.`
      );
    }

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const locked = getLockedTile(domains[r][c]);
        if (locked === 'woodcutter' || locked === 'farm') {
          const canConnect = thCells.some(
            (th) =>
              shortestPossibleRoadDistance(domains, r, c, th.r, th.c) <=
              level.inventory.road
          );
          if (!canConnect) {
            return makeDetails(
              wave,
              `the ${formatTileName(locked)} at ${xy(r, c)} could no longer connect to the Town Hall within ${level.inventory.road} Road tile(s)`,
              `Contradiction! The ${formatTileName(locked)} at ${xy(r, c)} could no longer connect to the Town Hall within ${level.inventory.road} Road tile(s).`,
              [{ r, c }]
            );
          }
        }
      }
    }
  }

  return null;
}

/**
 * Exhaustive backtracking solver to count the number of valid solutions (up to maxSolutions).
 */
export function countSolutions(
  level: LevelDefinition,
  maxSolutions = 2
): { count: number; solutions: TileType[][][] } {
  const size = level.size;
  const grid: TileType[][] = level.initialGrid.map((row) => [...row]);
  const solutions: TileType[][][] = [];

  const remainingBuildings: Record<BuildingType, number> = {
    town_hall: level.inventory.town_hall ?? 0,
    woodcutter: level.inventory.woodcutter ?? 0,
    farm: level.inventory.farm ?? 0,
    windmill: level.inventory.windmill ?? 0,
    house: level.inventory.house ?? 0
  };

  const rowRem = [...level.rowClues];
  const colRem = [...level.colClues];

  function canPlaceBuildingPartial(
    r: number,
    c: number,
    bType: BuildingType
  ): boolean {
    if (remainingBuildings[bType] <= 0) return false;
    if (rowRem[r] <= 0 || colRem[c] <= 0) return false;

    for (let cc = 0; cc < size; cc++) {
      if (grid[r][cc] === bType) return false;
    }
    for (let rr = 0; rr < size; rr++) {
      if (grid[rr][c] === bType) return false;
    }

    const surr8 = getSurrounding8Neighbors(size, r, c);
    for (const n of surr8) {
      const nt = grid[n.r][n.c];
      if (nt === bType) return false;
      if (nt === 'town_hall') return false;
      if (bType === 'town_hall' && (isBuilding(nt) || isFixedObstacle(nt))) {
        return false;
      }
    }

    if (bType === 'woodcutter') {
      const ortho = getOrthoNeighbors(size, r, c);
      if (!ortho.some((n) => grid[n.r][n.c] === 'tree')) return false;
    } else if (bType === 'windmill') {
      const ortho = getOrthoNeighbors(size, r, c);
      if (
        !ortho.some(
          (n) =>
            grid[n.r][n.c] === 'farm' ||
            (grid[n.r][n.c] === 'empty' && remainingBuildings.farm > 0)
        )
      ) {
        return false;
      }
    }

    return true;
  }

  function searchBuildings(row: number, col: number) {
    if (solutions.length >= maxSolutions) return;

    if (row === size) {
      for (const b of BUILDING_TYPES) {
        if (remainingBuildings[b] !== 0) return;
      }
      for (let c = 0; c < size; c++) {
        if (colRem[c] !== 0) return;
      }

      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          const t = grid[r][c];
          const ortho = getOrthoNeighbors(size, r, c);
          if (t === 'tree') {
            if (!ortho.some((n) => grid[n.r][n.c] === 'woodcutter')) {
              return;
            }
          } else if (t === 'house') {
            if (
              !ortho.some(
                (n) => grid[n.r][n.c] === 'woodcutter' || grid[n.r][n.c] === 'farm'
              )
            ) {
              return;
            }
          } else if (t === 'farm' || t === 'woodcutter') {
            if (!ortho.some((n) => grid[n.r][n.c] === 'house')) {
              return;
            }
          } else if (t === 'windmill') {
            if (!ortho.some((n) => grid[n.r][n.c] === 'farm')) {
              return;
            }
          }
        }
      }

      const targetRoads = level.inventory.road;
      if (targetRoads === 0) {
        if (validateBoard(grid, level).isSolved) {
          solutions.push(grid.map((r) => [...r]));
        }
      } else {
        const roadNets = findValidRoadNetworksForBuildings(
          grid,
          targetRoads,
          maxSolutions - solutions.length
        );
        for (const net of roadNets) {
          const solGrid = grid.map((r) => [...r]);
          for (const rc of net) {
            solGrid[rc.r][rc.c] = 'road';
          }
          if (validateBoard(solGrid, level).isSolved) {
            solutions.push(solGrid);
            if (solutions.length >= maxSolutions) return;
          }
        }
      }
      return;
    }

    const nextRow = col === size - 1 ? row + 1 : row;
    const nextCol = col === size - 1 ? 0 : col + 1;

    let availInRow = 0;
    for (let cc = col; cc < size; cc++) {
      if (grid[row][cc] === 'empty') availInRow++;
    }
    if (rowRem[row] > availInRow) return;

    let availInCol = 0;
    for (let rr = row; rr < size; rr++) {
      if (grid[rr][col] === 'empty') availInCol++;
    }
    if (colRem[col] > availInCol) return;

    if (grid[row][col] !== 'empty') {
      if (col === size - 1 && rowRem[row] !== 0) return;
      searchBuildings(nextRow, nextCol);
      return;
    }

    for (const bType of BUILDING_TYPES) {
      if (canPlaceBuildingPartial(row, col, bType)) {
        grid[row][col] = bType;
        remainingBuildings[bType]--;
        rowRem[row]--;
        colRem[col]--;

        if (col < size - 1 || rowRem[row] === 0) {
          searchBuildings(nextRow, nextCol);
        }

        grid[row][col] = 'empty';
        remainingBuildings[bType]++;
        rowRem[row]++;
        colRem[col]++;
      }
    }

    if (rowRem[row] <= availInRow - 1 && colRem[col] <= availInCol - 1) {
      if (col < size - 1 || rowRem[row] === 0) {
        searchBuildings(nextRow, nextCol);
      }
    }
  }

  searchBuildings(0, 0);

  return {
    count: solutions.length,
    solutions
  };
}

export function getNextHint(
  playerGrid: TileType[][],
  playerMarks: boolean[][],
  level: LevelDefinition,
  playerBuildingMarks?: boolean[][]
): DeductionHint | null {
  const size = level.size;

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const pTile = playerGrid[r][c];
      if (isFixedObstacle(pTile) || pTile === 'empty') continue;
      if (pTile !== level.solution[r][c]) {
        const msg = `The ${formatTileName(pTile)} at ${xy(r, c)} doesn't belong there — try removing it first!`;
        return {
          r,
          c,
          action: 'mark_empty',
          ruleName: 'Check Placement',
          explanation: msg,
          steps: [
            {
              title: 'Check Placement',
              message: msg,
              discardedCells: [{ r, c }],
              targetCell: { r, c }
            }
          ]
        };
      }

      if (playerMarks[r][c] && isBuilding(level.solution[r][c])) {
        const msg = `${xy(r, c)} is marked as clear ground, but a building belongs here — try unmarking it!`;
        return {
          r,
          c,
          action: 'mark_empty',
          ruleName: 'Check Mark',
          explanation: msg,
          steps: [
            {
              title: 'Check Mark',
              message: msg,
              focusCells: [{ r, c }],
              targetCell: { r, c }
            }
          ]
        };
      }
    }
  }

  // 0. Check for any satisfied Row or Column clues that still have un-marked sand squares
  for (let r = 0; r < size; r++) {
    let placedInRow = 0;
    const placedCoords: Coord[] = [];
    for (let c = 0; c < size; c++) {
      if (isBuilding(playerGrid[r][c]) || (playerBuildingMarks && playerBuildingMarks[r][c])) {
        placedInRow++;
        placedCoords.push({ r, c });
      }
    }
    const quota = level.rowClues[r];
    if (placedInRow === quota) {
      const unmarkedInRow: Coord[] = [];
      for (let c = 0; c < size; c++) {
        if (
          playerGrid[r][c] === 'empty' &&
          !playerMarks[r][c] &&
          !(playerBuildingMarks && playerBuildingMarks[r][c]) &&
          !isFixedObstacle(level.initialGrid[r][c])
        ) {
          unmarkedInRow.push({ r, c });
        }
      }
      if (unmarkedInRow.length > 0) {
        const title = 'Row Clue Complete';
        const msg =
          quota === 0
            ? `Row ${r + 1} needs 0 buildings — tap the Row ${r + 1} clue (or Apply) to clear it.`
            : `Row ${r + 1} already has ${quota === 1 ? 'its 1 building' : `all ${quota} buildings`} — tap the Row ${r + 1} clue (or Apply) to clear the rest.`;
        return {
          r: unmarkedInRow[0].r,
          c: unmarkedInRow[0].c,
          action: 'mark_empty',
          lineAction: { axis: 'row', index: r },
          ruleName: title,
          explanation: msg,
          steps: [
            {
              title,
              message: msg,
              highlightLine: { axis: 'row', index: r },
              focusCells: placedCoords.length > 0 ? placedCoords : undefined,
              targetCell: unmarkedInRow[0],
              candidateCells: unmarkedInRow
            }
          ]
        };
      }
    }
  }

  for (let c = 0; c < size; c++) {
    let placedInCol = 0;
    const placedCoords: Coord[] = [];
    for (let r = 0; r < size; r++) {
      if (isBuilding(playerGrid[r][c]) || (playerBuildingMarks && playerBuildingMarks[r][c])) {
        placedInCol++;
        placedCoords.push({ r, c });
      }
    }
    const quota = level.colClues[c];
    if (placedInCol === quota) {
      const unmarkedInCol: Coord[] = [];
      for (let r = 0; r < size; r++) {
        if (
          playerGrid[r][c] === 'empty' &&
          !playerMarks[r][c] &&
          !(playerBuildingMarks && playerBuildingMarks[r][c]) &&
          !isFixedObstacle(level.initialGrid[r][c])
        ) {
          unmarkedInCol.push({ r, c });
        }
      }
      if (unmarkedInCol.length > 0) {
        const title = 'Column Clue Complete';
        const msg =
          quota === 0
            ? `Column ${c + 1} needs 0 buildings — tap the Column ${c + 1} clue (or Apply) to clear it.`
            : `Column ${c + 1} already has ${quota === 1 ? 'its 1 building' : `all ${quota} buildings`} — tap the Column ${c + 1} clue (or Apply) to clear the rest.`;
        return {
          r: unmarkedInCol[0].r,
          c: unmarkedInCol[0].c,
          action: 'mark_empty',
          lineAction: { axis: 'col', index: c },
          ruleName: title,
          explanation: msg,
          steps: [
            {
              title,
              message: msg,
              highlightLine: { axis: 'col', index: c },
              focusCells: placedCoords.length > 0 ? placedCoords : undefined,
              targetCell: unmarkedInCol[0],
              candidateCells: unmarkedInCol
            }
          ]
        };
      }
    }
  }

  const result = solveByDeduction(level, playerGrid, playerMarks, playerBuildingMarks);

  const normalizeHint = (step: DeductionHint): DeductionHint => {
    if (!step.steps || step.steps.length === 0) {
      step.steps = [
        {
          title: step.ruleName,
          message: step.explanation,
          targetCell: { r: step.r, c: step.c }
        }
      ];
    }
    return step;
  };

  // Strictly in chronological deduction order: return the earliest unfulfilled deduction
  for (const step of result.steps) {
    if (playerGrid[step.r][step.c] !== 'empty') continue;

    // Do not surface hints that rely on unplaced line quotas not visible on the board:
    if (
      step.explanation.includes('claimed by unplaced buildings') ||
      (step.explanation.includes('quota of') &&
        step.explanation.includes('already claimed'))
    ) {
      continue;
    }

    if (step.action === 'mark_empty') {
      if (!playerMarks[step.r][step.c]) {
        return normalizeHint(step);
      }
    } else if (step.action === 'mark_building') {
      if (!playerBuildingMarks?.[step.r]?.[step.c]) {
        return normalizeHint(step);
      }
    } else if (step.action === 'place') {
      return normalizeHint(step);
    }
  }

  return null;
}
