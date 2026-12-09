// Tetris: two sessions, played across devices. React and react-dom
// are provided by RightPlace at run time.
//
// Sync model (see shared.ts): Sync on connects the Resource's Relay; games
// travel only through ctx.sdk.ephemeral, and no files are synced. The chosen
// session stays on this device (Applet State).

import { createElement as h, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import {
  COLS,
  ROWS,
  SHAPES,
  claimWins,
  decodeGame,
  encodeGame,
  readAnnounce,
  type Announce,
  type Board,
  type Game,
  type Piece,
  type SessionId,
} from "./shared";

const APP_NAME = "Tetris";

export interface MountReturn {
  unmount: () => void;
}

// The parts of the SDK this page uses, typed here so the page does not depend
// on the generated declarations being current.
interface EphemeralPeer { peerId: string; deviceId: string; state: unknown }
interface EphemeralSnapshot { status: string; failure: string | null; peers: EphemeralPeer[] }
interface EphemeralStream {
  set(value: unknown): Promise<void>;
  subscribe(listener: (snapshot: EphemeralSnapshot) => void): () => void;
  close(): Promise<void>;
}
interface SyncStatus { enabled?: boolean; state?: string; code?: string }
interface PageSdk {
  appletState?: {
    get(opts: { scopeKey: string }): Promise<string | null>;
    set(opts: { scopeKey: string; valueJson: string }): Promise<unknown>;
  };
  resourceSync?: {
    status(): Promise<SyncStatus>;
    enable(): Promise<SyncStatus>;
    disable(): Promise<SyncStatus>;
  };
  ephemeral?: { open(stream: string): Promise<EphemeralStream> };
}
interface MountCtxLike extends AppletCtx {
  tabPath?: string;
}
const sdkOf = (ctx: MountCtxLike) => (ctx.sdk ?? {}) as unknown as PageSdk;

type Theme = "dark" | "light";

const COLORS = {
  dark: { bg: "#0f1011", text: "#f2f2f2", muted: "#a3a3a3", card: "#18191b", border: "#2c2e31", grid: "#24262a" },
  light: { bg: "#f8f6f1", text: "#2a2926", muted: "#6a6761", card: "#fcfbf8", border: "#e5e1d8", grid: "#ebe7dd" },
};

const CELL = 24;
const NEXT_CELL = 14; // the "next piece" preview is drawn small

const SESSIONS: SessionId[] = [1, 2];
const SELECTED_KEY = "tetris-selected-session";
const STREAM = "game";
const RESET_KEY = "tetris-last-reset";
/** Games heard from other devices are kept on this device at most this often. */
const PEER_SAVE_MS = 3000;

const emptyBoard = (): Board => Array.from({ length: ROWS }, () => Array<string | null>(COLS).fill(null));
const randomKind = () => Math.floor(Math.random() * SHAPES.length);

function spawn(kind: number): Piece {
  return { kind, cells: SHAPES[kind].cells.map((c) => [...c]), x: 3, y: 0 };
}

function collides(board: Board, cells: number[][], x: number, y: number): boolean {
  return cells.some(([cx, cy]) => {
    const px = x + cx;
    const py = y + cy;
    return px < 0 || px >= COLS || py >= ROWS || (py >= 0 && board[py][px] !== null);
  });
}

function rotated(piece: Piece): number[][] {
  if (piece.kind === 1) return piece.cells;
  const size = piece.kind === 0 ? 4 : 3;
  return piece.cells.map(([cx, cy]) => [size - 1 - cy, cx]);
}

function newGame(started: boolean): Game {
  return { board: emptyBoard(), piece: spawn(randomKind()), next: randomKind(), score: 0, lines: 0, over: false, started, paused: false };
}

// Lock the piece, clear full lines, spawn the next piece.
function lock(g: Game): Game {
  const board = g.board.map((r) => [...r]);
  for (const [cx, cy] of g.piece.cells) {
    const py = g.piece.y + cy;
    if (py >= 0) board[py][g.piece.x + cx] = SHAPES[g.piece.kind].color;
  }
  const kept = board.filter((r) => r.some((c) => c === null));
  const cleared = ROWS - kept.length;
  while (kept.length < ROWS) kept.unshift(Array<string | null>(COLS).fill(null));
  const piece = spawn(g.next);
  return {
    ...g,
    board: kept,
    piece,
    next: randomKind(),
    score: g.score + [0, 100, 300, 500, 800][cleared],
    lines: g.lines + cleared,
    over: collides(kept, piece.cells, piece.x, piece.y),
  };
}

function step(g: Game): Game {
  if (!g.started || g.over || g.paused) return g;
  if (!collides(g.board, g.piece.cells, g.piece.x, g.piece.y + 1)) return { ...g, piece: { ...g.piece, y: g.piece.y + 1 } };
  return lock(g);
}

function move(g: Game, dx: number): Game {
  if (!g.started || g.over || g.paused) return g;
  if (collides(g.board, g.piece.cells, g.piece.x + dx, g.piece.y)) return g;
  return { ...g, piece: { ...g.piece, x: g.piece.x + dx } };
}

function rotate(g: Game): Game {
  if (!g.started || g.over || g.paused) return g;
  const cells = rotated(g.piece);
  for (const kick of [0, -1, 1, -2, 2]) {
    if (!collides(g.board, cells, g.piece.x + kick, g.piece.y)) return { ...g, piece: { ...g.piece, cells, x: g.piece.x + kick } };
  }
  return g;
}

function hardDrop(g: Game): Game {
  if (!g.started || g.over || g.paused) return g;
  let y = g.piece.y;
  while (!collides(g.board, g.piece.cells, g.piece.x, y + 1)) y += 1;
  return lock({ ...g, piece: { ...g.piece, y }, score: g.score + (y - g.piece.y) * 2 });
}

function drawBlock(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, size = CELL) {
  ctx.fillStyle = color;
  ctx.fillRect(x * size + 1, y * size + 1, size - 2, size - 2);
}

function draw(canvas: HTMLCanvasElement, g: Game, theme: Theme) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const c = COLORS[theme];
  ctx.fillStyle = c.card;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = c.grid;
  ctx.lineWidth = 1;
  for (let x = 1; x < COLS; x++) {
    ctx.beginPath();
    ctx.moveTo(x * CELL + 0.5, 0);
    ctx.lineTo(x * CELL + 0.5, ROWS * CELL);
    ctx.stroke();
  }
  for (let y = 1; y < ROWS; y++) {
    ctx.beginPath();
    ctx.moveTo(0, y * CELL + 0.5);
    ctx.lineTo(COLS * CELL, y * CELL + 0.5);
    ctx.stroke();
  }
  g.board.forEach((row, y) => row.forEach((color, x) => color && drawBlock(ctx, x, y, color)));
  if (!g.over && g.started) {
    // Ghost piece: where it would land.
    let gy = g.piece.y;
    while (!collides(g.board, g.piece.cells, g.piece.x, gy + 1)) gy += 1;
    ctx.globalAlpha = 0.25;
    for (const [cx, cy] of g.piece.cells) drawBlock(ctx, g.piece.x + cx, gy + cy, SHAPES[g.piece.kind].color);
    ctx.globalAlpha = 1;
    for (const [cx, cy] of g.piece.cells) drawBlock(ctx, g.piece.x + cx, g.piece.y + cy, SHAPES[g.piece.kind].color);
  }
}

function drawNext(canvas: HTMLCanvasElement, kind: number, theme: Theme) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = COLORS[theme].card;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const [cx, cy] of SHAPES[kind].cells) drawBlock(ctx, cx + (kind === 0 ? 0 : 0.5), cy + 0.5, SHAPES[kind].color, NEXT_CELL);
}

// The host destroys this page when its tab is hidden, so the latest game of
// each session is kept in the Applet's own state on this device.
const localKey = (session: SessionId) => `tetris-game-session-${session}`;

interface LocalSave { game: Game; savedAt: number; reset: number }

function restoreLocal(raw: string | null): LocalSave | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<LocalSave>;
    const g = v.game;
    const okBoard = !!g && Array.isArray(g.board) && g.board.length === ROWS && g.board.every((r) => Array.isArray(r) && r.length === COLS);
    const okPiece = !!g && g.piece && Array.isArray(g.piece.cells) && SHAPES[g.piece.kind] && SHAPES[g.next];
    if (!okBoard || !okPiece || typeof v.savedAt !== "number") return null;
    return { game: g!, savedAt: v.savedAt, reset: typeof v.reset === "number" ? v.reset : 0 };
  } catch {
    return null;
  }
}

/** Come back paused so the game does not move before the player is ready. */
const resumed = (g: Game): Game => ({ ...g, paused: g.started && !g.over });

interface TetrisProps {
  theme: Theme;
  session: SessionId;
  /** This device plays this session. */
  mine: boolean;
  /** Another session is this device's, or another device plays this one. */
  locked: boolean;
  /** Why it is locked, shown in the title. */
  lockReason: string;
  /** The game to start from when this device plays (restored or seen last). */
  initial: Game | null;
  /** The game to show when this device does not play the session. */
  shown: Game | null;
  /** Another device plays this session right now. */
  takenElsewhere: boolean;
  onClaim: () => void;
  onRelease: () => void;
  onGame: (game: Game) => void;
}

function Tetris({ theme, session, mine, locked, lockReason, initial, shown, takenElsewhere, onClaim, onRelease, onGame }: TetrisProps) {
  const c = COLORS[theme];
  // A session this device already plays (chosen before the page was
  // reopened) continues paused; Start and Continue set the game themselves.
  const [own, setOwn] = useState<Game>(() => (mine && initial ? resumed(initial) : newGame(false)));
  const game = mine ? own : shown ?? newGame(false);

  // Report every change of the game this device plays.
  useEffect(() => {
    if (mine) onGame(own);
  }, [mine, own, onGame]);

  const board = useRef<HTMLCanvasElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const apply = useCallback((fn: (g: Game) => Game) => setOwn((g) => fn(g)), []);

  // Gravity: faster as lines are cleared.
  const level = Math.floor(game.lines / 10);
  useEffect(() => {
    if (!mine || !own.started || own.over || own.paused) return;
    const id = window.setInterval(() => apply(step), Math.max(100, 700 - level * 60));
    return () => window.clearInterval(id);
  }, [mine, own.started, own.over, own.paused, level, apply]);

  useEffect(() => {
    if (!mine) return;
    const onKey = (e: KeyboardEvent) => {
      const keys: Record<string, (g: Game) => Game> = {
        ArrowLeft: (g) => move(g, -1),
        ArrowRight: (g) => move(g, 1),
        ArrowDown: step,
        ArrowUp: rotate,
        " ": hardDrop,
        p: (g) => (g.started && !g.over ? { ...g, paused: !g.paused } : g),
      };
      const fn = keys[e.key];
      if (!fn) return;
      e.preventDefault();
      apply(fn);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [apply, mine]);

  useEffect(() => {
    if (board.current) draw(board.current, game, theme);
    if (preview.current) drawNext(preview.current, game.next, theme);
  }, [game, theme]);

  const button = (label: string, onClick: () => void, extra?: Record<string, unknown>) =>
    h(
      "button",
      { className: "comp-tetris-page__button", type: "button", onClick, style: { background: "transparent", color: c.text, border: `1px solid ${c.border}`, borderRadius: 6, padding: "6px 14px", cursor: "pointer", ...extra } },
      label,
    );
  const stat = (label: string, value: number) =>
    h("div", { className: "comp-tetris-page__stat", style: { display: "flex", justifyContent: "space-between", gap: 16 } }, h("span", { style: { color: c.muted } }, label), h("strong", null, String(value)));

  const canContinue = !!initial && initial.started && !initial.over;
  const showOverlay = !locked && (!game.started || game.over || game.paused);
  const overlayContent = () => {
    if (game.over && mine) {
      return [
        h("strong", { key: "t" }, "Game over"),
        button("Play again", () => setOwn(newGame(true))),
        button("Choose session", () => {
          setOwn(newGame(false));
          onRelease();
        }),
      ];
    }
    if (game.paused && mine) {
      return [h("strong", { key: "t" }, "Paused"), button("Resume", () => apply((g) => ({ ...g, paused: false })))];
    }
    // Pressing Start (or Continue) is what chooses the session.
    return [
      h("strong", { key: "t" }, game.over ? `Session ${session}: game over` : `Session ${session}`),
      canContinue
        ? button("Continue", () => {
            const next = { ...initial!, paused: false };
            setOwn(next);
            onClaim();
          })
        : null,
      button(canContinue ? "New game" : "Start", () => {
        const next = newGame(true);
        setOwn(next);
        onClaim();
      }),
    ];
  };

  const title = `Session ${session}${mine ? " (you)" : locked ? ` (${lockReason})` : ""}`;
  return h(
    "div",
    {
      className: "comp-tetris-page__session",
      "data-session": session,
      "data-rp-id": `session-${session}`,
      "data-rp-type": "tetris.session",
      "data-rp-label": title,
      style: { display: "flex", flexDirection: "column", gap: 8, alignItems: "center", opacity: locked && !takenElsewhere ? 0.7 : 1 },
    },
    h("strong", { className: "comp-tetris-page__session-title" }, title),
    h(
      "div",
      { className: "comp-tetris-page__game", style: { display: "flex", gap: 16, alignItems: "flex-start" } },
      h(
        "div",
        { className: "comp-tetris-page__side", style: { display: "flex", flexDirection: "column", gap: 12, width: 130, textAlign: "left" } },
        h("div", { className: "comp-tetris-page__next", style: { display: "flex", flexDirection: "column", gap: 4 } }, h("span", { style: { color: c.muted } }, "Next"), h("canvas", { ref: preview, width: 4 * NEXT_CELL, height: 3 * NEXT_CELL, style: { border: `1px solid ${c.border}`, borderRadius: 6 }, "aria-label": "Next piece" })),
        stat("Score", game.score),
        stat("Level", level + 1),
        mine && own.started && !own.over
          ? h(
              "div",
              { className: "comp-tetris-page__controls", style: { display: "flex", flexDirection: "column", gap: 6 } },
              h("div", { style: { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 } },
                button("◀", () => apply((g) => move(g, -1)), { padding: "6px 0" }),
                button("⟳", () => apply(rotate), { padding: "6px 0" }),
                button("▶", () => apply((g) => move(g, 1)), { padding: "6px 0" }),
                button("▼", () => apply(step), { padding: "6px 0" }),
                button("Drop", () => apply(hardDrop), { gridColumn: "span 2", padding: "6px 0" }),
              ),
              button(own.paused ? "Resume" : "Pause", () => apply((g) => ({ ...g, paused: !g.paused }))),
              h("p", { className: "comp-tetris-page__help", style: { margin: 0, color: c.muted } }, "← → move, ↑ rotate, ↓ soft drop, Space drop, P pause"),
            )
          : null,
        takenElsewhere ? h("p", { className: "comp-tetris-page__live", style: { margin: 0, color: c.muted } }, "Live from another device") : null,
      ),
      h(
        "div",
        { className: "comp-tetris-page__board-wrap", style: { position: "relative", border: `1px solid ${c.border}`, borderRadius: 6, overflow: "hidden", lineHeight: 0 } },
        h("canvas", { ref: board, className: "comp-tetris-page__board", width: COLS * CELL, height: ROWS * CELL, role: "img", "aria-label": `Tetris board, session ${session}` }),
        showOverlay &&
          h(
            "div",
            { className: "comp-tetris-page__overlay", style: { position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, background: theme === "dark" ? "rgba(15,16,17,0.85)" : "rgba(248,246,241,0.88)", lineHeight: 1.4 } },
            ...overlayContent(),
          ),
      ),
    ),
  );
}

const SYNC_LABELS: Record<string, string> = {
  local: "Off (this device only)",
  off: "Off",
  starting: "Starting",
  syncing: "On",
  blocked: "Blocked",
};
const LIVE_LABELS: Record<string, string> = {
  connecting: "Connecting",
  ready: "Connected",
  unsupported: "Needs sync",
  offline: "Offline",
  blocked: "Blocked",
  closed: "Closed",
};

function Page({ ctx }: { ctx: MountCtxLike }) {
  const sdk = useMemo(() => sdkOf(ctx), [ctx]);
  const [theme, setTheme] = useState<Theme>("light");
  // The session this device chose by pressing Start; null until then. Local only.
  const [selected, setSelected] = useState<SessionId | null>(null);
  const [claimedAt, setClaimedAt] = useState(0);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState("");
  const c = COLORS[theme];
  const pageId = useMemo(() => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, []);

  // The latest game this device knows per session: its own copy at first,
  // then anything newer heard on the Relay. Kept in Applet State.
  const [known, setKnown] = useState<Record<SessionId, LocalSave | null>>({ 1: null, 2: null });
  const [resetSeen, setResetSeen] = useState(0);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const state = sdk.appletState;
      const raw = await state?.get({ scopeKey: SELECTED_KEY }).catch(() => null);
      const saved = await state?.get({ scopeKey: RESET_KEY }).catch(() => null);
      const locals = { 1: null, 2: null } as Record<SessionId, LocalSave | null>;
      for (const id of SESSIONS) {
        locals[id] = restoreLocal((await state?.get({ scopeKey: localKey(id) }).catch(() => null)) ?? null);
      }
      if (cancelled) return;
      const reset = Math.max(Number(saved) || 0, ...SESSIONS.map((id) => locals[id]?.reset ?? 0));
      setKnown(locals);
      setResetSeen(reset);
      if (raw === "1" || raw === "2") setSelected(Number(raw) as SessionId);
      setClaimedAt(Date.now());
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [sdk]);

  // Sync switch and status of this Resource. Turning it on connects the
  // Relay; this app syncs no files.
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [syncError, setSyncError] = useState("");
  useEffect(() => {
    if (!sdk.resourceSync) return;
    let stopped = false;
    const poll = () => sdk.resourceSync!.status().then((s) => !stopped && (setSync(s), setSyncError(""))).catch((e) => !stopped && setSyncError(String(e?.message ?? e)));
    poll();
    const id = window.setInterval(poll, 5000);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [sdk]);
  const toggleSync = async () => {
    const rs = sdk.resourceSync;
    if (!rs) return;
    try {
      setSync(sync?.enabled ? await rs.disable() : await rs.enable());
      setSyncError("");
    } catch (e) {
      setSyncError(String((e as Error)?.message ?? e));
    }
  };

  // Live state of the other devices through the Relay.
  const [stream, setStream] = useState<EphemeralStream | null>(null);
  const [live, setLive] = useState<EphemeralSnapshot>({ status: sdk.ephemeral ? "connecting" : "unsupported", failure: null, peers: [] });
  useEffect(() => {
    if (!sdk.ephemeral) return;
    let opened: EphemeralStream | null = null;
    let stop = () => {};
    let cancelled = false;
    sdk.ephemeral
      .open(STREAM)
      .then((s) => {
        if (cancelled) {
          void s.close();
          return;
        }
        opened = s;
        setStream(s);
        stop = s.subscribe(setLive);
      })
      .catch((e) => setLive({ status: "unsupported", failure: String(e?.message ?? e), peers: [] }));
    return () => {
      cancelled = true;
      stop();
      void opened?.close();
    };
  }, [sdk]);
  const peers = useMemo(
    () => live.peers.map((p) => ({ deviceId: p.deviceId, a: readAnnounce(p.state) })).filter((p): p is { deviceId: string; a: Announce } => p.a !== null),
    [live],
  );

  const persistReset = useCallback((reset: number) => {
    void sdk.appletState?.set({ scopeKey: RESET_KEY, valueJson: String(reset) }).catch(() => {});
  }, [sdk]);

  // Reset coming from another device.
  const [boardsKey, setBoardsKey] = useState(0);
  const clearLocal = useCallback(
    (reset: number) => {
      setSelected(null);
      setKnown({ 1: null, 2: null });
      setResetSeen(reset);
      setBoardsKey((n) => n + 1);
      const state = sdk.appletState;
      for (const key of [...SESSIONS.map(localKey), SELECTED_KEY]) void state?.set({ scopeKey: key, valueJson: "" }).catch(() => {});
      persistReset(reset);
    },
    [sdk, persistReset],
  );
  useEffect(() => {
    const newest = Math.max(0, ...peers.map((p) => p.a.r));
    if (ready && newest > resetSeen) {
      clearLocal(newest);
      setNotice("The games were reset on another device.");
    }
  }, [peers, ready, resetSeen, clearLocal]);

  // Adopt a newer game heard from another device (not the session this
  // device plays). Kept in Applet State at most every few seconds.
  const pendingKnown = useRef(new Set<SessionId>());
  useEffect(() => {
    if (!ready) return;
    setKnown((current) => {
      let next = current;
      for (const { a } of peers) {
        if (a.r < resetSeen) continue;
        for (const id of SESSIONS) {
          if (id === selected) continue;
          const entry = a.k[String(id) as "1" | "2"];
          if (!entry || entry.at <= resetSeen || entry.at <= (next[id]?.savedAt ?? 0)) continue;
          const game = decodeGame(entry.g);
          if (!game) continue;
          if (next === current) next = { ...current };
          next[id] = { game, savedAt: entry.at, reset: resetSeen };
          pendingKnown.current.add(id);
        }
      }
      return next;
    });
  }, [peers, ready, resetSeen, selected]);
  const knownRef = useRef(known);
  knownRef.current = known;
  useEffect(() => {
    const flush = () => {
      for (const id of pendingKnown.current) {
        const entry = knownRef.current[id];
        if (entry) void sdk.appletState?.set({ scopeKey: localKey(id), valueJson: JSON.stringify(entry) }).catch(() => {});
      }
      pendingKnown.current.clear();
    };
    const timer = window.setInterval(flush, PEER_SAVE_MS);
    return () => {
      window.clearInterval(timer);
      flush();
    };
  }, [sdk]);

  const choose = (next: SessionId | null) => {
    setSelected(next);
    if (next !== null) setClaimedAt(Date.now());
    void sdk.appletState?.set({ scopeKey: SELECTED_KEY, valueJson: next === null ? "" : String(next) }).catch(() => {});
  };

  // Two devices pressed Start on the same session: the earlier claim wins.
  useEffect(() => {
    if (selected === null) return;
    const rival = peers.find((p) => p.a.s === selected && claimWins(p.a, { t: claimedAt, id: pageId }));
    if (rival) {
      setNotice(`Session ${selected} was started on another device first.`);
      choose(null);
    }
  }, [peers, selected, claimedAt, pageId]);

  // The game this device plays: kept on this device and announced on every change.
  const onGame = useCallback(
    (game: Game) => {
      if (selected === null) return;
      const entry: LocalSave = { game, savedAt: Date.now(), reset: resetSeen };
      setKnown((current) => ({ ...current, [selected]: entry }));
      void sdk.appletState?.set({ scopeKey: localKey(selected), valueJson: JSON.stringify(entry) }).catch(() => {});
    },
    [selected, resetSeen, sdk],
  );

  // What this page announces: re-sent whenever the known games change.
  useEffect(() => {
    if (!stream || !ready) return;
    const k: Announce["k"] = {};
    for (const id of SESSIONS) {
      const entry = known[id];
      if (entry && entry.savedAt > resetSeen) k[String(id) as "1" | "2"] = { g: encodeGame(entry.game), at: entry.savedAt };
    }
    const announce: Announce = { id: pageId, s: selected, t: claimedAt, r: resetSeen, k };
    void stream.set(announce).catch(() => {});
  }, [stream, ready, selected, claimedAt, resetSeen, known, pageId]);

  // Reset clears both games everywhere and every device's chosen session.
  const [confirmReset, setConfirmReset] = useState(false);
  const resetAll = () => {
    if (!confirmReset) {
      setConfirmReset(true);
      window.setTimeout(() => setConfirmReset(false), 3000);
      return;
    }
    setConfirmReset(false);
    setNotice("");
    clearLocal(Date.now());
  };

  const claimOf = (session: SessionId) => peers.find((p) => p.a.s === session);

  const header = (label: string, value: string, extra?: ReturnType<typeof h> | null) =>
    h(
      "div",
      { className: "comp-tetris-page__status", style: { display: "flex", gap: 8, alignItems: "center" } },
      h("span", { style: { color: c.muted } }, label),
      h("strong", null, value),
      extra ?? null,
    );
  const syncLabel = syncError ? "Unavailable" : sync ? SYNC_LABELS[sync.state ?? ""] ?? sync.state ?? "Unknown" : "…";
  const otherDevices = new Set(live.peers.map((p) => p.deviceId)).size;
  const liveLabel = !sync?.enabled && live.status !== "ready"
    ? "Turn Sync on to connect"
    : `${LIVE_LABELS[live.status] ?? live.status}${live.status === "ready" ? (otherDevices ? `, ${otherDevices} other device${otherDevices === 1 ? "" : "s"}` : ", waiting for another device") : ""}`;

  return h(
    "div",
    {
      className: "comp-tetris-page",
      "data-theme": theme,
      style: { position: "relative", minHeight: "100%", boxSizing: "border-box", padding: 24, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16, textAlign: "center", background: c.bg, color: c.text },
    },
    h(
      "button",
      { className: "comp-tetris-page__reset", type: "button", onClick: resetAll, style: { position: "absolute", top: 12, left: 12, background: confirmReset ? c.text : "transparent", color: confirmReset ? c.bg : c.text, border: `1px solid ${c.border}`, borderRadius: 6, padding: "4px 12px", cursor: "pointer" } },
      confirmReset ? "Click again to reset" : "Reset games",
    ),
    h(
      "button",
      { className: "comp-tetris-page__theme-toggle", type: "button", onClick: () => setTheme(theme === "dark" ? "light" : "dark"), style: { position: "absolute", top: 12, right: 12, background: "transparent", color: c.text, border: `1px solid ${c.border}`, borderRadius: 6, padding: "4px 12px", cursor: "pointer" } },
      theme === "dark" ? "Light mode" : "Dark mode",
    ),
    h("h1", { className: "comp-tetris-page__title", style: { margin: 0 } }, APP_NAME),
    h(
      "div",
      { className: "comp-tetris-page__sync", style: { display: "flex", gap: 24, flexWrap: "wrap", justifyContent: "center", alignItems: "center" } },
      header(
        "Sync",
        syncLabel,
        sdk.resourceSync && !syncError
          ? h(
              "button",
              { className: "comp-tetris-page__sync-toggle", type: "button", onClick: toggleSync, style: { background: "transparent", color: c.text, border: `1px solid ${c.border}`, borderRadius: 6, padding: "2px 10px", cursor: "pointer" } },
              sync?.enabled ? "Turn off" : "Turn on",
            )
          : null,
      ),
      header("Live", liveLabel),
    ),
    syncError ? h("p", { className: "comp-tetris-page__sync-error", style: { margin: 0, color: c.muted } }, syncError) : null,
    notice ? h("p", { className: "comp-tetris-page__notice", style: { margin: 0, color: c.muted } }, notice) : null,
    ready
      ? h(
          "div",
          { className: "comp-tetris-page__sessions", style: { display: "flex", gap: 32, flexWrap: "wrap", justifyContent: "center", alignItems: "flex-start" } },
          ...SESSIONS.map((id) => {
            const mine = selected === id;
            const claim = mine ? undefined : claimOf(id);
            const takenElsewhere = !!claim;
            const otherMine = selected !== null && !mine;
            const latest = known[id]?.game ?? null;
            return h(Tetris, {
              key: `${id}-${boardsKey}`,
              theme,
              session: id,
              mine,
              locked: otherMine || takenElsewhere,
              lockReason: takenElsewhere ? "playing on another device" : "locked",
              initial: latest,
              shown: latest,
              takenElsewhere,
              onClaim: () => {
                setNotice("");
                choose(id);
              },
              onRelease: () => choose(null),
              onGame,
            });
          }),
        )
      : null,
  );
}

export function mount(container: HTMLElement, ctx: MountCtxLike): MountReturn {
  // Host-managed tabs render their own chrome.
  if (ctx.tabPath === "settings" || ctx.tabPath === "agent" || ctx.tabPath === "automate") {
    return { unmount: () => {} };
  }
  const root: Root = createRoot(container);
  root.render(h(Page, { ctx }));
  return { unmount: () => root.unmount() };
}
