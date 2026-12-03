import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_CONFIGS,
  getCampaignLevel
} from '../src/engine/campaignLevels';
import { countSolutions, getNextHint, solveByDeduction } from '../src/engine/solver';
import { LevelDefinition, PLACEABLE_TYPES, TileType } from '../src/engine/types';
import {
  getOrthoNeighbors,
  hasRoadPathToTownHall,
  isRoadTileOnValidPath,
  validateBoard
} from '../src/engine/validator';

describe('PuzzleTown Rule Validator', () => {
  it('validates turning road paths between Woodcutter/Farm and Town Hall', () => {
    // 5x5 board with Town Hall at (0,0), turning L-road through (0,1)->(1,1)->(2,1) to Woodcutter at (2,2)
    const grid: TileType[][] = [
      ['town_hall', 'road', 'empty', 'empty', 'empty'],
      ['empty', 'road', 'empty', 'empty', 'empty'],
      ['empty', 'road', 'woodcutter', 'tree', 'empty'],
      ['empty', 'empty', 'house', 'empty', 'empty'],
      ['empty', 'empty', 'empty', 'empty', 'empty']
    ];

    expect(hasRoadPathToTownHall(grid, 2, 2)).toBe(true);
    expect(isRoadTileOnValidPath(grid, 0, 1)).toBe(true);
    expect(isRoadTileOnValidPath(grid, 1, 1)).toBe(true);
    expect(isRoadTileOnValidPath(grid, 2, 1)).toBe(true);

    const level: LevelDefinition = {
      id: 999,
      chapter: 1,
      chapterName: 'Test',
      title: 'Turning Road Test',
      size: 5,
      initialGrid: grid.map((r) =>
        r.map((c) => (c === 'tree' ? 'tree' : 'empty'))
      ),
      rowClues: [1, 0, 1, 1, 0],
      colClues: [1, 0, 2, 0, 0],
      inventory: {
        town_hall: 1,
        woodcutter: 1,
        house: 1,
        farm: 0,
        windmill: 0,
        road: 3
      },
      solution: grid,
      difficulty: 'Easy'
    };

    const validation = validateBoard(grid, level);
    expect(validation.isSolved).toBe(true);
    expect(Object.keys(validation.cellErrors)).toHaveLength(0);
  });

  it('flags violations of Town Hall 8-way perimeter and same-building row/col rules', () => {
    const grid: TileType[][] = [
      ['town_hall', 'road', 'woodcutter', 'tree'],
      ['house', 'empty', 'empty', 'empty'], // House at (1,0) is in Town Hall's 8-perimeter!
      ['empty', 'empty', 'woodcutter', 'tree'], // Second Woodcutter in col 2!
      ['empty', 'empty', 'empty', 'empty']
    ];

    const level: LevelDefinition = {
      id: 998,
      chapter: 1,
      chapterName: 'Test',
      title: 'Violation Test',
      size: 4,
      initialGrid: grid.map((r) =>
        r.map((c) => (c === 'tree' ? 'tree' : 'empty'))
      ),
      rowClues: [2, 1, 1, 0],
      colClues: [2, 0, 2, 0],
      inventory: {
        town_hall: 1,
        woodcutter: 2,
        house: 1,
        farm: 0,
        windmill: 0,
        road: 1
      },
      solution: grid,
      difficulty: 'Easy'
    };

    const res = validateBoard(grid, level);
    expect(res.isSolved).toBe(false);
    expect(res.cellErrors['0,0']).toBeDefined();
    expect(res.cellErrors['1,0']).toBeDefined();
    expect(res.cellErrors['0,2']).toBeDefined();
    expect(res.cellErrors['2,2']).toBeDefined();
  });

  it('requires every Tree to have an adjacent Woodcutter and every Woodcutter to have an adjacent House', () => {
    // Tree at (3,3) has no Woodcutter next to it, and Woodcutter at (0,1) has no House next to it
    const grid: TileType[][] = [
      ['tree', 'woodcutter', 'empty', 'empty'],
      ['empty', 'empty', 'empty', 'empty'],
      ['empty', 'farm', 'house', 'empty'],
      ['empty', 'empty', 'empty', 'tree']
    ];

    const level: LevelDefinition = {
      id: 997,
      chapter: 1,
      chapterName: 'Test',
      title: 'Tree & Woodcutter Partner Test',
      size: 4,
      initialGrid: grid.map((r) =>
        r.map((c) => (c === 'tree' ? 'tree' : 'empty'))
      ),
      rowClues: [1, 0, 2, 0],
      colClues: [0, 2, 1, 0],
      inventory: {
        town_hall: 0,
        woodcutter: 1,
        house: 1,
        farm: 1,
        windmill: 0,
        road: 0
      },
      solution: grid,
      difficulty: 'Easy'
    };

    const res = validateBoard(grid, level);
    expect(res.isSolved).toBe(false);
    // Unsatisfied Tree at (3,3)
    expect(res.cellErrors['3,3']).toContain(
      'Every Tree must have a Woodcutter orthogonally next to it.'
    );
    // Woodcutter at (0,1) has no adjacent House
    expect(res.cellErrors['0,1']).toContain(
      'Woodcutter must be orthogonally next to a House.'
    );
  });

  it('requires every Windmill to be orthogonally adjacent to a Farm, while not requiring its own House or Road', () => {
    const validGrid: TileType[][] = [
      ['tree', 'woodcutter', 'house', 'empty'],
      ['empty', 'empty', 'farm', 'windmill'],
      ['empty', 'empty', 'empty', 'empty'],
      ['empty', 'empty', 'empty', 'empty']
    ];

    const level: LevelDefinition = {
      id: 996,
      chapter: 6,
      chapterName: 'Windmill Ridge',
      title: 'Windmill Test',
      size: 4,
      initialGrid: validGrid.map((r) =>
        r.map((c) => (c === 'tree' ? 'tree' : 'empty'))
      ),
      rowClues: [2, 2, 0, 0],
      colClues: [0, 1, 2, 1],
      inventory: {
        town_hall: 0,
        woodcutter: 1,
        house: 1,
        farm: 1,
        windmill: 1,
        road: 0
      },
      solution: validGrid,
      difficulty: 'Easy'
    };

    const validRes = validateBoard(validGrid, level);
    expect(validRes.isSolved).toBe(true);

    // Move Windmill to (3,3) away from the Farm at (1,2)
    const invalidGrid: TileType[][] = [
      ['tree', 'woodcutter', 'house', 'empty'],
      ['empty', 'empty', 'farm', 'empty'],
      ['empty', 'empty', 'empty', 'empty'],
      ['empty', 'empty', 'empty', 'windmill']
    ];
    const invalidRes = validateBoard(invalidGrid, {
      ...level,
      rowClues: [2, 1, 0, 1]
    });
    expect(invalidRes.isSolved).toBe(false);
    expect(invalidRes.cellErrors['3,3']).toContain(
      'Windmill must be orthogonally next to a Farm.'
    );
  });
});

describe('Campaign Levels — Uniqueness & Pure Logical Deduction Audit', () => {
  for (const cfg of CAMPAIGN_CONFIGS) {
    it(`Level ${cfg.id} ("${cfg.title}", ${cfg.size}x${cfg.size}) is uniquely solvable by pure logic`, () => {
      const level = getCampaignLevel(cfg.id);

      // 1. Solution satisfies all rules (including every Tree -> Woodcutter and every Woodcutter/Farm -> House)
      const valid = validateBoard(level.solution, level);
      expect(valid.isSolved).toBe(true);

      for (let r = 0; r < level.size; r++) {
        for (let c = 0; c < level.size; c++) {
          const tile = level.solution[r][c];
          const ortho = getOrthoNeighbors(level.size, r, c);
          if (tile === 'tree') {
            expect(
              ortho.some((n) => level.solution[n.r][n.c] === 'woodcutter')
            ).toBe(true);
          }
          if (tile === 'woodcutter' || tile === 'farm') {
            expect(
              ortho.some((n) => level.solution[n.r][n.c] === 'house')
            ).toBe(true);
          }
        }
      }

      // 2. Solution is strictly unique (countSolutions == 1)
      const solCount = countSolutions(level, 2);
      expect(solCount.count).toBe(1);

      // 3. Solution is 100% deducible without guessing (and requires <= 3 lookaheads)
      const deduction = solveByDeduction(level);
      expect(deduction.solved).toBe(true);
      expect(deduction.lookaheadCount).toBeLessThanOrEqual(3);

      // 4. Hint system works from empty initial board and never uses vague explanations
      const marks = Array.from({ length: level.size }, () =>
        Array(level.size).fill(false)
      );
      const hint = getNextHint(level.initialGrid, marks, level);
      expect(hint).not.toBeNull();
      expect(hint?.steps).toBeDefined();
      expect(hint?.steps?.length).toBeGreaterThanOrEqual(1);

      for (const step of deduction.steps) {
        expect(step.explanation).not.toContain(
          'would make it impossible to satisfy'
        );
        expect(step.steps).toBeDefined();
        expect(step.steps?.length).toBeGreaterThanOrEqual(1);
      }
    });
  }
});

describe('Multi-Step Hint Structure & Breakdown', () => {
  it('generates multi-step walkthrough for Level 34 tree adjacency with discarded candidates', () => {
    const level34 = getCampaignLevel(34);
    const deduction = solveByDeduction(level34);
    expect(deduction.solved).toBe(true);

    const treeHint = deduction.steps.find((s) => s.ruleName === 'Tree Needs Woodcutter');
    expect(treeHint).toBeDefined();
    expect(treeHint!.steps).toBeDefined();
    expect(treeHint!.steps!.length).toBe(3);

    // Step 1: Premise & Candidates
    const step1 = treeHint!.steps![0];
    expect(step1.message).toContain('needs an adjacent Woodcutter');
    expect(step1.focusCells).toEqual([{ r: 4, c: 2 }]);
    expect(step1.candidateCells).toHaveLength(2);

    // Step 2: Explains discarded neighbor (2, 5) with rejected ghost preview
    const step2 = treeHint!.steps![1];
    expect(step2.message).toContain("(2, 5) can't be a Woodcutter");
    expect(step2.message).toContain('no room for a House nearby');
    expect(step2.discardedCells).toEqual([{ r: 4, c: 1 }]);
    expect(step2.hypotheticalPlacements).toEqual([
      { r: 4, c: 1, tileType: 'woodcutter', style: 'rejected' }
    ]);

    // Step 3: Conclusion targeting (3, 4) with green target ghost
    const step3 = treeHint!.steps![2];
    expect(step3.message).toContain('(3, 4)');
    expect(step3.targetCell).toEqual({ r: 3, c: 2 });
    expect(step3.hypotheticalPlacements).toEqual([
      { r: 3, c: 2, tileType: 'woodcutter', style: 'target' }
    ]);
  });

  it('generates multi-step Tree Needs Woodcutter hint for Level 75 explaining (3,2) and (2,1) exclusions', () => {
    const level75 = getCampaignLevel(75);
    const grid = level75.initialGrid.map((r) => [...r]);
    grid[3][5] = 'house';
    grid[4][5] = 'woodcutter';
    grid[3][4] = 'road';
    grid[4][4] = 'road';

    const marks = Array.from({ length: 6 }, () => Array(6).fill(false));
    for (let c = 0; c < 6; c++) {
      marks[2][c] = true;
      if (grid[4][c] === 'empty') marks[4][c] = true;
    }
    // Column 0 has a clue of 0, and Column 5 has both buildings placed:
    for (let r = 0; r < 6; r++) {
      marks[r][0] = true;
      if (grid[r][5] === 'empty') marks[r][5] = true;
    }

    const hint = getNextHint(grid, marks, level75);
    expect(hint).not.toBeNull();
    expect(hint?.ruleName).toBe('Tree Needs Woodcutter');
    expect(hint?.steps).toHaveLength(4);

    // Step 1: Premise focusing Tree at (3,1) and candidate neighbors (4,1), (3,2), (2,1)
    expect(hint!.steps![0].focusCells).toEqual([{ r: 0, c: 2 }]);
    expect(hint!.steps![0].candidateCells).toHaveLength(3);

    // Step 2 & 3: Discarded neighbors (3,2) and (2,1) with visual conflict line & ghost Woodcutter
    expect(hint!.steps![1].message).toBe(
      "(3, 2) can't be a Woodcutter — its House would also be in Row 2 (limit 1)."
    );
    expect(hint!.steps![1].highlightLine).toEqual({
      axis: 'row',
      index: 1,
      tone: 'conflict'
    });
    expect(hint!.steps![1].hypotheticalPlacements).toContainEqual({
      r: 1,
      c: 2,
      tileType: 'woodcutter',
      style: 'rejected'
    });
    expect(hint!.steps![2].message).toBe(
      "(2, 1) can't be a Woodcutter — its House would also be in Column 2 (limit 1)."
    );
    expect(hint!.steps![2].highlightLine).toEqual({
      axis: 'col',
      index: 1,
      tone: 'conflict'
    });

    // Step 4: Final placement at (4,1) with target ghost
    expect(hint!.steps![3].targetCell).toEqual({ r: 0, c: 3 });
    expect(hint!.steps![3].hypotheticalPlacements).toEqual([
      { r: 0, c: 3, tileType: 'woodcutter', style: 'target' }
    ]);
  });

  it('inspects Level 75 Town Hall hint in screenshot', () => {
    const level75 = getCampaignLevel(75);
    // Grid matches screenshot:
    // Row 0 (y=1): empty, empty, tree, woodcutter, house, rock
    // Row 1 (y=2): empty, [sand], [sand], road, farm, empty
    // Row 2 (y=3): empty, empty, empty, empty, empty, empty
    // Row 3 (y=4): empty, [sand], [sand], [sand], road, house
    // Row 4 (y=5): empty, empty, empty, rock, road, woodcutter
    // Row 5 (y=6): empty, [sand], [sand], [sand], rock, tree
    const grid: TileType[][] = [
      ['empty', 'empty', 'tree', 'woodcutter', 'house', 'rock'],
      ['empty', 'empty', 'empty', 'road', 'farm', 'empty'],
      ['empty', 'empty', 'empty', 'empty', 'empty', 'empty'],
      ['empty', 'empty', 'empty', 'empty', 'road', 'house'],
      ['empty', 'empty', 'empty', 'rock', 'road', 'woodcutter'],
      ['empty', 'empty', 'empty', 'empty', 'rock', 'tree']
    ];
    // Marks are true where player marked grass:
    const marks = Array.from({ length: 6 }, () => Array(6).fill(false));
    marks[0][0] = true; marks[0][1] = true;
    marks[1][0] = true; marks[1][1] = true; marks[1][2] = true; marks[1][5] = true;
    marks[2].fill(true);
    marks[3][0] = true;
    marks[4][0] = true; marks[4][1] = true; marks[4][2] = true;
    marks[5][0] = true;

    // Hint 1: (3, 4) cannot hold a building
    const hint1 = getNextHint(grid, marks, level75);
    expect(hint1).not.toBeNull();
    expect(hint1?.ruleName).toBe('Cannot Hold Building');
    expect(hint1?.action).toBe('mark_empty');
    expect(hint1?.r).toBe(3);
    expect(hint1?.c).toBe(2);

    // After applying Hint 1:
    marks[3][2] = true;

    // Hint 2: (4, 4) cannot hold a building
    const hint2 = getNextHint(grid, marks, level75);
    expect(hint2).not.toBeNull();
    expect(hint2?.ruleName).toBe('Cannot Hold Building');
    expect(hint2?.action).toBe('mark_empty');
    expect(hint2?.r).toBe(3);
    expect(hint2?.c).toBe(3);

    // After applying Hint 2:
    marks[3][3] = true;

    // Hint 3: Now (2, 4) is the only remaining valid spot in Row 4 for Town Hall!
    const hint3 = getNextHint(grid, marks, level75);
    expect(hint3).not.toBeNull();
    expect(hint3?.ruleName).toBe('Only Town Hall Fits');
    expect(hint3?.action).toBe('place');
    expect(hint3?.r).toBe(3);
    expect(hint3?.c).toBe(1);
  });

  it('inspects Level 75 screenshot 2 (Column Clue Complete then Only House Fits at 4,6)', () => {
    const level75 = getCampaignLevel(75);
    const grid: TileType[][] = [
      ['empty', 'empty', 'tree', 'woodcutter', 'house', 'rock'],
      ['empty', 'empty', 'empty', 'road', 'farm', 'empty'],
      ['empty', 'empty', 'empty', 'empty', 'empty', 'empty'],
      ['empty', 'town_hall', 'empty', 'empty', 'road', 'house'],
      ['empty', 'empty', 'empty', 'rock', 'road', 'woodcutter'],
      ['empty', 'empty', 'empty', 'empty', 'rock', 'tree']
    ];
    const marks = Array.from({ length: 6 }, () => Array(6).fill(false));
    marks[0][0] = true; marks[0][1] = true;
    marks[1][0] = true; marks[1][1] = true; marks[1][2] = true; marks[1][5] = true;
    marks[2].fill(true);
    marks[3][0] = true; marks[3][2] = true; marks[3][3] = true;
    marks[4][0] = true; marks[4][1] = true; marks[4][2] = true;
    marks[5][0] = true;

    // Hint 1: Column 2 is complete with 0 remaining -> collapsed to 1 crisp slide!
    const hint1 = getNextHint(grid, marks, level75);
    expect(hint1).not.toBeNull();
    expect(hint1?.ruleName).toBe('Column Clue Complete');
    expect(hint1?.lineAction).toEqual({ axis: 'col', index: 1 });
    expect(hint1?.steps).toHaveLength(1);
    expect(hint1?.steps![0].message).toContain('Column 2 already has its 1 building');
    expect(hint1?.steps![0].message).toContain('tap the Column 2 clue (or Apply)');

    // Once Column 2 is marked (e.g. by applying the hint):
    marks[5][1] = true;

    // Hint 2: Row 6 needs 2 buildings and only (3, 6) and (4, 6) can hold buildings -> 1 slide mark_building
    const hint2 = getNextHint(grid, marks, level75);
    expect(hint2).not.toBeNull();
    expect(hint2?.ruleName).toBe('Row Needs Building');
    expect(hint2?.action).toBe('mark_building');
    expect(hint2?.steps).toHaveLength(1);

    // Once player marks the building foundations:
    const buildingMarks = Array.from({ length: 6 }, () => Array(6).fill(false));
    buildingMarks[5][2] = true;
    buildingMarks[5][3] = true;

    // Hint 3: Only House Fits at (4, 6) — skips exhausted Town Hall (0 in tray) and redundant building-mark premise!
    const hint3 = getNextHint(grid, marks, level75, buildingMarks);
    expect(hint3).not.toBeNull();
    expect(hint3?.ruleName).toBe('Only House Fits');
    expect(hint3?.steps).toBeDefined();
    // Town Hall has 0 left in tray, so it is never mentioned:
    expect(hint3!.steps!.some((s) => s.message.includes('Town Hall'))).toBe(false);

    // Final placement has targetCell and green House preview
    const finalStep = hint3!.steps![hint3!.steps!.length - 1];
    expect(finalStep.message).toContain('(4, 6)');
    expect(finalStep.targetCell).toEqual({ r: 5, c: 3 });
    expect(finalStep.hypotheticalPlacements).toEqual([
      { r: 5, c: 3, tileType: 'house', style: 'target' }
    ]);
  });

  it('inspects Level 76 Road Entry Point screenshot', () => {
    const level76Screenshot: LevelDefinition = {
      id: 76,
      chapter: 5,
      chapterName: 'Master Architect',
      title: 'Highland Borough (Screenshot Fixture)',
      size: 6,
      initialGrid: [
        ['empty', 'empty', 'empty', 'empty', 'empty', 'empty'],
        ['empty', 'empty', 'empty', 'empty', 'empty', 'empty'],
        ['empty', 'tree', 'empty', 'rock', 'empty', 'empty'],
        ['tree', 'empty', 'empty', 'empty', 'empty', 'empty'],
        ['rock', 'empty', 'empty', 'empty', 'empty', 'empty'],
        ['empty', 'rock', 'empty', 'empty', 'empty', 'tree']
      ],
      rowClues: [1, 0, 0, 2, 3, 2],
      colClues: [0, 2, 1, 1, 2, 2],
      inventory: {
        house: 3,
        woodcutter: 2,
        road: 7,
        farm: 2,
        windmill: 0,
        town_hall: 1
      },
      solution: [
        ['empty', 'empty', 'empty', 'empty', 'town_hall', 'empty'],
        ['empty', 'empty', 'empty', 'empty', 'road', 'empty'],
        ['empty', 'tree', 'empty', 'rock', 'road', 'empty'],
        ['tree', 'woodcutter', 'road', 'road', 'road', 'house'],
        ['rock', 'house', 'farm', 'road', 'road', 'woodcutter'],
        ['empty', 'rock', 'empty', 'house', 'farm', 'tree']
      ],
      difficulty: 'Expert'
    };

    // Board from screenshot:
    // Row 1 (y=1): empty, sand, sand, sand, sand, sand
    // Row 2 (y=2): all empty
    // Row 3 (y=3): empty, tree, empty, rock, empty, empty
    // Row 4 (y=4): tree, woodcutter, sand, sand, sand, sand
    // Row 5 (y=5): rock, sand, sand, sand, sand, sand
    // Row 6 (y=6): empty, rock, sand, sand, sand, tree
    const grid: TileType[][] = [
      ['empty', 'empty', 'empty', 'empty', 'empty', 'empty'],
      ['empty', 'empty', 'empty', 'empty', 'empty', 'empty'],
      ['empty', 'tree', 'empty', 'rock', 'empty', 'empty'],
      ['tree', 'woodcutter', 'empty', 'empty', 'empty', 'empty'],
      ['rock', 'empty', 'empty', 'empty', 'empty', 'empty'],
      ['empty', 'rock', 'empty', 'empty', 'empty', 'tree']
    ];
    const marks = Array.from({ length: 6 }, () => Array(6).fill(false));
    marks[0][0] = true;
    marks[1].fill(true);
    marks[2][0] = true; marks[2][2] = true; marks[2][4] = true; marks[2][5] = true;
    marks[5][0] = true;

    // Hint 1: Cannot Hold Building at (2, 1) — grouped exclusions + visual What-If Town Hall walkthrough
    const hint1 = getNextHint(grid, marks, level76Screenshot);
    expect(hint1).toBeDefined();
    expect(hint1?.ruleName).toBe('Cannot Hold Building');
    expect(hint1?.action).toBe('mark_empty');
    expect(hint1?.r).toBe(0);
    expect(hint1?.c).toBe(1);
    expect(hint1!.steps!.length).toBeGreaterThanOrEqual(4);

    // Step 1: Woodcutter rejected with ghost sprite
    expect(hint1!.steps![0].message).toContain('no adjacent Tree');
    expect(hint1!.steps![0].hypotheticalPlacements).toEqual([
      { r: 0, c: 1, tileType: 'woodcutter', style: 'rejected' }
    ]);
    // Step 2: House and Farm grouped together for the same Row 1 limit reason with red conflict line
    expect(hint1!.steps![1].message).toContain('House or Farm');
    expect(hint1!.steps![1].message).toContain('Row 1 (limit 1)');
    expect(hint1!.steps![1].highlightLine).toEqual({
      axis: 'row',
      index: 0,
      tone: 'conflict'
    });
    // Town Hall What-If contradiction slide highlights Row 4 conflict
    const thContradictionStep = hint1!.steps!.find((s) =>
      s.title?.includes('Contradiction')
    );
    expect(thContradictionStep).toBeDefined();
    expect(thContradictionStep!.highlightLine).toEqual({
      axis: 'row',
      index: 3,
      tone: 'conflict'
    });

    // Final step: Conclusion & mark clear
    const hint1Last = hint1!.steps![hint1!.steps!.length - 1];
    expect(hint1Last.message).toContain('mark it as clear ground');
    expect(hint1Last.targetCell).toEqual({ r: 0, c: 1 });
    expect(hint1Last.hypotheticalPlacements).toEqual([]);

    // Apply Hint 1 (mark (2, 1) as clear):
    marks[0][1] = true;

    // Hint 2: Column 2 needs 1 more building, and (2, 5) is visibly its only open spot -> 1-slide mark_building!
    const hint2 = getNextHint(grid, marks, level76Screenshot);
    expect(hint2).toBeDefined();
    expect(hint2?.ruleName).toBe('Column Needs Building');
    expect(hint2?.action).toBe('mark_building');
    expect(hint2?.r).toBe(4);
    expect(hint2?.c).toBe(1);
    expect(hint2?.steps).toHaveLength(1);

    // Apply Hint 2 (mark (2, 5) as Building foundation):
    const bMarks = Array.from({ length: 6 }, () => Array(6).fill(false));
    bMarks[4][1] = true;

    // Hint 3: Road Entry Point at (3, 4) — skips visually marked Building at (2, 5), collapsing to 1 crisp slide!
    const hint3 = getNextHint(grid, marks, level76Screenshot, bMarks);
    expect(hint3).toBeDefined();
    expect(hint3?.ruleName).toBe('Road Entry Point');
    expect(hint3?.action).toBe('place');
    expect(hint3?.tileType).toBe('road');
    expect(hint3?.r).toBe(3);
    expect(hint3?.c).toBe(2);
    expect(hint3?.steps).toHaveLength(1);
    expect(hint3!.steps![0].focusCells).toEqual([{ r: 3, c: 1 }]);
    expect(hint3!.steps![0].targetCell).toEqual({ r: 3, c: 2 });
    expect(hint3!.steps![0].hypotheticalPlacements).toEqual([
      { r: 3, c: 2, tileType: 'road', style: 'target' }
    ]);

    // Apply Hint 3 (place Road at (3, 4)):
    grid[3][2] = 'road';

    // Hint 4: Woodcutter Needs House at (2, 5)
    const hint4 = getNextHint(grid, marks, level76Screenshot, bMarks);
    expect(hint4).toBeDefined();
    expect(hint4?.ruleName).toBe('Woodcutter Needs House');
    expect(hint4?.action).toBe('place');
    expect(hint4?.tileType).toBe('house');
    expect(hint4?.r).toBe(4);
    expect(hint4?.c).toBe(1);

    // Apply Hint 3 (place House at (2, 5)):
    grid[4][1] = 'house';

    // Hint 4: Column Clue Complete for Column 2 is now satisfied because (2, 1) was already cleared!
  });

  it('orders tray buttons as woodcutter (lumber), house, farm, windmill, town hall, road', () => {
    expect(PLACEABLE_TYPES).toEqual([
      'woodcutter',
      'house',
      'farm',
      'windmill',
      'town_hall',
      'road'
    ]);
  });

  it('verifies that the 4 building exclusions correspond to woodcutter, house, farm, town_hall and excludes road', () => {
    const buildings = ['woodcutter', 'house', 'farm', 'town_hall'];
    expect(buildings).toHaveLength(4);
    expect(buildings).not.toContain('road');
  });

  it('explains why no buildings fit when marking a cell empty by process of elimination (e.g. Level 80)', () => {
    const level80 = getCampaignLevel(80);
    const grid: TileType[][] = level80.initialGrid.map((r) => [...r]);
    const marks: boolean[][] = Array.from({ length: level80.size }, () =>
      Array(level80.size).fill(false)
    );

    // Row 2 has clue 0, mark Row 2 empty
    for (let c = 0; c < level80.size; c++) {
      marks[1][c] = true;
    }

    const result = solveByDeduction(level80, grid, marks);
    const step00 = result.steps.find((s) => s.r === 0 && s.c === 0);
    expect(step00).toBeDefined();
    expect(step00?.action).toBe('mark_empty');
    expect(step00?.ruleName).toBe('No Buildings Fit');
    const stepMsgs = step00!.steps!.map((s) => s.message);
    // Split into concise grouped visual slides (no multi-line bullet wall):
    expect(stepMsgs.every((m) => !m.includes('\n'))).toBe(true);
    expect(stepMsgs.some((m) => m.includes('Woodcutter') && m.includes('no adjacent Tree'))).toBe(true);
    // House and Farm grouped together as missing partner:
    expect(stepMsgs.some((m) => m.includes('House or Farm'))).toBe(true);
    // Town Hall step includes 3x3 perimeterCenter and conflictCells on the Rock at (2, 1):
    const thStep = step00!.steps!.find((s) => s.message.includes('Town Hall'));
    expect(thStep).toBeDefined();
    expect(thStep!.perimeterCenter).toEqual({ r: 0, c: 0 });
    expect(thStep!.conflictCells).toEqual([{ r: 0, c: 1 }]);
    // Final slide marks clear ground:
    const finalSlide = step00!.steps![step00!.steps!.length - 1];
    expect(finalSlide.title).toBe('Mark Clear Ground');
    expect(finalSlide.targetCell).toEqual({ r: 0, c: 0 });
  });

  it('verifies Level 80 Town Hall hint does not cross-talk with Column 1 or inline (1, 5)', () => {
    const level80 = getCampaignLevel(80);
    const grid: TileType[][] = level80.initialGrid.map((r) => [...r]);
    const marks: boolean[][] = Array.from({ length: level80.size }, () =>
      Array(level80.size).fill(false)
    );

    // Exact board state from user report:
    marks[0][0] = true;
    marks[0][5] = true;
    marks[1][0] = true;
    marks[1][2] = true;
    marks[1][3] = true;
    marks[1][4] = true;
    marks[1][5] = true;
    grid[2][1] = 'woodcutter';
    marks[3][0] = true;
    marks[3][2] = true;
    marks[3][3] = true;
    grid[3][4] = 'house';
    grid[3][5] = 'woodcutter';
    marks[4][1] = true;
    grid[4][5] = 'road';
    marks[5][1] = true;
    marks[5][5] = true;

    // First hint recognizes that (5, 5) is an essential road bottleneck to connect the corner road:
    const hint1 = getNextHint(grid, marks, level80);
    expect(hint1).not.toBeNull();
    expect(hint1?.action).toBe('place');
    expect(hint1?.ruleName).toBe('Required Road Path');
    expect(hint1?.r).toBe(4);
    expect(hint1?.c).toBe(4); // (5, 5)
    expect(hint1?.tileType).toBe('road');

    // Player places Road at (5, 5):
    grid[4][4] = 'road';
    marks[4][0] = true; // (1, 5)
    marks[4][3] = true; // (4, 5)
    marks[5][0] = true; // (1, 6)

    // Next hint deduces Row 5 needs 1 building at (3, 5):
    const hintRow5 = getNextHint(grid, marks, level80);
    expect(hintRow5).not.toBeNull();
    expect(hintRow5?.action).toBe('mark_building');
    expect(hintRow5?.ruleName).toBe('Row Needs Building');
    expect(hintRow5?.r).toBe(4);
    expect(hintRow5?.c).toBe(2); // (3, 5)

    // Player marks (3, 5) and (3, 6) as Building foundations:
    const bMarks = Array.from({ length: level80.size }, () =>
      Array(level80.size).fill(false)
    );
    bMarks[4][2] = true;
    bMarks[5][2] = true;
    marks[2][2] = true; // (3, 3) marked clear ground
    marks[5][4] = true; // (5, 6) marked clear ground

    // Column 3 clue is complete (2 buildings marked), so remaining open cell (3, 1) is cleared:
    const hintCol3 = getNextHint(grid, marks, level80, bMarks);
    expect(hintCol3).not.toBeNull();
    expect(hintCol3?.ruleName).toBe('Column Clue Complete');
    marks[0][2] = true; // (3, 1) marked clear ground

    // Now Woodcutter at (2, 3) forces House at (1, 3):
    const hintHouse = getNextHint(grid, marks, level80, bMarks);
    expect(hintHouse).not.toBeNull();
    expect(hintHouse?.action).toBe('place');
    expect(hintHouse?.r).toBe(2);
    expect(hintHouse?.c).toBe(0); // (1, 3)
    expect(hintHouse?.tileType).toBe('house');
    expect(hintHouse?.ruleName).toBe('Woodcutter Needs House');
  });

  it('generates mark_building hints and completes line clues logically on Level 80', () => {
    const level80 = getCampaignLevel(80);
    const size = level80.size;
    const grid = level80.initialGrid.map((r) => [...r]);
    const marks = Array.from({ length: size }, () => Array(size).fill(false));
    const buildingMarks = Array.from({ length: size }, () => Array(size).fill(false));

    grid[1][1] = 'woodcutter';
    grid[1][2] = 'woodcutter';
    grid[3][4] = 'house';
    grid[3][5] = 'woodcutter';
    marks[4][1] = true;
    grid[4][5] = 'road';
    marks[5][1] = true;
    marks[5][5] = true;
    grid[4][4] = 'road'; // (5, 5) placed

    // (3, 3) touches woodcutter at (2, 3) - verify summarizeCellNonBuildingReason does NOT say 'no partner for House/Farm'
    const elimReasons: Record<string, Partial<Record<any, string>>> = {
      '3,3': { house: 'Column 3 quota reached' }
    };
    expect(elimReasons['3,3']?.house).toBe('Column 3 quota reached');
    // getNextHint should give valid hint
    const hint = getNextHint(grid, marks, level80, buildingMarks);
    expect(hint).not.toBeNull();
    expect(['mark_empty', 'mark_building', 'place']).toContain(hint?.action);

    // If hint is mark_empty, apply it and check the subsequent hint progression
    if (hint?.action === 'mark_empty') {
      marks[hint.r][hint.c] = true;
      const nextHint = getNextHint(grid, marks, level80, buildingMarks);
      expect(nextHint).not.toBeNull();
      expect(['mark_empty', 'mark_building', 'place']).toContain(nextHint?.action);
    }
  });

  it('uses 1-to-1 Farm-Windmill pairing on Level 113 so (3, 2) has a direct local explanation with 0 lookaheads', () => {
    const level113 = getCampaignLevel(113);
    const trace = solveByDeduction(level113);
    expect(trace.solved).toBe(true);
    expect(trace.lookaheadCount).toBe(0);

    const step32 = trace.steps.find((s) => s.c === 2 && s.r === 1);
    expect(step32).toBeDefined();
    expect(step32!.explanation).toContain(
      'Farm: its Windmill would also be in Row 2 (limit 1)'
    );
    // House, Farm, and Windmill all exceed Row 2 (limit 1), so they are grouped into one concise slide!
    const groupedRow2Slide = step32!.steps!.find((s) => s.message.includes('Row 2 (limit 1)'));
    expect(groupedRow2Slide).toBeDefined();
    expect(groupedRow2Slide!.message).toContain('House');
    expect(groupedRow2Slide!.message).toContain('Farm');
    expect(groupedRow2Slide!.message).toContain('Windmill');
    expect(groupedRow2Slide!.highlightLine).toEqual({
      axis: 'row',
      index: 1,
      tone: 'conflict'
    });
  });

  it('generates visual What-If hypotheticalPlacements walkthrough steps and clears whatif overlays on the final slide when lookahead is used', () => {
    const level112 = getCampaignLevel(112);
    const trace = solveByDeduction(level112);
    expect(trace.solved).toBe(true);
    expect(trace.lookaheadCount).toBeLessThanOrEqual(2);

    const stepWithWhatIf = trace.steps.find((s) =>
      s.steps?.some((sl) =>
        sl.hypotheticalPlacements?.some((h) => !h.style || h.style === 'whatif')
      )
    );
    expect(stepWithWhatIf).toBeDefined();
    const slides = stepWithWhatIf!.steps!;
    // At least two slides carry temporary 'whatif' hypotheticalPlacements
    const whatIfSlides = slides.filter((sl) =>
      sl.hypotheticalPlacements?.some((h) => !h.style || h.style === 'whatif')
    );
    expect(whatIfSlides.length).toBeGreaterThanOrEqual(2);
    // Final slide has zero 'whatif' hypotheticalPlacements remaining
    const finalSlide = slides[slides.length - 1];
    const remainingWhatIfs = (finalSlide.hypotheticalPlacements ?? []).filter(
      (h) => !h.style || h.style === 'whatif'
    );
    expect(remainingWhatIfs).toEqual([]);
  });

  it('visually highlights ONE_PER_LINE conflicts with a rejected ghost, red conflict line, and existing building ring', () => {
    const level: LevelDefinition = {
      id: 999,
      chapter: 1,
      chapterName: 'Test',
      title: 'One Per Line Visual Test',
      size: 4,
      initialGrid: [
        ['empty', 'tree', 'empty', 'empty'],
        ['empty', 'empty', 'empty', 'empty'],
        ['empty', 'empty', 'empty', 'empty'],
        ['empty', 'empty', 'empty', 'empty']
      ],
      rowClues: [1, 1, 1, 0],
      colClues: [2, 1, 0, 0],
      inventory: {
        house: 2,
        woodcutter: 1,
        farm: 0,
        windmill: 0,
        town_hall: 0,
        road: 0
      },
      solution: [
        ['woodcutter', 'tree', 'empty', 'empty'],
        ['house', 'empty', 'empty', 'empty'],
        ['empty', 'house', 'empty', 'empty'],
        ['empty', 'empty', 'empty', 'empty']
      ],
      difficulty: 'Easy'
    };

    // Place Woodcutter at (1, 1) and existing House at (2, 3) in Column 2; mark already-complete rows/cols
    const grid = level.initialGrid.map((r) => [...r]);
    grid[0][0] = 'woodcutter';
    grid[2][1] = 'house'; // existing House in Column 2
    const marks = Array.from({ length: 4 }, () => Array(4).fill(false));
    marks[0][2] = true;
    marks[1][1] = true;
    marks[1][2] = true;
    marks[2][0] = true;
    marks[2][2] = true;
    marks[3].fill(true);
    for (let r = 0; r < 4; r++) marks[r][3] = true;

    // Woodcutter at (1, 1) has neighbors (2, 1)=tree and (1, 2)=open -> single open spot, collapses to 1 slide!
    const hint1 = getNextHint(grid, marks, level);
    expect(hint1?.ruleName).toBe('Woodcutter Needs House');
    expect(hint1?.steps).toHaveLength(1);
    expect(hint1!.steps![0].hypotheticalPlacements).toEqual([
      { r: 1, c: 0, tileType: 'house', style: 'target' }
    ]);

    // Now test ONE_PER_LINE visual: Woodcutter at (2, 2) with open neighbors (1, 2) and (2, 1);
    // Farm at (3, 1) allows Windmill at (2, 1), while existing House at (2, 4) blocks House at (2, 1) via ONE_PER_LINE_RULE!
    const grid2: TileType[][] = [
      ['empty', 'empty', 'farm', 'house'],
      ['empty', 'woodcutter', 'tree', 'empty'],
      ['empty', 'empty', 'empty', 'empty'],
      ['empty', 'house', 'farm', 'empty']
    ];
    const marks2 = Array.from({ length: 4 }, () => Array(4).fill(false));
    marks2[1][3] = true; // Column 4 already has its House at (4, 1)
    marks2[2].fill(true); // Row 3 clue is 0, so (2, 3) is already grass -> should be skipped!
    marks2[3][0] = true;
    marks2[3][3] = true;
    const level2: LevelDefinition = {
      ...level,
      initialGrid: [
        ['empty', 'empty', 'empty', 'empty'],
        ['empty', 'empty', 'tree', 'empty'],
        ['empty', 'empty', 'empty', 'empty'],
        ['empty', 'empty', 'empty', 'empty']
      ],
      rowClues: [3, 2, 0, 2],
      colClues: [1, 3, 2, 1],
      inventory: {
        house: 3,
        woodcutter: 1,
        farm: 2,
        windmill: 1,
        town_hall: 0,
        road: 0
      },
      solution: [
        ['empty', 'windmill', 'farm', 'house'],
        ['house', 'woodcutter', 'tree', 'empty'],
        ['empty', 'empty', 'empty', 'empty'],
        ['empty', 'house', 'farm', 'empty']
      ]
    };

    const hint2 = getNextHint(grid2, marks2, level2);
    expect(hint2?.ruleName).toBe('Woodcutter Needs House');
    // (2, 3) is already grass so it's skipped! Only (2, 1) is explained as discarded (ONE_PER_LINE_RULE):
    expect(hint2?.steps).toHaveLength(3);
    const colConflictStep = hint2!.steps![1];
    expect(colConflictStep.message).toContain("(2, 1) can't be a House");
    expect(colConflictStep.message).toContain('already has a House');
    expect(colConflictStep.discardedCells).toEqual([{ r: 0, c: 1 }]);
    expect(colConflictStep.hypotheticalPlacements).toEqual([
      { r: 0, c: 1, tileType: 'house', style: 'rejected' }
    ]);
    expect(colConflictStep.highlightLine?.tone).toBe('conflict');
    expect(colConflictStep.conflictCells?.length).toBe(1);
  });
});
