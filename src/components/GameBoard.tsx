import React, { useMemo, useRef } from 'react';
import {
  BoardValidationResult,
  Coord,
  DeductionHint,
  HintStep,
  isFixedObstacle,
  LevelDefinition,
  PlaceableType,
  TileType
} from '../engine/types';
import { ActiveTool, TouchActionMode } from './BuildingTray';
import { RoadConnections, TileGraphic } from './TileGraphic';
import {
  getTileFlora,
  useFaunaManager
} from './Decorations';

interface GameBoardProps {
  level: LevelDefinition;
  grid: TileType[][];
  marks: boolean[][];
  buildingMarks?: boolean[][];
  excludedByCell: Set<PlaceableType>[][];
  activeTool: ActiveTool;
  actionMode: TouchActionMode;
  validation: BoardValidationResult;
  activeHint: DeductionHint | null;
  activeHintStep?: HintStep | null;
  selectedCell: Coord | null;
  justPlacedCell?: Coord | null;
  newlyBuiltCells?: Record<string, number>;
  poppingEmptyCells?: Record<string, number>;
  isVictoryVisible?: boolean;
  animatingLine?: { axis: 'row' | 'col'; index: number } | null;
  onCellAction: (
    r: number,
    c: number,
    isDragContinue?: boolean,
    dragTargetValue?: boolean
  ) => void;
  onCellRightClick: (r: number, c: number, e: React.MouseEvent) => void;
  onLineClueClick: (axis: 'row' | 'col', index: number) => void;
}

function isRoadConnectable(tile: TileType): boolean {
  return (
    tile === 'road' ||
    tile === 'town_hall' ||
    tile === 'woodcutter' ||
    tile === 'farm'
  );
}

function computeRoadConnections(
  grid: TileType[][],
  r: number,
  c: number
): RoadConnections {
  const size = grid.length;
  return {
    up: r > 0 && isRoadConnectable(grid[r - 1][c]),
    down: r < size - 1 && isRoadConnectable(grid[r + 1][c]),
    left: c > 0 && isRoadConnectable(grid[r][c - 1]),
    right: c < size - 1 && isRoadConnectable(grid[r][c + 1])
  };
}

function computeBuildingRoadConnections(
  grid: TileType[][],
  r: number,
  c: number
): RoadConnections {
  const size = grid.length;
  return {
    up: r > 0 && grid[r - 1][c] === 'road',
    down: r < size - 1 && grid[r + 1][c] === 'road',
    left: c > 0 && grid[r][c - 1] === 'road',
    right: c < size - 1 && grid[r][c + 1] === 'road'
  };
}

export const GameBoard: React.FC<GameBoardProps> = ({
  level,
  grid,
  marks,
  buildingMarks,
  excludedByCell,
  activeTool,
  actionMode,
  validation,
  activeHint,
  activeHintStep,
  selectedCell,
  justPlacedCell,
  newlyBuiltCells,
  poppingEmptyCells,
  isVictoryVisible = false,
  animatingLine,
  onCellAction,
  onCellRightClick,
  onLineClueClick
}) => {
  const size = level.size;

  // State for smooth mobile touch-swipe painting in Rule-Out / Empty-Mark modes
  const dragStateRef = useRef<{
    active: boolean;
    targetMarkValue: boolean;
    lastCoordKey: string;
  }>({
    active: false,
    targetMarkValue: true,
    lastCoordKey: ''
  });

  const isSwipeMarkMode =
    activeTool === 'mark_empty' || actionMode === 'rule_out';

  const handlePointerDownTile = (
    r: number,
    c: number,
    e: React.PointerEvent
  ) => {
    if (e.button !== 0) return; // left click or touch only
    const key = `${r},${c}`;

    if (isSwipeMarkMode && grid[r][c] === 'empty') {
      const currentlyMarked =
        activeTool === 'mark_empty'
          ? actionMode === 'rule_out'
            ? Boolean(buildingMarks?.[r]?.[c])
            : marks[r][c]
          : excludedByCell[r][c].has(activeTool) || marks[r][c];
      dragStateRef.current = {
        active: true,
        targetMarkValue: !currentlyMarked,
        lastCoordKey: key
      };
      onCellAction(r, c, false, !currentlyMarked);
    } else {
      dragStateRef.current = {
        active: false,
        targetMarkValue: true,
        lastCoordKey: key
      };
      onCellAction(r, c, false);
    }
  };

  const handleBoardPointerMove = (e: React.PointerEvent) => {
    if (!dragStateRef.current.active || !isSwipeMarkMode) return;

    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el) return;
    const tileBtn = el.closest('[data-row][data-col]') as HTMLElement | null;
    if (!tileBtn) return;

    const r = Number(tileBtn.dataset.row);
    const c = Number(tileBtn.dataset.col);
    if (Number.isNaN(r) || Number.isNaN(c)) return;

    const key = `${r},${c}`;
    if (key === dragStateRef.current.lastCoordKey) return;

    dragStateRef.current.lastCoordKey = key;
    if (grid[r][c] === 'empty') {
      onCellAction(r, c, true, dragStateRef.current.targetMarkValue);
    }
  };

  const handleBoardPointerUp = () => {
    dragStateRef.current.active = false;
    dragStateRef.current.lastCoordKey = '';
  };

  // Active rotating and wandering fauna (Bunny peeking across trees, wandering chicken, flying butterfly)
  const fauna = useFaunaManager(grid, marks, level.id);

  return (
    <div
      className="board-wrapper"
      onPointerMove={handleBoardPointerMove}
      onPointerUp={handleBoardPointerUp}
      onPointerCancel={handleBoardPointerUp}
    >
      <div
        className={`board-grid-with-clues ${isVictoryVisible ? 'board-solved' : ''}`}
        style={
          {
            '--grid-size': size
          } as React.CSSProperties
        }
      >
        {/* Top-left corner spacer without emoji */}
        <div className="clue-corner" title="Row & Column Building Totals" />

        {/* Column Clue Badges (Remaining Buildings Needed) */}
        {level.colClues.map((clue, c) => {
          const current = validation.colCounts[c];
          const colBuildingMarks = buildingMarks
            ? buildingMarks.filter((row, r) => row[c] && grid[r][c] === 'empty').length
            : 0;
          const totalColBuildings = current + colBuildingMarks;
          const remaining = clue - totalColBuildings;
          const status =
            totalColBuildings === clue
              ? 'exact'
              : totalColBuildings > clue
              ? 'over'
              : 'under';
          const isColAnimating =
            animatingLine?.axis === 'col' && animatingLine?.index === c;
          const isColHinted = Boolean(
            activeHintStep?.highlightLine?.axis === 'col' &&
              activeHintStep.highlightLine.index === c
          );
          const isColHintConflict =
            isColHinted && activeHintStep?.highlightLine?.tone === 'conflict';

          return (
            <button
              key={`col-${c}`}
              type="button"
              className={`clue-badge col-clue status-${status} ${remaining === 0 ? 'clue-zero' : ''} ${isColAnimating ? 'clue-animating' : ''} ${isColHinted ? (isColHintConflict ? 'clue-hint-conflict' : 'clue-hint-highlight') : ''}`}
              onClick={() => onLineClueClick('col', c)}
              title={
                remaining === 0
                  ? `Column ${c + 1}: All buildings placed (0 needed). Tap to fill remaining spots with grass.`
                  : `Column ${c + 1}: ${remaining} more building(s) needed (${current}/${clue} placed).`
              }
            >
              <span className="clue-number">{remaining}</span>
            </button>
          );
        })}

        {/* Rows: Row Clue Badge (Remaining Buildings Needed) + Grid Cells */}
        {Array.from({ length: size }, (_, r) => {
          const rowCurrent = validation.rowCounts[r];
          const rowClue = level.rowClues[r];
          const rowBuildingMarks = buildingMarks
            ? buildingMarks[r].filter((bm, c) => bm && grid[r][c] === 'empty').length
            : 0;
          const totalRowBuildings = rowCurrent + rowBuildingMarks;
          const rowRemaining = rowClue - totalRowBuildings;
          const rowStatus =
            totalRowBuildings === rowClue
              ? 'exact'
              : totalRowBuildings > rowClue
              ? 'over'
              : 'under';
          const isRowAnimating =
            animatingLine?.axis === 'row' && animatingLine?.index === r;
          const isRowHinted = Boolean(
            activeHintStep?.highlightLine?.axis === 'row' &&
              activeHintStep.highlightLine.index === r
          );
          const isRowHintConflict =
            isRowHinted && activeHintStep?.highlightLine?.tone === 'conflict';

          return (
            <React.Fragment key={`row-${r}`}>
              <button
                type="button"
                className={`clue-badge row-clue status-${rowStatus} ${rowRemaining === 0 ? 'clue-zero' : ''} ${isRowAnimating ? 'clue-animating' : ''} ${isRowHinted ? (isRowHintConflict ? 'clue-hint-conflict' : 'clue-hint-highlight') : ''}`}
                onClick={() => onLineClueClick('row', r)}
                title={
                  rowRemaining === 0
                    ? `Row ${r + 1}: All buildings placed (0 needed). Tap to fill remaining spots with grass.`
                    : `Row ${r + 1}: ${rowRemaining} more building(s) needed (${rowCurrent}/${rowClue} placed).`
                }
              >
                <span className="clue-number">{rowRemaining}</span>
              </button>

              {Array.from({ length: size }, (_, c) => {
                const tile = grid[r][c];
                const isMarkedAllEmpty = marks[r][c];
                const isMarkedBuilding = Boolean(buildingMarks?.[r]?.[c] && tile === 'empty');
                const cellExcludedSet = excludedByCell[r][c];
                const isRuledOutForActive =
                  !isMarkedAllEmpty &&
                  !isMarkedBuilding &&
                  activeTool !== 'mark_empty' &&
                  activeTool !== 'road' &&
                  cellExcludedSet.has(activeTool);

                const key = `${r},${c}`;
                const errors = validation.cellErrors[key];
                const hasError = Boolean(errors && errors.length > 0);
                const isSatisfied = Boolean(validation.cellSatisfied[key]);
                const isHintFocus = Boolean(
                  activeHintStep?.focusCells?.some((cell) => cell.r === r && cell.c === c)
                );
                const isHintCandidate = Boolean(
                  activeHintStep?.candidateCells?.some((cell) => cell.r === r && cell.c === c)
                );
                const isHintDiscarded = Boolean(
                  activeHintStep?.discardedCells?.some((cell) => cell.r === r && cell.c === c)
                );
                const isHintConflict = Boolean(
                  activeHintStep?.conflictCells?.some((cell) => cell.r === r && cell.c === c)
                );
                const isHintPerimeter = Boolean(
                  activeHintStep?.perimeterCenter &&
                    Math.abs(activeHintStep.perimeterCenter.r - r) <= 1 &&
                    Math.abs(activeHintStep.perimeterCenter.c - c) <= 1
                );
                const isHintTarget = Boolean(
                  activeHintStep?.targetCell
                    ? activeHintStep.targetCell.r === r && activeHintStep.targetCell.c === c
                    : activeHint?.r === r && activeHint?.c === c
                );
                const isHintLine = Boolean(
                  activeHintStep?.highlightLine &&
                    ((activeHintStep.highlightLine.axis === 'row' &&
                      activeHintStep.highlightLine.index === r) ||
                      (activeHintStep.highlightLine.axis === 'col' &&
                        activeHintStep.highlightLine.index === c))
                );
                const isHintLineConflict =
                  isHintLine && activeHintStep?.highlightLine?.tone === 'conflict';
                const hypothetical =
                  tile === 'empty'
                    ? activeHintStep?.hypotheticalPlacements?.find(
                        (h) => h.r === r && h.c === c
                      )
                    : undefined;
                const hypStyle = hypothetical?.style ?? 'whatif';
                const effectiveTile: TileType =
                  hypothetical &&
                  hypothetical.tileType !== 'empty' &&
                  hypothetical.tileType !== 'building'
                    ? hypothetical.tileType
                    : tile;
                const effectiveMarkedEmpty =
                  (tile === 'empty' && isMarkedAllEmpty) ||
                  hypothetical?.tileType === 'empty';
                const effectiveMarkedBuilding =
                  isMarkedBuilding || hypothetical?.tileType === 'building';
                const isHinted = isHintTarget;
                const isSelected =
                  selectedCell?.r === r && selectedCell?.c === c;

                let bgClass = 'tile-bg-grass';
                if (effectiveTile === 'empty') {
                  if (effectiveMarkedEmpty) {
                    const emptyIdx = ((r * 11 + c * 17 + level.id * 7) % 3) + 1;
                    bgClass = `tile-bg-empty-${emptyIdx}`;
                  } else {
                    const earthIdx = ((r * 7 + c * 13 + level.id * 5) % 3) + 1;
                    bgClass = `tile-bg-earth-${earthIdx}`;
                  }
                }

                const isNewlyBuilt = Boolean(newlyBuiltCells?.[key]);
                const buildTimestamp = newlyBuiltCells?.[key];
                const isPoppingEmpty = Boolean(poppingEmptyCells?.[key]);
                const isJustPlacedRoad =
                  tile === 'road' &&
                  justPlacedCell?.r === r &&
                  justPlacedCell?.c === c;
                const isRowRipple =
                  animatingLine?.axis === 'row' && animatingLine?.index === r;
                const isColRipple =
                  animatingLine?.axis === 'col' && animatingLine?.index === c;
                const rippleIdx = isRowRipple ? c : isColRipple ? r : 0;
                const isRippling = isRowRipple || isColRipple;

                const tileStyle: React.CSSProperties = {
                  ...(isRippling
                    ? ({ '--ripple-idx': rippleIdx } as React.CSSProperties)
                    : {}),
                  ...(isVictoryVisible
                    ? ({ '--wave-idx': r + c } as React.CSSProperties)
                    : {})
                };

                const isRoadBuilding =
                  tile === 'woodcutter' || tile === 'farm' || tile === 'town_hall';

                const roadConns =
                  effectiveTile === 'road'
                    ? computeRoadConnections(grid, r, c)
                    : isRoadBuilding
                    ? computeBuildingRoadConnections(grid, r, c)
                    : undefined;

                const isBunnyTree =
                  tile === 'tree' &&
                  fauna.bunnyTree?.r === r &&
                  fauna.bunnyTree?.c === c;

                const bunnyPeekDir =
                  isBunnyTree ? fauna.bunnyTree?.peekDir ?? 'left' : 'left';

                const isRockAnimal =
                  tile === 'rock' &&
                  fauna.peekingRockAnimal?.r === r &&
                  fauna.peekingRockAnimal?.c === c;

                const peekingRockSpecies = isRockAnimal
                  ? fauna.peekingRockAnimal?.species ?? null
                  : null;

                const rockPeekDir = isRockAnimal
                  ? fauna.peekingRockAnimal?.peekDir ?? 'left'
                  : 'left';

                const tileFlora =
                  tile === 'empty' && isMarkedAllEmpty
                    ? getTileFlora(level.id, r, c)
                    : null;

                const tileGroundFauna =
                  tile === 'empty' &&
                  isMarkedAllEmpty &&
                  fauna.groundFauna?.r === r &&
                  fauna.groundFauna?.c === c
                    ? fauna.groundFauna
                    : null;

                const tileButterfly =
                  tile === 'empty' &&
                  isMarkedAllEmpty &&
                  fauna.butterfly?.r === r &&
                  fauna.butterfly?.c === c
                    ? fauna.butterfly
                    : null;

                return (
                  <button
                    key={key}
                    type="button"
                    data-row={r}
                    data-col={c}
                    style={tileStyle}
                    className={[
                      'board-tile',
                      bgClass,
                      isFixedObstacle(tile) ? 'tile-fixed' : 'tile-interactive',
                      hasError ? 'tile-error' : '',
                      isSatisfied ? 'tile-satisfied' : '',
                      isHintFocus ? 'tile-hint-focus' : '',
                      isHintCandidate ? 'tile-hint-candidate' : '',
                      isHintDiscarded ? 'tile-hint-discarded' : '',
                      isHintConflict ? 'tile-hint-conflict' : '',
                      isHintPerimeter ? 'tile-hint-perimeter' : '',
                      isHintTarget ? 'tile-hint-target tile-hinted' : '',
                      isHintLine
                        ? isHintLineConflict
                          ? 'tile-hint-line-conflict'
                          : 'tile-hint-line'
                        : '',
                      hypothetical
                        ? hypStyle === 'rejected'
                          ? 'tile-hypothetical-rejected'
                          : hypStyle === 'target'
                          ? 'tile-hypothetical-target'
                          : 'tile-hypothetical'
                        : '',
                      isSelected ? 'tile-selected' : '',
                      isJustPlacedRoad ? 'tile-just-placed' : '',
                      isNewlyBuilt ? 'tile-building-active' : '',
                      effectiveMarkedBuilding ? 'tile-marked-building' : '',
                      isPoppingEmpty ? 'tile-empty-popping' : '',
                      isRippling ? 'tile-line-ripple' : '',
                      isVictoryVisible ? 'tile-victory-wave' : '',
                      effectiveTile === 'empty' && !hypothetical && isRuledOutForActive
                        ? 'tile-ruled-out-active'
                        : '',
                      isBunnyTree ? 'tile-has-bunny' : '',
                      isRockAnimal ? 'tile-has-bunny tile-has-rock-animal' : '',
                      tileGroundFauna ? 'tile-has-ground-fauna tile-has-chicken' : '',
                      tileButterfly ? 'tile-has-butterfly' : '',
                      r === size - 1 ? 'tile-row-bottom' : '',
                      c === size - 1 ? 'tile-col-right' : ''
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onPointerDown={(e) => handlePointerDownTile(r, c, e)}
                    onContextMenu={(e) => onCellRightClick(r, c, e)}
                    title={
                      hasError
                        ? errors.join(' ')
                        : `Row ${r + 1}, Column ${c + 1}`
                    }
                  >
                    <TileGraphic
                      key={isNewlyBuilt ? `built-${buildTimestamp}` : `static-${effectiveTile}-${hypothetical?.tileType ?? 'real'}-${key}`}
                      type={effectiveTile}
                      markedEmpty={effectiveMarkedEmpty}
                      markedBuilding={effectiveMarkedBuilding}
                      ruledOutForActiveType={
                        effectiveTile === 'empty' && !hypothetical && isRuledOutForActive
                          ? activeTool
                          : null
                      }
                      excludedCount={cellExcludedSet.size}
                      excludedTypes={cellExcludedSet}
                      roadConnections={roadConns}
                      variantSeed={r * 7 + c * 13}
                      isNewlyBuilt={isNewlyBuilt}
                      hasBunny={isBunnyTree}
                      bunnyPeekDir={bunnyPeekDir}
                      peekingRockAnimal={peekingRockSpecies}
                      rockPeekDir={rockPeekDir}
                      floraType={tileFlora}
                      groundFaunaState={tileGroundFauna}
                      chickenState={tileGroundFauna}
                      butterflyState={tileButterfly}
                      disableSmoke={Boolean(hypothetical)}
                    />
                    {hypothetical && hypStyle === 'whatif' && (
                      <span
                        className="tile-hypothetical-badge"
                        aria-label="What-If temporary placement"
                      >
                        ?
                      </span>
                    )}
                    {hasError && (
                      <span
                        className="tile-error-badge"
                        aria-label="Rule violation"
                      >
                        !
                      </span>
                    )}
                    {isHintDiscarded && (
                      <span
                        className="tile-hint-discard-badge"
                        aria-label="Discarded candidate"
                      >
                        ✕
                      </span>
                    )}
                  </button>
                );
              })}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};
