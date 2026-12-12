// Saved game. Opened as an item in a project, it is one row in the item's own
// database (`sorting-game.db`, declared in applet.json under sync.databases):
// it stays on this device until sync is turned on for the item, then it is
// the synced copy and another device's save arrives as a newer row.
// Opened without an item, it is kept in this device's Applet State instead.

import type { GameState, Item } from "./game";

export const DATABASE = "game";

// The parts of the SDK this page uses, typed here so the page does not depend
// on the generated declarations.
export interface ResourceDbLike {
  query<T = unknown>(database: string, sql: string, params?: unknown[]): Promise<T[]>;
  execute(database: string, sql: string, params?: unknown[]): Promise<number>;
  migrate(database: string, migrations: { id: string; sql: string }[]): Promise<unknown>;
}

export interface SyncStatusLike {
  enabled?: boolean;
  state?: string;
  code?: string;
}

export interface AppletStateLike {
  get(opts: { scopeKey: string }): Promise<string | null>;
  set(opts: { scopeKey: string; valueJson: string }): Promise<unknown>;
}

export interface ResourceSyncLike {
  status(): Promise<SyncStatusLike>;
  enable(): Promise<SyncStatusLike>;
  disable(): Promise<SyncStatusLike>;
}

// Everything needed to carry on playing. Undo history stays on this device.
export interface Snapshot {
  v: 1;
  level: number;
  seed: number;
  moves: number;
  game: GameState;
}

export interface Saved {
  snapshot: Snapshot;
  updatedAt: number;
  writer: string; // the page that wrote it, so a page skips its own saves
}

const MIGRATIONS = [
  {
    id: "001",
    sql: "CREATE TABLE IF NOT EXISTS game_state (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL, updated_at INTEGER NOT NULL, writer TEXT NOT NULL)",
  },
];

const ROW_ID = "current";

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

function isItem(v: unknown): v is Item {
  const it = v as Item;
  return !!it && isInt(it.id) && isInt(it.color) && typeof it.boxed === "boolean";
}

function isGame(v: unknown): v is GameState {
  const g = v as GameState;
  return !!g
    && isInt(g.colors) && isInt(g.cap) && isInt(g.group) && g.cap > 0
    && Array.isArray(g.shelves) && g.shelves.every((sh) => Array.isArray(sh) && sh.length <= g.cap && sh.every(isItem))
    && Array.isArray(g.houses) && g.houses.every((h) => h === null || isInt(h))
    && Array.isArray(g.queue) && g.queue.every(isInt);
}

export function parseSnapshot(text: string): Snapshot | null {
  try {
    const s = JSON.parse(text) as Snapshot;
    if (s && s.v === 1 && isInt(s.level) && s.level >= 1 && isInt(s.seed) && isInt(s.moves) && isGame(s.game)) return s;
  } catch {
    // Not a snapshot this version understands: start a new board.
  }
  return null;
}

export interface SaveStore {
  readonly synced: boolean; // true when the save can follow the item to other devices
  load(): Promise<Saved | null>;
  save(saved: Saved): Promise<void>;
}

// A short, readable reason for a failed call, for the save label.
export function errorCode(e: unknown): string {
  const err = e as { code?: unknown; message?: unknown };
  return String(err?.code ?? err?.message ?? e).slice(0, 120);
}

export class GameStore implements SaveStore {
  readonly synced = true;
  private ready: Promise<unknown> | null = null;
  private db: ResourceDbLike;

  constructor(db: ResourceDbLike) {
    this.db = db;
  }

  private prepare(): Promise<unknown> {
    if (!this.ready) this.ready = this.db.migrate(DATABASE, MIGRATIONS).catch((e) => { this.ready = null; throw e; });
    return this.ready;
  }

  async load(): Promise<Saved | null> {
    await this.prepare();
    const rows = await this.db.query<{ snapshot: string; updated_at: number; writer: string }>(
      DATABASE, "SELECT snapshot, updated_at, writer FROM game_state WHERE id = ?", [ROW_ID]);
    const row = rows[0];
    if (!row) return null;
    const snapshot = parseSnapshot(row.snapshot);
    return snapshot ? { snapshot, updatedAt: Number(row.updated_at), writer: String(row.writer) } : null;
  }

  async save(saved: Saved): Promise<void> {
    await this.prepare();
    await this.db.execute(
      DATABASE,
      "INSERT INTO game_state (id, snapshot, updated_at, writer) VALUES (?, ?, ?, ?) "
        + "ON CONFLICT(id) DO UPDATE SET snapshot = excluded.snapshot, updated_at = excluded.updated_at, writer = excluded.writer",
      [ROW_ID, JSON.stringify(saved.snapshot), saved.updatedAt, saved.writer],
    );
  }
}

const LOCAL_KEY = "kitty-sort.save.v1";

export class LocalStore implements SaveStore {
  readonly synced = false;
  private state: AppletStateLike;

  constructor(state: AppletStateLike) {
    this.state = state;
  }

  async load(): Promise<Saved | null> {
    const raw = await this.state.get({ scopeKey: LOCAL_KEY });
    if (!raw) return null;
    try {
      const v = JSON.parse(raw) as { snapshot: unknown; updatedAt: number; writer: string };
      const snapshot = parseSnapshot(JSON.stringify(v.snapshot));
      return snapshot ? { snapshot, updatedAt: Number(v.updatedAt) || 0, writer: String(v.writer) } : null;
    } catch {
      return null;
    }
  }

  async save(saved: Saved): Promise<void> {
    await this.state.set({ scopeKey: LOCAL_KEY, valueJson: JSON.stringify(saved) });
  }
}

// Saves to this device's Applet State always, and to the item's database when
// Core lets the page reach it. The local copy keeps the game across tab
// switches even when the database is refused; the database copy is the one
// that syncs. A refused database is not retried for the rest of the page's
// life, so a missing permission does not repeat on every save.
export class PairStore implements SaveStore {
  private db: SaveStore | null;
  private local: SaveStore | null;
  private dbOff = false;
  dbError = "";

  constructor(db: SaveStore | null, local: SaveStore | null) {
    this.db = db;
    this.local = local;
  }

  get synced(): boolean {
    return !!this.db && !this.dbOff;
  }

  private async onDb<T>(run: (db: SaveStore) => Promise<T>): Promise<T | null> {
    if (!this.db || this.dbOff) return null;
    try {
      return await run(this.db);
    } catch (e) {
      this.dbOff = true;
      this.dbError = errorCode(e);
      if (!this.local) throw e;
      return null;
    }
  }

  async load(): Promise<Saved | null> {
    const [fromDb, fromLocal] = await Promise.all([
      this.onDb((db) => db.load()),
      this.local ? this.local.load().catch(() => null) : Promise.resolve(null),
    ]);
    if (fromDb && fromLocal) return fromDb.updatedAt >= fromLocal.updatedAt ? fromDb : fromLocal;
    return fromDb ?? fromLocal;
  }

  async save(saved: Saved): Promise<void> {
    if (this.local) await this.local.save(saved);
    await this.onDb((db) => db.save(saved));
  }
}
