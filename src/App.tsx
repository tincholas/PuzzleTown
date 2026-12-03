import React, { useEffect, useMemo, useState } from 'react';
import confetti from 'canvas-confetti';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Info,
  Lightbulb,
  Sparkles,
  Star,
  Share2,
  ThumbsDown,
  ThumbsUp
} from 'lucide-react';
import {
  ActiveTool,
  BuildingTray,
  TouchActionMode
} from './components/BuildingTray';
import { GameBoard } from './components/GameBoard';
import { HeaderBar } from './components/HeaderBar';
import { LevelSelectModal } from './components/LevelSelectModal';
import { RulesModal } from './components/RulesModal';
import {
  CAMPAIGN_CONFIGS,
  generateBonusCustomLevel,
  getCampaignLevel
} from './engine/campaignLevels';
import { getNextHint } from './engine/solver';
import {
  BUILDING_TYPES,
  BuildingType,
  Coord,
  DeductionHint,
  isFixedObstacle,
  LevelDefinition,
  PLACEABLE_TYPES,
  PlaceableType,
  TileType
} from './engine/types';
import { validateBoard } from './engine/validator';
import {
  FeedbackRating,
  getSavedFeedback,
  initAnalytics,
  trackLevelComplete,
  trackLevelFeedback,
  trackLevelStart
} from './utils/analytics';
import {
  isSfxEnabled,
  isSoundMuted,
  playEmptyPopCascadeSound,
  playErrorSound,
  playLineClueRippleSound,
  playMarkEmptySound,
  playPlaceBuildingSound,
  playPlaceRoadSound,
  playSelectToolSound,
  playVictorySound,
  setSfxEnabled,
  toggleSound
} from './utils/sound';
import {
  isMusicEnabled,
  setMusicEnabled,
  startMusic,
  stopMusic
} from './utils/music';
import {
  hapticTap,
  isVibrationEnabled,
  setVibrationEnabled
} from './utils/haptics';
import { SettingsModal } from './components/SettingsModal';
import { pwaManager } from './pwaManager';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { shareLevelChallenge } from './utils/share';

interface HistorySnapshot {
  grid: TileType[][];
  marks: boolean[][];
  buildingMarks: boolean[][];
  excludedByCell: Set<PlaceableType>[][];
}

const STORAGE_KEY_PROGRESS = 'puzzletown_progress_v1';
const STORAGE_KEY_ACTIVE_SESSION = 'puzzletown_active_session_v1';

interface SavedProgress {
  currentLevelId: number;
  starsByLevel: Record<number, number>;
}

interface SavedSession {
  levelId: number;
  grid: TileType[][];
  marks: boolean[][];
  buildingMarks?: boolean[][];
  excludedByCell: PlaceableType[][][];
  history: Array<{
    grid: TileType[][];
    marks: boolean[][];
    buildingMarks?: boolean[][];
    excludedByCell: PlaceableType[][][];
  }>;
  hintsUsed: number;
  mistakesMade: number;
}

function loadSavedProgress(): SavedProgress {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PROGRESS);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        currentLevelId: parsed.currentLevelId ?? 1,
        starsByLevel: parsed.starsByLevel ?? {}
      };
    }
  } catch {
    // ignore storage errors
  }
  return { currentLevelId: 1, starsByLevel: {} };
}

function createEmptyExcludedGrid(size: number): Set<PlaceableType>[][] {
  return Array.from({ length: size }, () =>
    Array.from({ length: size }, () => new Set<PlaceableType>())
  );
}

function cloneExcludedGrid(
  src: Set<PlaceableType>[][]
): Set<PlaceableType>[][] {
  return src.map((row) => row.map((s) => new Set(s)));
}

function loadSavedSession(level: LevelDefinition): {
  grid: TileType[][];
  marks: boolean[][];
  buildingMarks: boolean[][];
  excludedByCell: Set<PlaceableType>[][];
  history: HistorySnapshot[];
  hintsUsed: number;
  mistakesMade: number;
} | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_ACTIVE_SESSION);
    if (!raw) return null;
    const data: SavedSession = JSON.parse(raw);
    if (data.levelId !== level.id) return null;
    if (!Array.isArray(data.grid) || data.grid.length !== level.size) return null;

    // Verify terrain matches current level definition
    for (let r = 0; r < level.size; r++) {
      for (let c = 0; c < level.size; c++) {
        const initTile = level.initialGrid[r][c];
        if ((initTile === 'tree' || initTile === 'rock') && data.grid[r][c] !== initTile) {
          return null;
        }
      }
    }

    const marks =
      Array.isArray(data.marks) && data.marks.length === level.size
        ? data.marks
        : Array.from({ length: level.size }, () => Array(level.size).fill(false));

    const buildingMarks =
      Array.isArray(data.buildingMarks) && data.buildingMarks.length === level.size
        ? data.buildingMarks
        : Array.from({ length: level.size }, () => Array(level.size).fill(false));

    const excludedByCell = createEmptyExcludedGrid(level.size);
    if (Array.isArray(data.excludedByCell) && data.excludedByCell.length === level.size) {
      for (let r = 0; r < level.size; r++) {
        for (let c = 0; c < level.size; c++) {
          if (Array.isArray(data.excludedByCell[r][c])) {
            excludedByCell[r][c] = new Set(data.excludedByCell[r][c]);
          }
        }
      }
    }

    const history: HistorySnapshot[] = [];
    if (Array.isArray(data.history)) {
      for (const h of data.history) {
        if (h && Array.isArray(h.grid) && Array.isArray(h.marks) && Array.isArray(h.excludedByCell)) {
          const snapshotExcluded = createEmptyExcludedGrid(level.size);
          for (let r = 0; r < level.size; r++) {
            for (let c = 0; c < level.size; c++) {
              if (Array.isArray(h.excludedByCell[r]?.[c])) {
                snapshotExcluded[r][c] = new Set(h.excludedByCell[r][c]);
              }
            }
          }
          history.push({
            grid: h.grid,
            marks: h.marks,
            buildingMarks:
              Array.isArray(h.buildingMarks) && h.buildingMarks.length === level.size
                ? h.buildingMarks
                : Array.from({ length: level.size }, () => Array(level.size).fill(false)),
            excludedByCell: snapshotExcluded
          });
        }
      }
    }

    return {
      grid: data.grid,
      marks,
      buildingMarks,
      excludedByCell,
      history,
      hintsUsed: typeof data.hintsUsed === 'number' ? data.hintsUsed : 0,
      mistakesMade: typeof data.mistakesMade === 'number' ? data.mistakesMade : 0
    };
  } catch {
    return null;
  }
}

export const App: React.FC = () => {
  const [savedProgress, setSavedProgress] =
    useState<SavedProgress>(loadSavedProgress);

  const [level, setLevel] = useState<LevelDefinition>(() =>
    getCampaignLevel(savedProgress.currentLevelId)
  );

  const initialSession = useMemo(
    () => loadSavedSession(level),
    []
  );

  const [grid, setGrid] = useState<TileType[][]>(() =>
    initialSession ? initialSession.grid : level.initialGrid.map((r) => [...r])
  );
  const [marks, setMarks] = useState<boolean[][]>(() =>
    initialSession
      ? initialSession.marks
      : Array.from({ length: level.size }, () => Array(level.size).fill(false))
  );
  const [buildingMarks, setBuildingMarks] = useState<boolean[][]>(() =>
    initialSession
      ? initialSession.buildingMarks
      : Array.from({ length: level.size }, () => Array(level.size).fill(false))
  );
  const [excludedByCell, setExcludedByCell] = useState<
    Set<PlaceableType>[][]
  >(() => (initialSession ? initialSession.excludedByCell : createEmptyExcludedGrid(level.size)));

  const [history, setHistory] = useState<HistorySnapshot[]>(() =>
    initialSession ? initialSession.history : []
  );

  const [activeTool, setActiveTool] = useState<ActiveTool>(() => {
    const firstActive = PLACEABLE_TYPES.find((t) => level.inventory[t] > 0);
    return firstActive ?? 'house';
  });

  const [actionMode, setActionMode] = useState<TouchActionMode>('build');

  const [activeHint, setActiveHint] = useState<DeductionHint | null>(null);
  const [hintStepIndex, setHintStepIndex] = useState<number>(0);
  const [hintsUsed, setHintsUsed] = useState<number>(() =>
    initialSession ? initialSession.hintsUsed : 0
  );
  const [mistakesMade, setMistakesMade] = useState<number>(() =>
    initialSession ? initialSession.mistakesMade : 0
  );
  const [selectedCell, setSelectedCell] = useState<Coord | null>(null);
  const [showRulesModal, setShowRulesModal] = useState<boolean>(false);
  const [showLevelsModal, setShowLevelsModal] = useState<boolean>(false);
  const [dismissedTip, setDismissedTip] = useState<boolean>(false);

  // PWA update notification state
  const [hasPwaUpdate, setHasPwaUpdate] = useState<boolean>(() =>
    pwaManager.getHasUpdate()
  );
  const [dismissedUpdateToast, setDismissedUpdateToast] = useState<boolean>(false);

  useEffect(() => {
    return pwaManager.subscribe((hasUpdate) => {
      setHasPwaUpdate(hasUpdate);
    });
  }, []);

  const clearActiveHint = () => {
    setActiveHint(null);
    setHintStepIndex(0);
  };

  // Animations & Sound
  const [justPlacedCell, setJustPlacedCell] = useState<Coord | null>(null);
  const [newlyBuiltCells, setNewlyBuiltCells] = useState<Record<string, number>>({});
  const [poppingEmptyCells, setPoppingEmptyCells] = useState<Record<string, number>>({});
  const [showVictoryModal, setShowVictoryModal] = useState<boolean>(false);
  const [animatingLine, setAnimatingLine] = useState<{
    axis: 'row' | 'col';
    index: number;
  } | null>(null);
  // Settings & Audio Toggles
  const [showSettingsModal, setShowSettingsModal] = useState<boolean>(false);
  const [sfxOn, setSfxOn] = useState<boolean>(() => isSfxEnabled());
  const [musicOn, setMusicOn] = useState<boolean>(() => isMusicEnabled());
  const [vibrationOn, setVibrationOn] = useState<boolean>(() => isVibrationEnabled());
  const [shareToast, setShareToast] = useState<string | null>(null);
  const [challengeNotice, setChallengeNotice] = useState<{
    levelId: number;
    label?: string;
    stars?: number;
  } | null>(null);

  // Native Android hardware back-button integration
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    const backListenerPromise = CapApp.addListener('backButton', () => {
      if (showRulesModal) {
        setShowRulesModal(false);
      } else if (showLevelsModal) {
        setShowLevelsModal(false);
      } else if (showSettingsModal) {
        setShowSettingsModal(false);
      } else if (showVictoryModal) {
        setShowVictoryModal(false);
      } else if (activeHint) {
        clearActiveHint();
      }
    });

    return () => {
      backListenerPromise.then((handle) => handle.remove()).catch(() => {});
    };
  }, [
    showRulesModal,
    showLevelsModal,
    showSettingsModal,
    showVictoryModal,
    activeHint
  ]);

  const handleToggleSfx = () => {
    const next = !sfxOn;
    setSfxOn(next);
    setSfxEnabled(next);
    if (next) {
      hapticTap('light');
    }
  };

  const handleToggleMusic = () => {
    const next = !musicOn;
    setMusicOn(next);
    setMusicEnabled(next);
    hapticTap('light');
  };

  const handleToggleVibration = () => {
    const next = !vibrationOn;
    setVibrationOn(next);
    setVibrationEnabled(next);
    if (next) {
      hapticTap('medium');
    }
  };

  // Player Level Feedback (Thumbs Up / Down)
  const [feedbackByLevel, setFeedbackByLevel] = useState<
    Record<number, FeedbackRating>
  >(() => getSavedFeedback());
  const [feedbackSubmitted, setFeedbackSubmitted] = useState<boolean>(false);

  // Initialize analytics & track initial level start on app mount
  useEffect(() => {
    initAnalytics();
    trackLevelStart(level.id, level.title, level.chapter);
  }, []);

  // Reset feedback submission status when level changes
  useEffect(() => {
    setFeedbackSubmitted(false);
  }, [level.id]);

  const handleFeedback = (rating: FeedbackRating) => {
    playPlaceRoadSound();
    hapticTap('light');
    setFeedbackByLevel((prev) => ({
      ...prev,
      [level.id]: rating
    }));
    setFeedbackSubmitted(true);

    trackLevelFeedback({
      levelId: level.id,
      levelTitle: level.title,
      chapter: level.chapter,
      rating,
      stars: liveStars,
      hintsUsed,
      mistakesMade
    });
  };

  const activeLevelBuildings = useMemo(() => {
    const active = BUILDING_TYPES.filter((t) => level.inventory[t] > 0);
    return active.length > 0 ? active : BUILDING_TYPES;
  }, [level]);

  // Save progress to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_PROGRESS, JSON.stringify(savedProgress));
    } catch {
      // ignore storage errors
    }
  }, [savedProgress]);

  const validation = useMemo(
    () => validateBoard(grid, level),
    [grid, level]
  );

  // Persist in-progress level session to localStorage so reloads/updates never lose state
  useEffect(() => {
    if (validation.isSolved) {
      try {
        localStorage.removeItem(STORAGE_KEY_ACTIVE_SESSION);
      } catch {
        // ignore
      }
      return;
    }

    try {
      const serializableSession: SavedSession = {
        levelId: level.id,
        grid,
        marks,
        buildingMarks,
        excludedByCell: excludedByCell.map((row) =>
          row.map((cellSet) => Array.from(cellSet))
        ),
        history: history.slice(-30).map((h) => ({
          grid: h.grid,
          marks: h.marks,
          buildingMarks: h.buildingMarks,
          excludedByCell: h.excludedByCell.map((row) =>
            row.map((cellSet) => Array.from(cellSet))
          )
        })),
        hintsUsed,
        mistakesMade
      };
      localStorage.setItem(
        STORAGE_KEY_ACTIVE_SESSION,
        JSON.stringify(serializableSession)
      );
    } catch {
      // ignore quota errors
    }
  }, [
    level.id,
    grid,
    marks,
    buildingMarks,
    excludedByCell,
    history,
    hintsUsed,
    mistakesMade,
    validation.isSolved
  ]);

  // Automatically record star rating, cascade pop in remaining unmarked empty tiles, and celebrate victory
  useEffect(() => {
    if (!validation.isSolved) {
      setShowVictoryModal(false);
      setPoppingEmptyCells({});
      return;
    }

    const earnedStars =
      hintsUsed === 0 && mistakesMade === 0
        ? 3
        : hintsUsed <= 1
        ? 2
        : 1;

    // Track completion event in Google Analytics
    trackLevelComplete(
      level.id,
      level.title,
      level.chapter,
      earnedStars,
      hintsUsed,
      mistakesMade
    );

    setSavedProgress((prev) => {
      const existing = prev.starsByLevel[level.id] ?? 0;
      if (earnedStars > existing) {
        return {
          ...prev,
          starsByLevel: {
            ...prev.starsByLevel,
            [level.id]: earnedStars
          }
        };
      }
      return prev;
    });

    // Collect all remaining unmarked empty tiles in row-major order (top-left to bottom-right)
    const unmarkedCoords: Coord[] = [];
    for (let r = 0; r < level.size; r++) {
      for (let c = 0; c < level.size; c++) {
        if (grid[r][c] === 'empty' && !marks[r][c]) {
          unmarkedCoords.push({ r, c });
        }
      }
    }

    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const BUILD_FINISH_DELAY = 500; // Wait for the final building placement animation
    const POP_INTERVAL = 80; // Snappy pop-in cadence

    // Cascade pop each remaining unmarked empty tile
    unmarkedCoords.forEach((coord, i) => {
      const popDelay = BUILD_FINISH_DELAY + i * POP_INTERVAL;
      const t = setTimeout(() => {
        const cellKey = `${coord.r},${coord.c}`;
        const ts = Date.now();

        setMarks((prev) => {
          const next = prev.map((row) => [...row]);
          next[coord.r][coord.c] = true;
          return next;
        });

        setExcludedByCell((prev) => {
          const next = cloneExcludedGrid(prev);
          for (const b of activeLevelBuildings) {
            next[coord.r][coord.c].add(b);
          }
          return next;
        });

        setPoppingEmptyCells((prev) => ({ ...prev, [cellKey]: ts }));
        playEmptyPopCascadeSound(i, unmarkedCoords.length);

        const clearT = setTimeout(() => {
          setPoppingEmptyCells((prev) => {
            if (prev[cellKey] === ts) {
              const copy = { ...prev };
              delete copy[cellKey];
              return copy;
            }
            return prev;
          });
        }, 400);
        timers.push(clearT);
      }, popDelay);

      timers.push(t);
    });

    // Once all remaining tiles have been popped in, show the victory celebration
    const allDoneDelay =
      BUILD_FINISH_DELAY +
      unmarkedCoords.length * POP_INTERVAL +
      (unmarkedCoords.length > 0 ? 320 : 50);

    const victoryTimer = setTimeout(() => {
      setShowVictoryModal(true);
      playVictorySound();
      hapticTap('success');
      confetti({
        particleCount: 50,
        spread: 65,
        origin: { y: 0.62 },
        disableForReducedMotion: true,
        colors: ['#f59e0b', '#10b981', '#ea580c', '#fef3c7', '#38bdf8', '#a78bfa']
      });
      const t1 = setTimeout(() => {
        confetti({
          particleCount: 30,
          angle: 60,
          spread: 55,
          origin: { x: 0.1, y: 0.7 },
          disableForReducedMotion: true,
          colors: ['#f59e0b', '#10b981', '#ea580c', '#fef3c7']
        });
        confetti({
          particleCount: 30,
          angle: 120,
          spread: 55,
          origin: { x: 0.9, y: 0.7 },
          disableForReducedMotion: true,
          colors: ['#f59e0b', '#10b981', '#ea580c', '#38bdf8']
        });
      }, 250);
      timers.push(t1);
    }, allDoneDelay);

    timers.push(victoryTimer);

    return () => {
      timers.forEach((t) => clearTimeout(t));
      try {
        confetti.reset();
      } catch {}
    };
  }, [validation.isSolved, hintsUsed, mistakesMade, level.id, activeLevelBuildings]);

  const startNewLevel = (newLevel: LevelDefinition) => {
    try {
      confetti.reset();
    } catch {}
    try {
      localStorage.removeItem(STORAGE_KEY_ACTIVE_SESSION);
    } catch {
      // ignore
    }
    trackLevelStart(newLevel.id, newLevel.title, newLevel.chapter);
    setLevel(newLevel);
    setGrid(newLevel.initialGrid.map((r) => [...r]));
    setMarks(
      Array.from({ length: newLevel.size }, () =>
        Array(newLevel.size).fill(false)
      )
    );
    setBuildingMarks(
      Array.from({ length: newLevel.size }, () =>
        Array(newLevel.size).fill(false)
      )
    );
    setExcludedByCell(createEmptyExcludedGrid(newLevel.size));
    setHistory([]);
    const firstActive = PLACEABLE_TYPES.find(
      (t) => newLevel.inventory[t] > 0
    );
    setActiveTool(firstActive ?? 'house');
    setActionMode('build');
    clearActiveHint();
    setHintsUsed(0);
    setMistakesMade(0);
    setSelectedCell(null);
    setDismissedTip(false);
    setPoppingEmptyCells({});

    if (newLevel.id <= CAMPAIGN_CONFIGS.length) {
      setSavedProgress((prev) => ({
        ...prev,
        currentLevelId: newLevel.id
      }));
    }
  };

  const handleSelectCampaignLevel = (id: number) => {
    if (hasPwaUpdate) {
      setSavedProgress((prev) => {
        const next = { ...prev, currentLevelId: id };
        try {
          localStorage.setItem(STORAGE_KEY_PROGRESS, JSON.stringify(next));
          localStorage.removeItem(STORAGE_KEY_ACTIVE_SESSION);
        } catch {
          // ignore
        }
        return next;
      });
      pwaManager.applyUpdate();
      return;
    }
    startNewLevel(getCampaignLevel(id));
  };

  const handleGenerateBonus = (size: 5 | 6 | 7) => {
    const seed = Date.now() % 100000;
    const bonusLevel = generateBonusCustomLevel(size, seed);
    startNewLevel(bonusLevel);
  };

  // Auto-dismiss share toast
  useEffect(() => {
    if (!shareToast) return;
    const t = setTimeout(() => setShareToast(null), 3200);
    return () => clearTimeout(t);
  }, [shareToast]);

  // Auto-dismiss challenge notice after 8 seconds
  useEffect(() => {
    if (!challengeNotice) return;
    const t = setTimeout(() => setChallengeNotice(null), 8000);
    return () => clearTimeout(t);
  }, [challengeNotice]);

  // Check initial URL parameters on Web launch
  useEffect(() => {
    try {
      if (typeof window === 'undefined') return;
      const params = new URLSearchParams(window.location.search);
      const seedParam = params.get('seed');
      const sizeParam = params.get('size');
      const levelParam = params.get('level');
      const starsParam = params.get('challengeStars') || params.get('stars');

      if (seedParam) {
        const parsedSeed = parseInt(seedParam, 10);
        const parsedSize = sizeParam ? parseInt(sizeParam, 10) : 6;
        const validSize: 5 | 6 | 7 =
          parsedSize === 5 || parsedSize === 6 || parsedSize === 7
            ? parsedSize
            : 6;
        if (!isNaN(parsedSeed) && parsedSeed >= 0) {
          const bonusLevel = generateBonusCustomLevel(validSize, parsedSeed);
          startNewLevel(bonusLevel);
          if (starsParam) {
            const stars = parseInt(starsParam, 10);
            setChallengeNotice({
              levelId: bonusLevel.id,
              label: `${bonusLevel.title} (${validSize}×${validSize})`,
              stars: !isNaN(stars) ? stars : undefined
            });
          }
          return;
        }
      }

      if (levelParam) {
        const lvl = parseInt(levelParam, 10);
        if (!isNaN(lvl) && lvl >= 1 && lvl <= CAMPAIGN_CONFIGS.length) {
          handleSelectCampaignLevel(lvl);
          if (starsParam) {
            const stars = parseInt(starsParam, 10);
            setChallengeNotice({
              levelId: lvl,
              stars: !isNaN(stars) ? stars : undefined
            });
          }
        }
      }
    } catch {
      // ignore
    }
  }, []);

  // Listen for native deep links (Universal Links & custom scheme)
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    const urlListenerPromise = CapApp.addListener('appUrlOpen', (event) => {
      try {
        const parsed = new URL(event.url);
        const seedParam = parsed.searchParams.get('seed');
        const sizeParam = parsed.searchParams.get('size');
        const levelParam =
          parsed.searchParams.get('level') || parsed.searchParams.get('id');
        const starsParam =
          parsed.searchParams.get('challengeStars') ||
          parsed.searchParams.get('stars');

        if (seedParam) {
          const parsedSeed = parseInt(seedParam, 10);
          const parsedSize = sizeParam ? parseInt(sizeParam, 10) : 6;
          const validSize: 5 | 6 | 7 =
            parsedSize === 5 || parsedSize === 6 || parsedSize === 7
              ? parsedSize
              : 6;
          if (!isNaN(parsedSeed) && parsedSeed >= 0) {
            const bonusLevel = generateBonusCustomLevel(validSize, parsedSeed);
            startNewLevel(bonusLevel);
            setChallengeNotice({
              levelId: bonusLevel.id,
              label: `${bonusLevel.title} (${validSize}×${validSize})`,
              stars: starsParam ? parseInt(starsParam, 10) : undefined
            });
            return;
          }
        }

        if (levelParam) {
          const lvl = parseInt(levelParam, 10);
          if (!isNaN(lvl) && lvl >= 1 && lvl <= CAMPAIGN_CONFIGS.length) {
            handleSelectCampaignLevel(lvl);
            setChallengeNotice({
              levelId: lvl,
              stars: starsParam ? parseInt(starsParam, 10) : undefined
            });
          }
        }
      } catch (err) {
        console.warn('Failed to parse incoming deep link:', event.url, err);
      }
    });

    return () => {
      urlListenerPromise.then((handle) => handle.remove());
    };
  }, []);

  const pushHistory = () => {
    setHistory((prev) => [
      ...prev,
      {
        grid: grid.map((r) => [...r]),
        marks: marks.map((r) => [...r]),
        buildingMarks: buildingMarks.map((r) => [...r]),
        excludedByCell: cloneExcludedGrid(excludedByCell)
      }
    ]);
  };

  const handleUndo = () => {
    if (history.length === 0) return;
    const last = history[history.length - 1];
    setGrid(last.grid);
    setMarks(last.marks);
    setBuildingMarks(
      last.buildingMarks ??
        Array.from({ length: level.size }, () => Array(level.size).fill(false))
    );
    setExcludedByCell(last.excludedByCell);
    setHistory((prev) => prev.slice(0, -1));
    clearActiveHint();
  };

  const handleReset = () => {
    try {
      localStorage.removeItem(STORAGE_KEY_ACTIVE_SESSION);
    } catch {
      // ignore
    }
    pushHistory();
    setGrid(level.initialGrid.map((r) => [...r]));
    setMarks(
      Array.from({ length: level.size }, () => Array(level.size).fill(false))
    );
    setBuildingMarks(
      Array.from({ length: level.size }, () => Array(level.size).fill(false))
    );
    setExcludedByCell(createEmptyExcludedGrid(level.size));
    clearActiveHint();
    setPoppingEmptyCells({});
  };

  const handleHint = () => {
    const hint = getNextHint(grid, marks, level, buildingMarks);
    if (hint) {
      setActiveHint(hint);
      setHintStepIndex(0);
      setHintsUsed((h) => h + 1);
      setSelectedCell({ r: hint.r, c: hint.c });
    }
  };

  const applyHintMove = () => {
    if (!activeHint) return;
    if (activeHint.lineAction) {
      handleLineClueClick(activeHint.lineAction.axis, activeHint.lineAction.index);
      clearActiveHint();
      return;
    }
    pushHistory();
    const { r, c, action, tileType } = activeHint;
    if (action === 'place' && tileType) {
      const nextGrid = grid.map((row) => [...row]);
      nextGrid[r][c] = tileType;
      setGrid(nextGrid);
      const nextMarks = marks.map((row) => [...row]);
      nextMarks[r][c] = false;
      setMarks(nextMarks);
      const nextBuildingMarks = buildingMarks.map((row) => [...row]);
      nextBuildingMarks[r][c] = false;
      setBuildingMarks(nextBuildingMarks);
      if (tileType === 'road') {
        playPlaceRoadSound();
        hapticTap('light');
        setJustPlacedCell({ r, c });
        setTimeout(() => setJustPlacedCell(null), 400);
      } else {
        playPlaceBuildingSound();
        hapticTap('medium');
        const cellKey = `${r},${c}`;
        const timestamp = Date.now();
        setNewlyBuiltCells((prev) => ({ ...prev, [cellKey]: timestamp }));
        setTimeout(() => {
          setNewlyBuiltCells((prev) => {
            if (prev[cellKey] === timestamp) {
              const next = { ...prev };
              delete next[cellKey];
              return next;
            }
            return prev;
          });
        }, 750);
      }
    } else if (action === 'mark_empty') {
      const nextGrid = grid.map((row) => [...row]);
      nextGrid[r][c] = 'empty';
      setGrid(nextGrid);
      const nextMarks = marks.map((row) => [...row]);
      nextMarks[r][c] = true;
      setMarks(nextMarks);
      const nextBuildingMarks = buildingMarks.map((row) => [...row]);
      nextBuildingMarks[r][c] = false;
      setBuildingMarks(nextBuildingMarks);
    } else if (action === 'mark_building') {
      const nextGrid = grid.map((row) => [...row]);
      nextGrid[r][c] = 'empty';
      setGrid(nextGrid);
      const nextBuildingMarks = buildingMarks.map((row) => [...row]);
      nextBuildingMarks[r][c] = true;
      setBuildingMarks(nextBuildingMarks);
      const nextMarks = marks.map((row) => [...row]);
      nextMarks[r][c] = false;
      setMarks(nextMarks);
      playPlaceBuildingSound();
      hapticTap('medium');
      const cellKey = `${r},${c}`;
      const timestamp = Date.now();
      setNewlyBuiltCells((prev) => ({ ...prev, [cellKey]: timestamp }));
      setTimeout(() => {
        setNewlyBuiltCells((prev) => {
          if (prev[cellKey] === timestamp) {
            const next = { ...prev };
            delete next[cellKey];
            return next;
          }
          return prev;
        });
      }, 750);
    }
    clearActiveHint();
  };

  const activeHintSteps =
    activeHint?.steps && activeHint.steps.length > 0
      ? activeHint.steps
      : null;
  const currentHintStep = activeHintSteps
    ? activeHintSteps[Math.min(hintStepIndex, activeHintSteps.length - 1)]
    : null;
  const isLastHintStep =
    !activeHintSteps || hintStepIndex >= activeHintSteps.length - 1;
  const totalHintSteps = activeHintSteps ? activeHintSteps.length : 1;

  useEffect(() => {
    if (!activeHint) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement
      ) {
        return;
      }

      if (e.key === 'Escape') {
        clearActiveHint();
      } else if (e.key === 'ArrowRight') {
        if (!isLastHintStep) {
          setHintStepIndex((i) => Math.min(totalHintSteps - 1, i + 1));
        }
      } else if (e.key === 'ArrowLeft') {
        if (hintStepIndex > 0) {
          setHintStepIndex((i) => Math.max(0, i - 1));
        }
      } else if (e.key === 'Enter') {
        if (isLastHintStep) {
          applyHintMove();
        } else {
          setHintStepIndex((i) => Math.min(totalHintSteps - 1, i + 1));
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeHint, hintStepIndex, isLastHintStep, totalHintSteps]);

  /**
   * Toggles or sets a per-building exclusion mark on (r, c), automatically
   * upgrading to global Grass if all active placeable types in the level are ruled out.
   */
  const toggleBuildingExclusionOnCell = (
    r: number,
    c: number,
    targetType: PlaceableType,
    forceValue?: boolean,
    skipHistory?: boolean
  ) => {
    // Roads and empty cannot have exclusions placed on them
    if (targetType === 'road') return;

    if (!skipHistory) pushHistory();

    const nextExcluded = cloneExcludedGrid(excludedByCell);
    const nextMarks = marks.map((row) => [...row]);
    const cellSet = nextExcluded[r][c];

    // If cell was globally marked empty (Grass), populate cellSet with all active buildings first
    if (nextMarks[r][c]) {
      for (const b of activeLevelBuildings) {
        cellSet.add(b);
      }
    }

    const shouldExclude =
      forceValue !== undefined ? forceValue : !cellSet.has(targetType);

    if (shouldExclude) {
      cellSet.add(targetType);
      // If there are 4 exclusions on a tile (no house, no farm, no woodcutter, no town hall) change it to empty
      const activeBuildings = BUILDING_TYPES.filter((b) => level.inventory[b] > 0);
      const hasAll4 = BUILDING_TYPES.every((b) => cellSet.has(b));
      const hasAllActive = activeBuildings.length > 0 && activeBuildings.every((b) => cellSet.has(b));

      if (hasAll4 || hasAllActive) {
        nextMarks[r][c] = true;
      }
    } else {
      cellSet.delete(targetType);
      nextMarks[r][c] = false;
    }

    setExcludedByCell(nextExcluded);
    setMarks(nextMarks);
  };

  const handleCellAction = (
    r: number,
    c: number,
    isDragContinue = false,
    dragTargetValue?: boolean
  ) => {
    if (validation.isSolved) return;
    const currentTile = grid[r][c];
    if (isFixedObstacle(currentTile)) return;

    setSelectedCell({ r, c });
    clearActiveHint();

    // 1. Global "Mark Empty (Grass)" or "Building Foundation" tool selected
    if (activeTool === 'mark_empty') {
      if (!isDragContinue) pushHistory();
      if (currentTile !== 'empty') {
        if (!isDragContinue) {
          const nextGrid = grid.map((row) => [...row]);
          nextGrid[r][c] = 'empty';
          setGrid(nextGrid);
          const nextBuildingMarks = buildingMarks.map((row) => [...row]);
          nextBuildingMarks[r][c] = false;
          setBuildingMarks(nextBuildingMarks);
          playMarkEmptySound();
        }
      } else {
        if (actionMode === 'rule_out') {
          // Marking as Generic Building Foundation
          const targetVal =
            dragTargetValue !== undefined ? dragTargetValue : !buildingMarks[r][c];
          const nextBuildingMarks = buildingMarks.map((row) => [...row]);
          const nextMarks = marks.map((row) => [...row]);
          const nextExcluded = cloneExcludedGrid(excludedByCell);
          nextBuildingMarks[r][c] = targetVal;
          if (targetVal) {
            nextMarks[r][c] = false;
            nextExcluded[r][c].clear();
            playPlaceBuildingSound();
          } else {
            playMarkEmptySound();
          }
          setBuildingMarks(nextBuildingMarks);
          setMarks(nextMarks);
          setExcludedByCell(nextExcluded);
        } else {
          // Marking as Empty Grass
          const targetVal =
            dragTargetValue !== undefined ? dragTargetValue : !marks[r][c];
          const nextMarks = marks.map((row) => [...row]);
          const nextBuildingMarks = buildingMarks.map((row) => [...row]);
          const nextExcluded = cloneExcludedGrid(excludedByCell);
          nextMarks[r][c] = targetVal;
          if (targetVal) {
            nextBuildingMarks[r][c] = false;
            for (const b of activeLevelBuildings) {
              nextExcluded[r][c].add(b);
            }
          } else {
            nextExcluded[r][c].clear();
          }
          setMarks(nextMarks);
          setBuildingMarks(nextBuildingMarks);
          setExcludedByCell(nextExcluded);
          playMarkEmptySound();
        }
      }
      return;
    }

    // 2. Per-Building "Rule Out (🚫)" Mode active
    if (actionMode === 'rule_out') {
      if (currentTile === activeTool && !isDragContinue) {
        // Tapping a placed building of the same type removes it
        pushHistory();
        const nextGrid = grid.map((row) => [...row]);
        nextGrid[r][c] = 'empty';
        setGrid(nextGrid);
        playMarkEmptySound();
        return;
      }
      if (currentTile === 'empty') {
        toggleBuildingExclusionOnCell(
          r,
          c,
          activeTool,
          dragTargetValue,
          isDragContinue
        );
        playMarkEmptySound();
      }
      return;
    }

    // 3. Normal "Build (🔨)" Mode active
    if (isDragContinue) return;

    // Protect squares marked as Empty Grass or ruled out for this specific building from accidental taps!
    // Roads are permitted to draw directly over an "empty" tile without clearing first.
    if (
      activeTool !== 'road' &&
      currentTile === 'empty' &&
      (marks[r][c] || excludedByCell[r][c].has(activeTool))
    ) {
      // Unmark on tap instead of accidentally placing a building onto a ruled-out square
      toggleBuildingExclusionOnCell(r, c, activeTool, false, false);
      playMarkEmptySound();
      return;
    }

    pushHistory();
    const nextGrid = grid.map((row) => [...row]);
    const nextMarks = marks.map((row) => [...row]);
    const nextBuildingMarks = buildingMarks.map((row) => [...row]);
    const nextExcluded = cloneExcludedGrid(excludedByCell);

    if (currentTile === activeTool) {
      nextGrid[r][c] = 'empty';
      nextBuildingMarks[r][c] = false;
      const cellKey = `${r},${c}`;
      setNewlyBuiltCells((prev) => {
        if (!prev[cellKey]) return prev;
        const next = { ...prev };
        delete next[cellKey];
        return next;
      });
      playMarkEmptySound();
    } else {
      nextGrid[r][c] = activeTool;
      nextMarks[r][c] = false;
      nextBuildingMarks[r][c] = false;
      nextExcluded[r][c].clear();
      if (activeTool === 'road') {
        playPlaceRoadSound();
        hapticTap('light');
        setJustPlacedCell({ r, c });
        setTimeout(() => setJustPlacedCell(null), 400);
      } else {
        playPlaceBuildingSound();
        hapticTap('medium');
        const cellKey = `${r},${c}`;
        const timestamp = Date.now();
        setNewlyBuiltCells((prev) => ({ ...prev, [cellKey]: timestamp }));
        setTimeout(() => {
          setNewlyBuiltCells((prev) => {
            if (prev[cellKey] === timestamp) {
              const next = { ...prev };
              delete next[cellKey];
              return next;
            }
            return prev;
          });
        }, 750);
      }

      const newVal = validateBoard(nextGrid, level);
      if (newVal.cellErrors[`${r},${c}`]) {
        setMistakesMade((m) => m + 1);
        playErrorSound();
        hapticTap('error');
      }
    }

    setGrid(nextGrid);
    setMarks(nextMarks);
    setBuildingMarks(nextBuildingMarks);
    setExcludedByCell(nextExcluded);
  };

  const handleCellRightClick = (
    r: number,
    c: number,
    e: React.MouseEvent
  ) => {
    e.preventDefault();
    if (validation.isSolved) return;
    const currentTile = grid[r][c];
    if (isFixedObstacle(currentTile)) return;

    setSelectedCell({ r, c });
    clearActiveHint();

    if (currentTile !== 'empty') {
      pushHistory();
      const nextGrid = grid.map((row) => [...row]);
      nextGrid[r][c] = 'empty';
      const cellKey = `${r},${c}`;
      setNewlyBuiltCells((prev) => {
        if (!prev[cellKey]) return prev;
        const next = { ...prev };
        delete next[cellKey];
        return next;
      });
      setGrid(nextGrid);
      playMarkEmptySound();
      return;
    }

    if (activeTool === 'mark_empty') {
      pushHistory();
      if (actionMode === 'rule_out') {
        const nextBuildingMarks = buildingMarks.map((row) => [...row]);
        const nextMarks = marks.map((row) => [...row]);
        nextBuildingMarks[r][c] = !nextBuildingMarks[r][c];
        if (nextBuildingMarks[r][c]) nextMarks[r][c] = false;
        setBuildingMarks(nextBuildingMarks);
        setMarks(nextMarks);
        playPlaceBuildingSound();
      } else {
        const nextMarks = marks.map((row) => [...row]);
        const nextBuildingMarks = buildingMarks.map((row) => [...row]);
        nextMarks[r][c] = !nextMarks[r][c];
        if (nextMarks[r][c]) nextBuildingMarks[r][c] = false;
        setMarks(nextMarks);
        setBuildingMarks(nextBuildingMarks);
        playMarkEmptySound();
      }
    } else if (activeTool === 'road') {
      pushHistory();
      const nextMarks = marks.map((row) => [...row]);
      nextMarks[r][c] = !nextMarks[r][c];
      setMarks(nextMarks);
      playMarkEmptySound();
    } else {
      toggleBuildingExclusionOnCell(r, c, activeTool);
      playMarkEmptySound();
    }
  };

  const handleLineClueClick = (axis: 'row' | 'col', index: number) => {
    if (validation.isSolved) return;

    const clue = axis === 'row' ? level.rowClues[index] : level.colClues[index];
    const currentCount =
      axis === 'row' ? validation.rowCounts[index] : validation.colCounts[index];

    const coords: Coord[] =
      axis === 'row'
        ? Array.from({ length: level.size }, (_, c) => ({ r: index, c }))
        : Array.from({ length: level.size }, (_, r) => ({ r, c: index }));

    const markedBuildingsInLine = coords.filter(
      (pt) => grid[pt.r][pt.c] === 'empty' && buildingMarks[pt.r][pt.c]
    ).length;

    const remaining = clue - currentCount - markedBuildingsInLine;
    if (remaining !== 0) {
      return;
    }

    clearActiveHint();
    playLineClueRippleSound(level.size);
    hapticTap('light');
    setAnimatingLine({ axis, index });
    setTimeout(() => setAnimatingLine(null), 500);

    pushHistory();
    const nextMarks = marks.map((row) => [...row]);
    const nextExcluded = cloneExcludedGrid(excludedByCell);
    let changed = false;

    // Tapping a row or column clue marks all remaining empty spots in that line as clear (Grass),
    // skipping cells that already contain placed buildings or generic building marks.
    const eligibleCoords = coords.filter(
      (pt) => grid[pt.r][pt.c] === 'empty' && !buildingMarks[pt.r][pt.c]
    );

    const allMarked = eligibleCoords.every(
      (pt) => nextMarks[pt.r][pt.c]
    );

    for (const pt of eligibleCoords) {
      nextMarks[pt.r][pt.c] = !allMarked;
      if (!allMarked) {
        for (const b of activeLevelBuildings) {
          nextExcluded[pt.r][pt.c].add(b);
        }
      } else {
        nextExcluded[pt.r][pt.c].clear();
      }
      changed = true;
    }

    if (changed) {
      setMarks(nextMarks);
      setExcludedByCell(nextExcluded);
    }
  };

  const liveStars =
    hintsUsed === 0 && mistakesMade === 0 ? 3 : hintsUsed <= 1 ? 2 : 1;

  const selectedErrors = selectedCell
    ? validation.cellErrors[`${selectedCell.r},${selectedCell.c}`]
    : undefined;
  const anyErrorList = Object.values(validation.cellErrors).flat();
  const topErrorMessage =
    selectedErrors?.[0] ?? anyErrorList[0] ?? null;

  const hasNextCampaignLevel = level.id < CAMPAIGN_CONFIGS.length;

  return (
    <div className="app-shell">
      {hasPwaUpdate && !dismissedUpdateToast && (
        <div className="pwa-update-toast">
          <div className="pwa-update-toast-text">
            <span className="pwa-update-sparkle">✨</span>
            <span>A new PuzzleTown update is ready!</span>
          </div>
          <button
            type="button"
            className="pwa-update-apply-btn"
            onClick={() => pwaManager.applyUpdate()}
          >
            Update Now
          </button>
          <button
            type="button"
            className="pwa-update-dismiss-btn"
            onClick={() => setDismissedUpdateToast(true)}
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      <HeaderBar
        level={level}
        currentStars={
          savedProgress.starsByLevel[level.id] ?? liveStars
        }
        canUndo={history.length > 0}
        onUndo={handleUndo}
        onReset={handleReset}
        onHint={handleHint}
        onOpenRules={() => setShowRulesModal(true)}
        onOpenLevels={() => setShowLevelsModal(true)}
        onOpenSettings={() => setShowSettingsModal(true)}
      />

      {/* Contextual Banner Area */}
      <div className="context-banner-slot">
        {activeHint ? (
          <div className="banner-pill banner-hint">
            <div className="banner-hint-top">
              <div className="banner-hint-title-group">
                <Lightbulb size={16} className="banner-icon" />
                <strong>{currentHintStep?.title || activeHint.ruleName}</strong>
                {totalHintSteps > 1 && (
                  <span className="hint-step-badge">
                    {hintStepIndex + 1}/{totalHintSteps}
                  </span>
                )}
              </div>
              <div className="banner-hint-actions">
                {hintStepIndex > 0 && (
                  <button
                    type="button"
                    className="banner-nav-btn banner-back-btn"
                    onClick={() => setHintStepIndex((i) => Math.max(0, i - 1))}
                    title="Previous hint step"
                  >
                    Back
                  </button>
                )}
                {!isLastHintStep && (
                  <button
                    type="button"
                    className="banner-nav-btn banner-next-btn"
                    onClick={() =>
                      setHintStepIndex((i) => Math.min(totalHintSteps - 1, i + 1))
                    }
                    title="Next hint step"
                  >
                    Next
                  </button>
                )}
                {isLastHintStep && (
                  <button
                    type="button"
                    className="banner-action-btn banner-apply-btn"
                    onClick={applyHintMove}
                    title="Apply hint move"
                  >
                    Apply
                  </button>
                )}
                <button
                  type="button"
                  className="banner-close-btn"
                  onClick={clearActiveHint}
                  title="Dismiss hint"
                  aria-label="Dismiss hint"
                >
                  ✕
                </button>
              </div>
            </div>
            <div className="banner-hint-text">
              {currentHintStep?.message || activeHint.explanation}
            </div>
          </div>
        ) : topErrorMessage ? (
          <div className="banner-pill banner-error">
            <AlertTriangle size={18} className="banner-icon" />
            <div className="banner-content">{topErrorMessage}</div>
          </div>
        ) : level.tutorialTip && !dismissedTip ? (
          <div className="banner-pill banner-tip">
            <Info size={18} className="banner-icon" />
            <div className="banner-content">{level.tutorialTip}</div>
            <button
              type="button"
              className="banner-dismiss-btn"
              onClick={() => setDismissedTip(true)}
            >
              Got it
            </button>
          </div>
        ) : null}
      </div>

      {/* Main Puzzle Board */}
      <main className="main-stage">
        <GameBoard
          level={level}
          grid={grid}
          marks={marks}
          buildingMarks={buildingMarks}
          excludedByCell={excludedByCell}
          activeTool={activeTool}
          actionMode={actionMode}
          validation={validation}
          activeHint={activeHint}
          activeHintStep={currentHintStep}
          selectedCell={selectedCell}
          justPlacedCell={justPlacedCell}
          newlyBuiltCells={newlyBuiltCells}
          poppingEmptyCells={poppingEmptyCells}
          isVictoryVisible={showVictoryModal}
          animatingLine={animatingLine}
          onCellAction={handleCellAction}
          onCellRightClick={handleCellRightClick}
          onLineClueClick={handleLineClueClick}
        />
      </main>

      {/* Bottom Wooden Building Tray with Mobile Touch Mode Switch */}
      <BuildingTray
        level={level}
        remainingInventory={validation.remainingInventory}
        activeTool={activeTool}
        actionMode={actionMode}
        onSelectTool={(tool) => {
          if (tool !== activeTool) {
            playSelectToolSound();
            hapticTap('light');
          }
          setActiveTool(tool);
          if (tool === 'mark_empty' || tool === 'road') {
            setActionMode('build');
          }
        }}
        onToggleActionMode={(mode) => {
          if (mode !== actionMode) {
            playSelectToolSound();
            hapticTap('light');
          }
          setActionMode(mode);
        }}
      />

      {/* Victory Overlay */}
      {showVictoryModal && (
        <div className="victory-backdrop">
          <div className="victory-card">
            <div className="victory-badge-icon">
              <CheckCircle2 size={42} />
            </div>
            <h2>Village Complete!</h2>
            <p className="victory-subtitle">
              Level {level.id}: {level.title}
            </p>
            <div className="victory-stars">
              {[1, 2, 3].map((s) => (
                <Star
                  key={s}
                  size={34}
                  className={
                    s <= liveStars ? 'star-icon filled' : 'star-icon empty'
                  }
                />
              ))}
            </div>
            <p className="victory-note">
              {liveStars === 3
                ? 'Flawless logical deduction!'
                : 'Every building and road is connected in harmony.'}
            </p>

            {/* Level Feedback (Thumbs Up / Down) */}
            <div className="victory-feedback">
              <span className="feedback-label">How was this level?</span>
              <div className="feedback-buttons">
                <button
                  type="button"
                  className={`feedback-thumb-btn thumb-up ${
                    feedbackByLevel[level.id] === 'like' ? 'selected' : ''
                  }`}
                  onClick={() => handleFeedback('like')}
                  title="I liked this level!"
                  aria-label="Thumbs up"
                >
                  <ThumbsUp size={17} />
                  <span>Liked</span>
                </button>
                <button
                  type="button"
                  className={`feedback-thumb-btn thumb-down ${
                    feedbackByLevel[level.id] === 'dislike' ? 'selected' : ''
                  }`}
                  onClick={() => handleFeedback('dislike')}
                  title="Needs improvement"
                  aria-label="Thumbs down"
                >
                  <ThumbsDown size={17} />
                  <span>Disliked</span>
                </button>
              </div>
              {feedbackSubmitted && (
                <span className="feedback-thanks-msg">
                  Thanks for your feedback!
                </span>
              )}
            </div>

            <div className="victory-actions">
              <button
                type="button"
                className="action-pill-btn"
                onClick={() => setShowLevelsModal(true)}
              >
                All Levels
              </button>
              <button
                type="button"
                className="action-pill-btn share-btn"
                onClick={async () => {
                  const res = await shareLevelChallenge({
                    levelId: level.id,
                    levelTitle: level.title,
                    stars: liveStars,
                    bonusSeed: level.bonusSeed,
                    size: level.size
                  });
                  if (res.success && res.method === 'clipboard') {
                    setShareToast('Challenge link copied to clipboard!');
                  }
                }}
                title="Challenge a friend to beat your score"
                aria-label="Challenge a friend"
              >
                <Share2 size={17} /> Challenge
              </button>
              {hasNextCampaignLevel ? (
                <button
                  type="button"
                  className="action-pill-btn primary"
                  onClick={() => handleSelectCampaignLevel(level.id + 1)}
                >
                  Next Level <ArrowRight size={18} />
                </button>
              ) : (
                <button
                  type="button"
                  className="action-pill-btn primary"
                  onClick={() => handleGenerateBonus(6)}
                >
                  <Sparkles size={18} /> New Bonus Charter
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {showRulesModal && (
        <RulesModal onClose={() => setShowRulesModal(false)} />
      )}

      {showLevelsModal && (
        <LevelSelectModal
          currentLevelId={level.id}
          starsByLevel={savedProgress.starsByLevel}
          onSelectLevel={handleSelectCampaignLevel}
          onGenerateBonus={handleGenerateBonus}
          onClose={() => setShowLevelsModal(false)}
        />
      )}

      {showSettingsModal && (
        <SettingsModal
          sfxEnabled={sfxOn}
          onToggleSfx={handleToggleSfx}
          musicEnabled={musicOn}
          onToggleMusic={handleToggleMusic}
          vibrationEnabled={vibrationOn}
          onToggleVibration={handleToggleVibration}
          onClose={() => setShowSettingsModal(false)}
        />
      )}

      {/* Incoming Challenge Banner */}
      {challengeNotice && (
        <div className="challenge-banner" role="status">
          <span>
            🎯 Challenge: Can you beat {challengeNotice.stars ? '⭐'.repeat(challengeNotice.stars) : 'this score'} on {challengeNotice.label ?? `Level ${challengeNotice.levelId}`}?
          </span>
          <button
            type="button"
            className="challenge-banner-close"
            onClick={() => setChallengeNotice(null)}
            aria-label="Dismiss challenge notification"
          >
            ✕
          </button>
        </div>
      )}

      {/* Share Toast */}
      {shareToast && (
        <div className="share-toast" role="alert">
          <CheckCircle2 size={18} />
          <span>{shareToast}</span>
        </div>
      )}
    </div>
  );
};
