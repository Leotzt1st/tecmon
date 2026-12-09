import pg, { type PoolClient, type QueryResultRow } from "pg";
import { randomUUID } from "node:crypto";
import type { Appearance } from "@tecmon/world-engine/appearance";
import type { Direction, MapId, SpawnPoint } from "@tecmon/world-engine/map";
import { Timing } from "./timing.js";

export type DatabaseConfig = {
  port: number;
  database: string;
  password: string;
};

export function databaseConfig(env = process.env): DatabaseConfig | undefined {
  const {
    TECMON_DB_PORT: port,
    TECMON_DB_NAME: database,
    TECMON_DB_PASSWORD: password,
  } = env;
  if (port === undefined && database === undefined && password === undefined)
    return;
  if (
    !port ||
    !/^\d{1,5}$/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535 ||
    !database ||
    !/^tecmon_d04_[a-z0-9_]{1,45}$/.test(database) ||
    !password
  )
    throw new Error("Configuração PostgreSQL D04 inválida.");
  return { port: Number(port), database, password };
}

export const cookieSeconds = 86400;
type Account = {
  id: string;
  username: string;
  passwordHash: string;
  status: string;
};
export type AuthSession = {
  id: string;
  accountId: string;
  username: string;
  expiresAt: Date;
};
export type Character = {
  id: string;
  slot: number;
  displayName: string;
  appearance: unknown;
  map: string;
  version: number;
  x: number;
  y: number;
  direction: Direction;
  canRun: boolean;
  savedAt: Date;
  revision: string;
  generation: string;
  controlled: boolean;
};
export type Control = {
  characterId: string;
  authId: string;
  controlId: string;
  generation: string;
  expiresAtMs: number;
};
export type SavedPosition = {
  map: MapId;
  version: number;
  x: number;
  y: number;
  direction: Direction;
  canRun: boolean;
};
const characterFields =
  'c.id, c.slot, c.display_name AS "displayName", c.appearance, ' +
  "s.map_id AS map, s.map_version AS version, s.position_x AS x, s.position_y AS y, " +
  's.direction, s.can_run AS "canRun", s.saved_at AS "savedAt", ' +
  "s.checkpoint_revision AS revision, s.control_generation AS generation, (s.control_id IS NOT NULL) AS controlled";
const publicCharacters =
  "FROM tecmon.characters c JOIN tecmon.character_state s ON s.character_id = c.id";
const activeSession =
  'SELECT s.id, s.account_id AS "accountId", a.username, s.expires_at AS "expiresAt" ' +
  "FROM tecmon.auth_sessions s JOIN tecmon.accounts a ON a.id = s.account_id " +
  "WHERE a.status = 'active' AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp() ";

export class StoreFailure extends Error {
  constructor(
    readonly code:
      | "UNAVAILABLE"
      | "TAKEN"
      | "SESSIONS_FULL"
      | "SLOT_USED"
      | "NOT_FOUND"
      | "CHARACTER_BUSY"
      | "AUTH"
      | "STALE",
  ) {
    super(code);
  }
}

export class CharacterStore {
  private pool: pg.Pool;
  private lock?: PoolClient;
  private healthy = false;
  private readonly acquireTime = new Timing();
  private readonly useTime = new Timing();
  private readonly queryTime = new Timing();
  private readonly transactionTime = new Timing();
  private readonly commitTime = new Timing();
  private readonly transactionBodyTime = new Timing();
  private readonly checkout = new WeakMap<PoolClient, number>();
  private acquired = 0;
  private released = 0;
  private discarded = 0;
  private peakActive = 0;
  private peakWaiting = 0;
  private acquireFailures = 0;
  private acquireTimeouts = 0;
  private checkoutErrors = 0;
  private readonly onCheckoutError = () => {
    this.checkoutErrors++;
  };
  private commits = 0;
  private failedCommits = 0;
  private rollbacks = 0;
  constructor(config: DatabaseConfig) {
    this.pool = new pg.Pool({
      host: "127.0.0.1",
      port: config.port,
      database: config.database,
      user: "tecmon_d04_runtime",
      password: config.password,
      ssl: false,
      max: 5,
      connectionTimeoutMillis: 1200,
      statement_timeout: 2000,
      lock_timeout: 800,
      idle_in_transaction_session_timeout: 4000,
      application_name: "tecmon-d04",
    });
    this.pool.on("error", () => {});
    this.pool.on("acquire", (client) => {
      this.acquired++;
      this.checkout.set(client, performance.now());
      client.on("error", this.onCheckoutError);
      this.peakActive = Math.max(
        this.peakActive,
        this.acquired - this.released,
      );
    });
    this.pool.on("release", (_error, client) => {
      this.released++;
      client.off("error", this.onCheckoutError);
      const started = this.checkout.get(client);
      if (client !== this.lock && started !== undefined)
        this.useTime.record(performance.now() - started);
    });
    this.pool.on("remove", () => this.discarded++);
  }

  async start() {
    const mutex = await this.connect(this.pool);
    try {
      const check = await mutex.query<{ ok: boolean }>(
        "SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) AS ok FROM pg_roles WHERE rolname = current_user",
      );
      if (!check.rows[0]?.ok) throw new StoreFailure("UNAVAILABLE");
      const locked = await mutex.query<{ ok: boolean }>(
        "SELECT pg_try_advisory_lock(763041001) AS ok",
      );
      if (!locked.rows[0]?.ok) throw new StoreFailure("UNAVAILABLE");
      const schema = await mutex.query(
        "SELECT 1 FROM tecmon.schema_migrations WHERE version = '001_accounts_characters'",
      );
      if (!schema.rowCount) throw new StoreFailure("UNAVAILABLE");
      // A singleton PostgreSQL lock keeps another live server's leases out of crash recovery.
      await mutex.query(
        "UPDATE tecmon.character_state SET control_id = NULL WHERE control_id IS NOT NULL",
      );
      mutex.on("error", () => {
        this.healthy = false;
      });
      this.lock = mutex;
      this.healthy = true;
    } catch (error) {
      mutex.release(true);
      throw error;
    }
  }
  ready() {
    return this.healthy;
  }
  async close() {
    this.healthy = false;
    this.lock?.release(true);
    this.lock = undefined;
    await this.pool.end();
  }
  private get activePool() {
    if (!this.healthy) throw new StoreFailure("UNAVAILABLE");
    return this.pool;
  }
  private async connect(pool: pg.Pool) {
    const started = performance.now();
    try {
      const acquiring = pool.connect();
      this.peakWaiting = Math.max(this.peakWaiting, pool.waitingCount);
      return await acquiring;
    } catch (error) {
      this.acquireFailures++;
      if (error instanceof Error && /timeout/i.test(error.message))
        this.acquireTimeouts++;
      throw error;
    } finally {
      this.acquireTime.record(performance.now() - started);
    }
  }
  private async query<T extends QueryResultRow = QueryResultRow>(
    statement: string,
    values?: unknown[],
  ) {
    const client = await this.connect(this.activePool);
    try {
      return await this.queryTime.measure(() =>
        client.query<T>(statement, values),
      );
    } finally {
      client.release();
    }
  }
  private async transaction<T>(fn: (client: PoolClient) => Promise<T>) {
    const client = await this.connect(this.activePool);
    const started = performance.now();
    let committing = false;
    let discard = false;
    try {
      await client.query("BEGIN");
      const value = await this.transactionBodyTime.measure(() => fn(client));
      committing = true;
      await this.commitTime.measure(() => client.query("COMMIT"));
      this.commits++;
      return value;
    } catch (error) {
      if (committing) this.failedCommits++;
      try {
        await client.query("ROLLBACK");
        this.rollbacks++;
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      this.transactionTime.record(performance.now() - started);
      client.release(discard);
    }
  }
  diagnostics() {
    const { totalCount, idleCount, waitingCount } = this.pool;
    return {
      configured: this.pool.options.max,
      instanceLock: this.lock && this.healthy ? 1 : 0,
      total: totalCount,
      active: totalCount - idleCount,
      idle: idleCount,
      waiting: waitingCount,
      peakActive: this.peakActive,
      peakWaiting: this.peakWaiting,
      acquired: this.acquired,
      released: this.released,
      removed: this.discarded,
      acquireFailures: this.acquireFailures,
      acquireTimeouts: this.acquireTimeouts,
      checkoutErrors: this.checkoutErrors,
      commitsAcknowledged: this.commits,
      commitFailures: this.failedCommits,
      rollbacks: this.rollbacks,
      acquireMs: this.acquireTime.snapshot(),
      useMs: this.useTime.snapshot(),
      queryMs: this.queryTime.snapshot(),
      transactionMs: this.transactionTime.snapshot(),
      sqlBodyMs: this.transactionBodyTime.snapshot(),
      commitMs: this.commitTime.snapshot(),
    };
  }
  async createAccount(username: string, passwordHash: string, digest: Buffer) {
    try {
      return await this.transaction(async (db) => {
        const created = await db.query<{ id: string }>(
          "INSERT INTO tecmon.accounts (username, username_normalized, password_hash) VALUES ($1, lower($1), $2) RETURNING id",
          [username, passwordHash],
        );
        return this.issue(db, created.rows[0].id, username, digest);
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505")
        throw new StoreFailure("TAKEN");
      throw error;
    }
  }
  async findAccount(username: string) {
    const result = await this.query<Account>(
      'SELECT id, username, password_hash AS "passwordHash", status FROM tecmon.accounts WHERE username_normalized = $1',
      [username],
    );
    return result.rows[0];
  }
  private async issue(
    db: PoolClient,
    accountId: string,
    username: string,
    digest: Buffer,
  ) {
    const row = await db.query<{ id: string; expiresAt: Date }>(
      "INSERT INTO tecmon.auth_sessions (account_id, token_digest, expires_at) VALUES ($1, $2, clock_timestamp() + interval '24 hours') RETURNING id, expires_at AS \"expiresAt\"",
      [accountId, digest],
    );
    return { ...row.rows[0], accountId, username };
  }
  async login(account: Account, digest: Buffer) {
    return this.transaction(async (db) => {
      const lock = await db.query(
        "SELECT id FROM tecmon.accounts WHERE id = $1 AND status = 'active' AND password_hash = $2 FOR UPDATE",
        [account.id, account.passwordHash],
      );
      if (!lock.rowCount) throw new StoreFailure("AUTH");
      const count = await db.query<{ used: number }>(
        "SELECT count(*)::integer AS used FROM tecmon.auth_sessions WHERE account_id = $1 AND revoked_at IS NULL AND expires_at > clock_timestamp()",
        [account.id],
      );
      if (count.rows[0].used >= 10) throw new StoreFailure("SESSIONS_FULL");
      await db.query(
        "DELETE FROM tecmon.auth_sessions WHERE account_id = $1 AND expires_at < clock_timestamp() - interval '7 days'",
        [account.id],
      );
      return this.issue(db, account.id, account.username, digest);
    });
  }
  async authenticate(digest: Buffer) {
    const info = await this.query<AuthSession>(
      activeSession + "AND s.token_digest = $1",
      [digest],
    );
    return info.rows[0];
  }
  async stillAuthorized(id: string) {
    return !!(await this.query(activeSession + "AND s.id = $1", [id])).rowCount;
  }
  async sessions(auth: AuthSession) {
    return (
      await this.query(
        'SELECT id, created_at AS "createdAt", expires_at AS "expiresAt", id = $2 AS current FROM tecmon.auth_sessions WHERE account_id = $1 AND revoked_at IS NULL AND expires_at > clock_timestamp() ORDER BY created_at DESC',
        [auth.accountId, auth.id],
      )
    ).rows;
  }
  async revoke(auth: AuthSession, id: string | null) {
    const result = await this.query<{ id: string }>(
      "UPDATE tecmon.auth_sessions SET revoked_at = clock_timestamp() WHERE account_id = $1 AND revoked_at IS NULL AND CASE WHEN $3::uuid IS NULL THEN id <> $2 ELSE id = $3 END RETURNING id",
      [auth.accountId, auth.id, id],
    );
    return result.rows.map((entry) => entry.id);
  }
  async listCharacters(auth: AuthSession, id?: string) {
    return (
      await this.query<Character>(
        "SELECT " +
          characterFields +
          " " +
          publicCharacters +
          " WHERE c.account_id = $1 AND ($2::uuid IS NULL OR c.id = $2) ORDER BY c.slot",
        [auth.accountId, id ?? null],
      )
    ).rows;
  }
  async createCharacter(
    auth: AuthSession,
    slot: number,
    displayName: string,
    appearance: Appearance,
    map: MapId,
    version: number,
    spawn: SpawnPoint,
  ) {
    try {
      return await this.transaction(async (db) => {
        await this.assertAuth(db, auth.id);
        const entry = await db.query<{ id: string }>(
          "INSERT INTO tecmon.characters (account_id, slot, display_name, appearance) VALUES ($1, $2, $3, $4) RETURNING id",
          [auth.accountId, slot, displayName, appearance],
        );
        const { id } = entry.rows[0];
        await db.query(
          "INSERT INTO tecmon.character_state (character_id, map_id, map_version, position_x, position_y, direction) VALUES ($1, $2, $3, $4, $5, $6)",
          [id, map, version, spawn.x, spawn.y, spawn.facing],
        );
        return id;
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505")
        throw new StoreFailure("SLOT_USED");
      throw error;
    }
  }
  private async assertAuth(db: PoolClient, id: string) {
    const result = await db.query(
      activeSession + "AND s.id = $1 FOR SHARE OF s",
      [id],
    );
    if (!result.rowCount) throw new StoreFailure("AUTH");
  }
  private async lockCharacter(db: PoolClient, auth: AuthSession, id: string) {
    await this.assertAuth(db, auth.id);
    const selected = await db.query<Character>(
      "SELECT " +
        characterFields +
        " " +
        publicCharacters +
        " WHERE c.account_id = $1 AND c.id = $2 FOR UPDATE OF c, s",
      [auth.accountId, id],
    );
    const character = selected.rows[0];
    if (!character) throw new StoreFailure("NOT_FOUND");
    if (character.controlled) throw new StoreFailure("CHARACTER_BUSY");
    return character;
  }
  async edit(
    auth: AuthSession,
    id: string,
    edit: Pick<Appearance, "hair" | "hairColor" | "outfit" | "outfitColor">,
    expectedRevision?: string,
  ) {
    return await this.transaction(async (db) => {
      const character = await this.lockCharacter(db, auth, id);
      if (
        expectedRevision !== undefined &&
        expectedRevision !== character.revision
      )
        throw new StoreFailure("STALE");
      await db.query(
        "UPDATE tecmon.characters SET appearance = appearance || $2::jsonb, updated_at = clock_timestamp() WHERE id = $1",
        [id, edit],
      );
      const updated = await db.query<Pick<Character, "revision" | "savedAt">>(
        'UPDATE tecmon.character_state SET checkpoint_revision = checkpoint_revision + 1, saved_at = clock_timestamp() WHERE character_id = $1 RETURNING checkpoint_revision AS revision, saved_at AS "savedAt"',
        [id],
      );
      return {
        ...character,
        ...updated.rows[0],
        appearance: { ...(character.appearance as Appearance), ...edit },
      };
    });
  }
  async acquire(auth: AuthSession, characterId: string) {
    return this.transaction(async (db) => {
      const character = await this.lockCharacter(db, auth, characterId);
      const controlId = randomUUID();
      const row = await db.query<{ generation: string }>(
        "UPDATE tecmon.character_state SET control_id = $2, control_generation = control_generation + 1 WHERE character_id = $1 RETURNING control_generation AS generation",
        [characterId, controlId],
      );
      const control: Control = {
        characterId,
        authId: auth.id,
        controlId,
        generation: row.rows[0].generation,
        expiresAtMs: auth.expiresAt.getTime(),
      };
      return { character, control };
    });
  }
  async save(
    control: Control,
    revision: bigint,
    operation: string,
    state: SavedPosition,
    requireAuth = false,
  ) {
    return this.transaction(async (db) => {
      const args = [
        control.characterId,
        control.generation,
        control.controlId,
        revision.toString(),
        operation,
      ];
      const duplicate = await db.query<{ savedAt: Date }>(
        'SELECT saved_at AS "savedAt" FROM tecmon.character_state WHERE character_id = $1 AND control_generation = $2 AND control_id = $3 AND checkpoint_revision = $4 AND last_operation = $5',
        args,
      );
      if (duplicate.rows[0]) return duplicate.rows[0].savedAt;
      if (requireAuth) await this.assertAuth(db, control.authId);
      const saved = await db.query<{ savedAt: Date }>(
        'UPDATE tecmon.character_state SET checkpoint_revision = $4, last_operation = $5, map_id = $6, map_version = $7, position_x = $8, position_y = $9, direction = $10, can_run = $11, saved_at = clock_timestamp() WHERE character_id = $1 AND control_generation = $2 AND control_id = $3 AND checkpoint_revision = $4::bigint - 1 RETURNING saved_at AS "savedAt"',
        [
          ...args,
          state.map,
          state.version,
          state.x,
          state.y,
          state.direction,
          state.canRun,
        ],
      );
      if (saved.rows[0]) return saved.rows[0].savedAt;
      const concurrent = await db.query<{ savedAt: Date }>(
        'SELECT saved_at AS "savedAt" FROM tecmon.character_state WHERE character_id = $1 AND control_generation = $2 AND control_id = $3 AND checkpoint_revision = $4 AND last_operation = $5',
        args,
      );
      if (concurrent.rows[0]) return concurrent.rows[0].savedAt;
      throw new StoreFailure("STALE");
    });
  }
  async release(control: Control) {
    await this.query(
      "UPDATE tecmon.character_state SET control_id = NULL WHERE character_id = $1 AND control_generation = $2 AND control_id = $3",
      [control.characterId, control.generation, control.controlId],
    );
  }
}
