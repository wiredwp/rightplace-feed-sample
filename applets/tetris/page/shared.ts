// Shared game state of Tetris across devices.
//
// Nothing is written to the Resource folder. Turning Sync on only connects
// the Resource's Relay; every device then exchanges its live state with
// `ctx.sdk.ephemeral`. Each device announces the session it plays (if any)
// and the latest game it knows for each session, so a device that opens the
// app receives the current games from whichever devices are online. Each
// device keeps its own copy in Applet State for when no other is online.

export type SessionId = 1 | 2;

export interface Piece {
  kind: number;
  cells: number[][];
  x: number;
  y: number;
}

export type Board = (string | null)[][];

export interface Game {
  board: Board;
  piece: Piece;
  next: number;
  score: number;
  lines: number;
  over: boolean;
  started: boolean;
  paused: boolean;
}

export const COLS = 10;
export const ROWS = 20;

// Piece colors work on both light and dark backgrounds.
export const SHAPES: { color: string; cells: number[][] }[] = [
  { color: "#22b8cf", cells: [[0, 1], [1, 1], [2, 1], [3, 1]] }, // I
  { color: "#f2c200", cells: [[1, 0], [2, 0], [1, 1], [2, 1]] }, // O
  { color: "#9b59d0", cells: [[1, 0], [0, 1], [1, 1], [2, 1]] }, // T
  { color: "#3fae49", cells: [[1, 0], [2, 0], [0, 1], [1, 1]] }, // S
  { color: "#e5484d", cells: [[0, 0], [1, 0], [1, 1], [2, 1]] }, // Z
  { color: "#3b82f6", cells: [[0, 0], [0, 1], [1, 1], [2, 1]] }, // J
  { color: "#f08c2e", cells: [[2, 0], [0, 1], [1, 1], [2, 1]] }, // L
];

/** A game in a few hundred characters: the Relay value is limited to 2 KiB. */
export interface WireGame {
  /** 200 characters, row by row: "." empty, "0"-"6" the piece kind. */
  b: string;
  /** Piece kind, x, y and its four cells as eight digits. */
  k: number;
  x: number;
  y: number;
  c: string;
  n: number;
  s: number;
  l: number;
  /** Flags: o over, t started, p paused. */
  f: string;
}

export function encodeGame(g: Game): WireGame {
  const b = g.board
    .map((row) => row.map((color) => {
      const kind = color === null ? -1 : SHAPES.findIndex((shape) => shape.color === color);
      return kind < 0 ? "." : String(kind);
    }).join(""))
    .join("");
  return {
    b,
    k: g.piece.kind,
    x: g.piece.x,
    y: g.piece.y,
    c: g.piece.cells.map(([cx, cy]) => `${cx}${cy}`).join(""),
    n: g.next,
    s: g.score,
    l: g.lines,
    f: `${g.over ? "o" : ""}${g.started ? "t" : ""}${g.paused ? "p" : ""}`,
  };
}

const int = (value: unknown, min: number, max: number): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;

export function decodeGame(value: unknown): Game | null {
  const w = value as Partial<WireGame> | null;
  if (!w || typeof w.b !== "string" || w.b.length !== COLS * ROWS || typeof w.c !== "string" || !/^[0-3]{8}$/.test(w.c)) {
    return null;
  }
  const kind = int(w.k, 0, SHAPES.length - 1);
  const next = int(w.n, 0, SHAPES.length - 1);
  const x = int(w.x, -3, COLS);
  const y = int(w.y, -3, ROWS);
  const score = int(w.s, 0, Number.MAX_SAFE_INTEGER);
  const lines = int(w.l, 0, Number.MAX_SAFE_INTEGER);
  if (kind === null || next === null || x === null || y === null || score === null || lines === null || !/^[0-6.]+$/.test(w.b)) {
    return null;
  }
  const board: Board = [];
  for (let row = 0; row < ROWS; row++) {
    board.push(Array.from({ length: COLS }, (_, col) => {
      const ch = w.b![row * COLS + col];
      return ch === "." ? null : SHAPES[Number(ch)].color;
    }));
  }
  const cells: number[][] = [];
  for (let i = 0; i < 8; i += 2) cells.push([Number(w.c[i]), Number(w.c[i + 1])]);
  const flags = typeof w.f === "string" ? w.f : "";
  return {
    board,
    piece: { kind, cells, x, y },
    next,
    score,
    lines,
    over: flags.includes("o"),
    started: flags.includes("t"),
    paused: flags.includes("p"),
  };
}

/** The latest known game of a session and when it changed (ms since epoch). */
export interface Known {
  g: WireGame;
  at: number;
}

/** What one page announces on the Relay stream (well under the 2 KiB limit). */
export interface Announce {
  /** Random id of this page instance: the tie-break between two claims. */
  id: string;
  /** The session this page plays, or null. */
  s: SessionId | null;
  /** When it pressed Start (ms since epoch). */
  t: number;
  /** The last reset this page knows of (ms since epoch, 0 for none). */
  r: number;
  /** The latest game it knows per session, its own live game included. */
  k: { "1"?: Known; "2"?: Known };
}

function readKnown(value: unknown): Known | null {
  const v = value as Partial<Known> | null;
  return v && typeof v.at === "number" && v.g && typeof v.g === "object" ? { g: v.g as WireGame, at: v.at } : null;
}

export function readAnnounce(value: unknown): Announce | null {
  const a = value as Partial<Announce> | null;
  if (!a || typeof a.id !== "string" || typeof a.t !== "number" || typeof a.r !== "number") return null;
  const s = a.s === 1 || a.s === 2 ? a.s : null;
  const k: Announce["k"] = {};
  const known = (a.k ?? {}) as Record<string, unknown>;
  for (const id of ["1", "2"] as const) {
    const entry = readKnown(known[id]);
    if (entry) k[id] = entry;
  }
  return { id: a.id, s, t: a.t, r: a.r, k };
}

/** Whether claim `a` wins over claim `b` of the same session: the earlier
 *  Start wins; equal times fall back to the page id, so both sides agree. */
export function claimWins(a: { t: number; id: string }, b: { t: number; id: string }): boolean {
  return a.t < b.t || (a.t === b.t && a.id < b.id);
}
