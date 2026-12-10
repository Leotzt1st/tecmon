import { randomUUID, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Room, ServerError, matchMaker, type Client } from "@colyseus/core";
import {
  fits,
  isMapId,
  mapIds,
  onPortal,
  startingMap,
  validateGraph,
  validateMap,
  type MapId,
  type MapDefinition,
  type SpawnPoint,
  type PortalDefinition,
} from "@tecmon/world-engine/map";
import { advanceMovement } from "@tecmon/world-engine/motion";
import { parseAppearance } from "@tecmon/world-engine/appearance";
import {
  StoreFailure,
  type AuthSession,
  type CharacterStore,
  type Control,
  type SavedPosition,
} from "./database.js";
import { CharacterPersistence, PersistenceMetrics } from "./persistence.js";
import {
  recoverInput,
  worldStepMs,
  worldTickPlan,
  type ReceivedInput,
} from "./world-timing.js";
import {
  aoiEnter,
  aoiLeave,
  parseGuest,
  parseWorldCommand,
  reconnectSeconds,
  roomCapacity,
  worldChannel,
  worldStep,
  type PublicPlayer,
  type RemoteMotion,
  type LocalPlayer,
  type WorldEvent,
  type WorldFailure,
} from "@tecmon/world-engine/realtime";

const roomName = "tecmon_world_v1";
const ticketMs = 8000;
type Listing = Awaited<ReturnType<typeof matchMaker.createRoom>>;
type Seat = Awaited<ReturnType<typeof matchMaker.reserveSeatFor>>;
type Session = {
  player: LocalPlayer;
  map: MapId;
  key?: string;
  socket?: Client;
  pending?: string;
  arrived?: string;
  chatTimes: number[];
  cooldown: number;
  abuse: number;
  durable?: CharacterPersistence;
  transition?: Promise<void>;
  ending?: Promise<boolean>;
  closing?: boolean;
  cancelReconnect?: () => void;
};
type Ticket = {
  session: Session;
  map: MapId;
  spawn: SpawnPoint;
  expires: number;
  source?: Client;
  busy?: boolean;
};
type Link = {
  session: Session;
  seen: Map<string, string>;
  latest?: ReceivedInput;
  previous?: ReceivedInput;
  accepted: number;
  full: boolean;
  compact: boolean;
  rateAt: number;
  received: number;
  lastError: number;
  lastSync: number;
  backedUpAt?: number;
};

export function createWorld(
  permitFixture?: (name: string) => boolean,
  clockFixture?: (elapsedSeconds: number) => number,
  store?: CharacterStore,
) {
  const definitions = mapIds.map((id) =>
    validateMap(
      JSON.parse(
        readFileSync(
          new URL("../../../game-data/maps/" + id + ".json", import.meta.url),
          "utf8",
        ),
      ),
      id,
    ),
  );
  validateGraph(definitions);
  const maps = new Map(definitions.map((map) => [map.id, map]));
  const listings = new Map<MapId, Listing>();
  const sessions = new Map<string, Session>();
  const tickets = new Map<string, Ticket>();
  const durable = new Set<Session>();
  const persistenceMetrics = new PersistenceMetrics();
  const pendingReleases = new Map<string, Control>();
  let closing = false;
  let maintenance: ReturnType<typeof setInterval> | undefined;
  let releasing = false;
  const bootstrap = randomBytes(24).toString("base64url");
  const epoch = performance.now();
  const tickDurations = new Float64Array(1024);
  const tickIntervals = new Float64Array(1024);
  const delayThresholds = [0, 5, 10, 25, 50] as const;
  const roomMetrics = new Map<
    MapId,
    {
      ticks: number;
      delayed: number[];
      maxDelayMs: number;
      deadlineMisses: number;
      skippedSlots: number;
      recoveredSlots: number;
      limitedIterations: number;
      planned: number;
      started: number;
      finished: number;
      lastDelays: Float64Array;
    }
  >();
  let measuredTicks = 0;
  function percentiles(values: Float64Array, count = measuredTicks) {
    const sorted = values.slice(0, Math.min(values.length, count)).sort();
    const percentile = (p: number) =>
      sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? null;
    return {
      n: sorted.length,
      p50: percentile(0.5),
      p95: percentile(0.95),
      p99: percentile(0.99),
    };
  }
  const stats = {
    ticks: 0,
    commands: 0,
    rejected: 0,
    full: 0,
    deltas: 0,
    up: 0,
    movementUpdates: 0,
    unfiltered: 0,
    removed: 0,
    bytesJson: 0,
    chats: 0,
    transfers: 0,
    resumed: 0,
    drops: 0,
    backpressure: 0,
    maxTickGapMs: 0,
  };
  const count = (map: MapId) =>
    [...sessions.values()].filter((s) => s.map === map).length +
    [...tickets.values()].filter(
      (t) => t.map === map && (!t.source || t.session.map !== map),
    ).length;
  const socketBuffer = (client: Client) =>
    (client.ref as { bufferedAmount?: number }).bufferedAmount ?? 0;
  const congested = (client: Client) => socketBuffer(client) > 128 * 1024;
  const envelope = (client: Client, packet: WorldEvent) => {
    if (!congested(client)) client.send(worldChannel, packet);
  };
  const error = (client: Client, code: WorldFailure) =>
    envelope(client, { v: 1, type: "error", code });

  function initialSpawn() {
    const map = maps.get(startingMap)!;
    return {
      version: map.version,
      position: map.spawns.find((s) => s.id === "start")!,
    };
  }
  function position(
    session: Session,
    map = session.map,
    spawn?: SpawnPoint,
  ): SavedPosition {
    return {
      map,
      version: maps.get(map)!.version,
      x: spawn?.x ?? session.player.x,
      y: spawn?.y ?? session.player.y,
      direction: spawn?.facing ?? session.player.facing,
      canRun: session.player.canRun,
    };
  }
  function placed(session: Session, map: MapId, spawn: SpawnPoint) {
    Object.assign(session.player, {
      x: spawn.x,
      y: spawn.y,
      facing: spawn.facing,
      gait: "idle",
      ack: 0,
    });
    session.map = map;
    session.arrived = maps
      .get(map)!
      .portals.find((portal) => onPortal(session.player, portal))?.id;
  }
  function sendSave(session: Session) {
    if (session.socket && session.durable) {
      if (session.durable.status().phase === "saved")
        persistenceMetrics.published++;
      envelope(session.socket, {
        v: 1,
        type: "save",
        ...session.durable.status(),
      });
    }
  }
  function openSocket(socket: Client) {
    return (socket.ref as { readyState?: number }).readyState === 1;
  }
  async function release(control: Control) {
    try {
      await store!.release(control);
    } catch {
      pendingReleases.set(control.controlId, control);
    }
  }
  function end(
    session: Session,
    checkpoint: boolean,
    reason?: "AUTH" | "UNAVAILABLE",
  ): Promise<boolean> {
    if (session.ending) return session.ending;
    session.closing = true;
    return (session.ending = (async () => {
      await session.transition?.catch(() => {});
      if (session.pending) discard(session.pending);
      sessions.delete(session.player.id);
      session.cancelReconnect?.();
      session.cancelReconnect = undefined;
      const p = session.durable;
      let saved = true;
      if (p) {
        if (checkpoint) {
          if (p.unresolved) saved = false;
          else {
            try {
              await p.checkpoint(position(session), false, false, "final");
            } catch {
              saved = false;
            }
          }
        }
        durable.delete(session);
        await release(p.control);
      }
      const socket = session.socket;
      session.socket = undefined;
      if (socket && reason) {
        error(socket, reason);
        socket.leave(4000, reason);
      }
      return saved;
    })());
  }

  async function joinCharacter(
    auth: AuthSession,
    characterId: string,
  ): Promise<{ seat: Seat } | { code: WorldFailure }> {
    if (closing || !store?.ready()) return { code: "UNAVAILABLE" };
    let session: Session | undefined;
    let lease: Control | undefined;
    try {
      const { character, control } = await store.acquire(auth, characterId);
      lease = control;
      const appearance = parseAppearance(character.appearance);
      if (!appearance) throw new StoreFailure("UNAVAILABLE");
      const savedMap = isMapId(character.map)
        ? maps.get(character.map)
        : undefined;
      const known =
        !!savedMap &&
        character.version === savedMap.version &&
        Number.isFinite(character.x) &&
        Number.isFinite(character.y) &&
        fits(savedMap, character);
      const map = known ? savedMap! : (savedMap ?? maps.get(startingMap)!);
      const spawn = known
        ? {
            id: "saved",
            x: character.x,
            y: character.y,
            facing: character.direction,
          }
        : map.spawns.find((p) => fits(map, p))!;
      if (closing || !spawn) throw new StoreFailure("UNAVAILABLE");
      if (count(map.id) >= roomCapacity) {
        await release(control);
        return { code: "FULL" };
      }
      session = {
        map: map.id,
        player: {
          id: randomUUID(),
          name: character.displayName,
          appearance,
          x: spawn.x,
          y: spawn.y,
          facing: spawn.facing,
          canRun: character.canRun,
          gait: "idle",
          ack: 0,
        },
        chatTimes: [],
        cooldown: 0,
        abuse: 0,
      };
      const p = new CharacterPersistence(
        store,
        control,
        character,
        position(session),
        persistenceMetrics,
      );
      session.durable = p;
      const owned = session;
      p.notify = () => sendSave(owned);
      durable.add(session);
      if (!known) {
        // Keep capacity accounting in the reservation path after asynchronous repair.
        await p.checkpoint(position(session), true, true);
        if (count(map.id) >= roomCapacity) {
          await end(session, false);
          return { code: "FULL" };
        }
      }
      if (closing || session.closing) throw new StoreFailure("AUTH");
      return {
        seat: await reserve({
          session,
          map: map.id,
          spawn,
          expires: performance.now() + ticketMs,
        }),
      };
    } catch (cause) {
      if (session) await end(session, false);
      else if (lease) await release(lease);
      if (
        cause instanceof StoreFailure &&
        (cause.code === "AUTH" || cause.code === "CHARACTER_BUSY")
      )
        return { code: cause.code };
      if (cause instanceof StoreFailure && cause.code === "NOT_FOUND")
        return { code: "NOT_FOUND" };
      return { code: "UNAVAILABLE" };
    }
  }

  function maintain() {
    const now = performance.now();
    for (const s of durable) {
      if (!s.durable || s.closing) continue;
      if (s.durable.control.expiresAtMs <= Date.now())
        void end(s, true, "AUTH");
      else if (s.socket && !s.pending && !s.transition)
        s.durable.autosave(position(s), now);
    }
    if (!releasing && pendingReleases.size) {
      releasing = true;
      // A failed lease release stays fenced and is retried without blocking simulation.
      void (async () => {
        try {
          for (const [id, control] of [...pendingReleases].slice(0, 4)) {
            try {
              await store!.release(control);
              pendingReleases.delete(id);
            } catch {
              break;
            }
          }
        } finally {
          releasing = false;
        }
      })();
    }
  }

  function discard(id: string) {
    const entry = tickets.get(id);
    if (!entry) return;
    tickets.delete(id);
    if (entry.session.pending === id) entry.session.pending = undefined;
  }

  function sweep(now: number) {
    for (const [id, t] of tickets)
      if (!t.busy && t.expires <= now) {
        discard(id);
        if (t.source && t.session.socket === t.source)
          error(t.source, "TRANSFER");
        else if (!t.source && t.session.durable) void end(t.session, false);
      }
  }

  async function reserve(t: Ticket): Promise<Seat> {
    const room = listings.get(t.map);
    if (!room) throw new Error("UNAVAILABLE");
    const id = randomBytes(24).toString("base64url");
    tickets.set(id, t);
    t.session.pending = id;
    try {
      const seat = await matchMaker.reserveSeatFor(room, { ticket: id });
      if (!tickets.has(id)) throw new Error("TRANSFER");
      return seat;
    } catch (cause) {
      discard(id);
      throw cause;
    }
  }

  async function join(
    value: unknown,
  ): Promise<{ seat: Seat } | { code: WorldFailure }> {
    const guest = parseGuest(value);
    if (typeof guest === "string") return { code: guest };
    if (closing) return { code: "UNAVAILABLE" };
    const key = guest.name.toLocaleLowerCase("pt-BR");
    const now = performance.now();
    sweep(now);
    if (
      [
        ...sessions.values(),
        ...[...tickets.values()].map((t) => t.session),
      ].some((s) => s.key === key)
    )
      return { code: "NAME_TAKEN" };
    if (count(startingMap) >= roomCapacity) return { code: "FULL" };
    const spawn = maps.get(startingMap)!.spawns.find((s) => s.id === "start")!;
    const session: Session = {
      player: {
        ...guest,
        id: randomUUID(),
        x: spawn.x,
        y: spawn.y,
        facing: spawn.facing,
        gait: "idle",
        ack: 0,
        canRun: permitFixture?.(guest.name) ?? false,
      },
      map: startingMap,
      key,
      chatTimes: [],
      cooldown: 0,
      abuse: 0,
    };
    try {
      return {
        seat: await reserve({
          session,
          map: startingMap,
          spawn,
          expires: now + ticketMs,
        }),
      };
    } catch {
      return {
        code: count(startingMap) >= roomCapacity ? "FULL" : "UNAVAILABLE",
      };
    }
  }

  async function transfer(
    session: Session,
    source: Client,
    portal: PortalDefinition,
    map: MapDefinition,
  ) {
    if (closing || session.closing) return;
    const spawn = maps
      .get(portal.target)
      ?.spawns.find((s) => s.id === portal.spawn);
    if (!spawn || (portal.requires && !session.player.canRun))
      return error(source, "TRANSFER");
    if (count(portal.target) >= roomCapacity) return error(source, "FULL");
    const player = session.player;
    if (!onPortal(player, portal) || !fits(map, player))
      return error(source, "TRANSFER");
    try {
      const seat = await reserve({
        session,
        map: portal.target,
        spawn,
        source,
        expires: performance.now() + ticketMs,
      });
      if (session.socket === source)
        envelope(source, { v: 1, type: "transfer", map: portal.target, seat });
      else if (session.pending) discard(session.pending);
    } catch {
      if (session.socket === source) error(source, "TRANSFER");
    }
  }

  class WorldRoom extends Room {
    maxClients = roomCapacity;
    autoDispose = false;
    seatReservationTimeout = ticketMs / 1000;
    private readonly links = new Map<string, Link>();
    private map!: MapDefinition;
    private revision = 0;
    private lastTick = 0;
    private tickTimer?: ReturnType<typeof setTimeout>;
    private nextTick = 0;
    private disposed = false;
    onCreate(options: unknown) {
      const o = options as { map?: unknown; bootstrap?: unknown };
      if (o?.bootstrap !== bootstrap || !isMapId(o.map))
        throw new ServerError(403, "PRIVATE_ROOM");
      this.map = maps.get(o.map)!;
      roomMetrics.set(this.map.id, {
        ticks: 0,
        delayed: delayThresholds.map(() => 0),
        maxDelayMs: 0,
        deadlineMisses: 0,
        skippedSlots: 0,
        recoveredSlots: 0,
        limitedIterations: 0,
        planned: 0,
        started: 0,
        finished: 0,
        lastDelays: new Float64Array(512),
      });
      this.patchRate = null;
      this.nextTick = performance.now() + worldStep * 1000;
      this.scheduleTick();
      this.onMessage(worldChannel, (client, value: unknown) =>
        this.receive(client, value),
      );
      this.onMessage("*", (client) => {
        if (this.links.has(client.sessionId)) this.reject(client, "INVALID");
      });
    }

    async onJoin(client: Client, options: unknown) {
      const id = (options as { ticket?: unknown })?.ticket;
      const t = typeof id === "string" ? tickets.get(id) : undefined;
      if (
        closing ||
        !t ||
        typeof id !== "string" ||
        t.map !== this.map.id ||
        t.expires <= performance.now() ||
        (t.source && t.source !== t.session.socket)
      )
        throw new ServerError(403, "INVALID_SEAT");
      const s = t.session;
      if (s.durable) {
        t.busy = true;
        if (t.source) {
          s.transition = s.durable.checkpoint(
            position(s, t.map, t.spawn),
            true,
            true,
          );
          try {
            await s.transition;
            // The committed position wins even if the transport dies before acknowledgment.
            placed(s, t.map, t.spawn);
          } catch (cause) {
            discard(id);
            const auth = cause instanceof StoreFailure && cause.code === "AUTH";
            if (auth || s.durable.unresolved || !s.socket)
              void end(s, false, auth ? "AUTH" : "UNAVAILABLE");
            else error(s.socket, "UNAVAILABLE");
            throw new ServerError(503, "TRANSFER");
          } finally {
            s.transition = undefined;
          }
        } else {
          const valid = await store!
            .stillAuthorized(s.durable.control.authId)
            .catch(() => false);
          if (!valid) {
            discard(id);
            await end(s, false);
            throw new ServerError(403, "INVALID_SEAT");
          }
        }
        if (closing || s.closing || !openSocket(client)) {
          discard(id);
          void end(s, false);
          throw new ServerError(403, "INVALID_SEAT");
        }
      }
      discard(id);
      placed(s, t.map, t.spawn);
      s.socket = client;
      sessions.set(s.player.id, s);
      this.links.set(client.sessionId, {
        session: s,
        seen: new Map(),
        accepted: 0,
        full: true,
        compact: false,
        rateAt: 0,
        received: 0,
        lastError: -Infinity,
        lastSync: -Infinity,
      });
      if (t.source) {
        stats.transfers++;
        t.source.leave();
      }
      if (s.durable) s.durable.observe(position(s));
    }

    onDrop(client: Client) {
      const link = this.links.get(client.sessionId);
      if (!link || link.session.socket !== client) return;
      stats.drops++;
      link.session.socket = undefined;
      link.session.player.gait = "idle";
      link.latest = undefined;
      link.previous = undefined;
      if (link.session.closing || link.session.transition) return;
      if (link.session.pending) discard(link.session.pending);
      const reservation = this.allowReconnection(client, reconnectSeconds);
      if (link.session.durable)
        link.session.cancelReconnect = () => reservation.reject(false);
      void reservation.catch(() => {});
    }

    async onReconnect(client: Client) {
      const link = this.links.get(client.sessionId);
      if (!link) return;
      const s = link.session;
      if (s.durable) {
        s.cancelReconnect = undefined;
        const valid =
          s.durable.control.expiresAtMs > Date.now() &&
          (await store!
            .stillAuthorized(s.durable.control.authId)
            .catch(() => false));
        if (!valid || s.closing) {
          error(client, "AUTH");
          client.leave(4000, "AUTH");
          void end(s, true);
          return;
        }
      }
      link.session.socket = client;
      link.full = true;
      link.accepted = link.session.player.ack;
      stats.resumed++;
    }

    async onLeave(client: Client) {
      const link = this.links.get(client.sessionId);
      this.links.delete(client.sessionId);
      if (
        !link ||
        link.session.map !== this.map.id ||
        (link.session.socket && link.session.socket !== client)
      )
        return;
      if (link.session.durable) {
        await end(link.session, true);
        return;
      }
      if (link.session.pending) discard(link.session.pending);
      sessions.delete(link.session.player.id);
    }

    onDispose() {
      this.disposed = true;
      clearTimeout(this.tickTimer);
      this.links.clear();
    }

    private scheduleTick() {
      if (this.disposed) return;
      this.tickTimer = setTimeout(
        () => {
          if (this.disposed) return;
          const now = performance.now();
          if (now + 1 >= this.nextTick) {
            const planned = this.nextTick;
            const late = Math.max(0, now - planned);
            const plan = worldTickPlan(planned, now);
            this.nextTick = plan.next;
            this.tick(plan, now);
            const finished = performance.now();
            const metrics = roomMetrics.get(this.map.id)!;
            metrics.lastDelays[metrics.ticks++ % metrics.lastDelays.length] =
              late;
            for (let i = 0; i < delayThresholds.length; i++) {
              if (late > delayThresholds[i]) metrics.delayed[i]++;
            }
            metrics.maxDelayMs = Math.max(metrics.maxDelayMs, late);
            if (finished > planned + worldStepMs) metrics.deadlineMisses++;
            metrics.skippedSlots += plan.skipped;
            metrics.recoveredSlots += plan.recovered;
            if (plan.skipped) metrics.limitedIterations++;
            metrics.planned = planned;
            metrics.started = now;
            metrics.finished = finished;
          }
          this.scheduleTick();
        },
        Math.max(1, this.nextTick - performance.now()),
      );
    }

    private reject(client: Client, code: WorldFailure) {
      stats.rejected++;
      const link = this.links.get(client.sessionId);
      const now = performance.now();
      if (link && now - link.lastError >= 800) {
        link.lastError = now;
        error(client, code);
      }
    }

    private receive(client: Client, raw: unknown) {
      const link = this.links.get(client.sessionId);
      if (
        !link ||
        link.session.socket !== client ||
        link.session.map !== this.map.id
      )
        return;
      const s = link.session;
      if (s.closing) return;
      if (s.durable && s.durable.control.expiresAtMs <= Date.now()) {
        void end(s, true, "AUTH");
        return;
      }
      const now = performance.now();
      if (now - link.rateAt >= 1000) {
        link.rateAt = now;
        link.received = 0;
      }
      if (++link.received > 45) return this.reject(client, "RATE");
      const command = parseWorldCommand(raw);
      if (typeof command === "string") return this.reject(client, command);
      stats.commands++;
      switch (command.type) {
        case "move":
          if (s.durable?.unresolved) return this.reject(client, "UNAVAILABLE");
          if (
            s.pending ||
            command.map !== this.map.id ||
            command.seq <= link.accepted ||
            command.seq - link.accepted > 256
          )
            return this.reject(client, "INVALID");
          link.accepted = command.seq;
          link.latest = { command, receivedAt: now };
          return;
        case "compact":
        case "sync":
          if (now - link.lastSync < 500) return this.reject(client, "RATE");
          link.lastSync = now;
          if (command.type === "compact") link.compact = true;
          link.full = true;
          return;
        case "ping":
          envelope(client, { v: 1, type: "pong", id: command.id });
          return;
        case "chat":
          if (s.pending) return this.reject(client, "TRANSFER");
          s.chatTimes = s.chatTimes.filter((time) => now - time < 10000);
          if (now < s.cooldown) return this.reject(client, "COOLDOWN");
          if (s.chatTimes.length >= 5) {
            s.abuse = Math.min(s.abuse + 1, 4);
            s.cooldown = now + 2000 * s.abuse;
            return this.reject(client, "RATE");
          }
          if (!s.chatTimes.length) s.abuse = Math.max(0, s.abuse - 1);
          s.chatTimes.push(now);
          stats.chats++;
          const message = {
            v: 1,
            type: "chat",
            id: randomUUID(),
            player: s.player.id,
            name: s.player.name,
            map: this.map.id,
            at: Date.now(),
            text: command.text,
          } as const;
          for (const peer of this.clients) {
            if (this.links.get(peer.sessionId)?.session.socket === peer)
              envelope(peer, message);
          }
      }
    }

    private tick(plan: ReturnType<typeof worldTickPlan>, now: number) {
      const interval = this.lastTick ? now - this.lastTick : 0;
      if (this.map.id === startingMap) sweep(now);
      if (this.lastTick)
        stats.maxTickGapMs = Math.max(stats.maxTickGapMs, now - this.lastTick);
      this.lastTick = now;
      stats.ticks++;
      this.revision++;
      const active = [...this.links.values()].filter(
        (link) =>
          link.session.map === this.map.id &&
          link.session.socket &&
          !link.session.closing,
      );
      for (const link of active) {
        const s = link.session;
        const p = s.player;
        const latest = link.latest;
        link.latest = undefined;
        if (s.durable && s.durable.control.expiresAtMs <= Date.now()) {
          void end(s, true, "AUTH");
          continue;
        }
        if (s.pending || s.durable?.unresolved) {
          link.previous = undefined;
          p.gait = "idle";
          continue;
        }
        let observedMotion = false;
        for (let step = 0; step <= plan.recovered; step++) {
          const historical = step < plan.recovered;
          const command =
            !historical && latest
              ? latest.command
              : plan.recovered
                ? recoverInput(
                    link.previous,
                    latest,
                    plan.first + step * worldStepMs,
                    now,
                  )
                : undefined;
          if (!historical && latest) p.ack = latest.command.seq;
          advanceMovement(
            p,
            {
              direction: command?.direction ?? undefined,
              run: command?.run ?? false,
            },
            worldStep,
            this.map,
            { canRun: p.canRun },
          );
          observedMotion ||= !!command?.direction;
          const portal = this.map.portals.find((it) => onPortal(p, it));
          if (portal && s.arrived !== portal.id) {
            s.arrived = portal.id;
            void transfer(s, s.socket!, portal, this.map);
            if (s.pending) break;
          } else if (!portal) s.arrived = undefined;
        }
        link.previous = s.pending ? undefined : (latest ?? link.previous);
        if (s.durable && observedMotion) s.durable.observe(position(s));
      }
      const elapsed = (now - epoch) / 1000;
      const minute = (clockFixture?.(elapsed) ?? 480 + elapsed) % 1440;
      const players = active.map(
        ({ session: { player: p } }): PublicPlayer => ({
          id: p.id,
          name: p.name,
          appearance: p.appearance,
          x: p.x,
          y: p.y,
          facing: p.facing,
          gait: p.gait,
        }),
      );
      const motions = players.map(({ id, x, y, facing, gait }) => ({
        id,
        x,
        y,
        facing,
        gait,
      }));
      for (const link of active) {
        const self = link.session.player;
        const socket = link.session.socket;
        if (!socket) continue;
        if (congested(socket)) {
          stats.backpressure++;
          link.full = true;
          link.backedUpAt ??= now;
          if (now - link.backedUpAt > 2000) socket.leave(4000, "SLOW_CLIENT");
          continue;
        }
        link.backedUpAt = undefined;
        const up: PublicPlayer[] = [];
        const motion: RemoteMotion[] = [];
        const left: string[] = [];
        const current = new Set<string>();
        for (const [i, peer] of players.entries()) {
          if (peer.id === self.id) continue;
          const prior = link.seen.get(peer.id);
          const limit = prior ? aoiLeave : aoiEnter;
          if ((peer.x - self.x) ** 2 + (peer.y - self.y) ** 2 > limit ** 2)
            continue;
          const stamp = [peer.x, peer.y, peer.facing, peer.gait].join(":");
          if (link.full || !prior) up.push(peer);
          else if (prior !== stamp) {
            if (link.compact) motion.push(motions[i]);
            else up.push(peer);
          }
          current.add(peer.id);
          link.seen.set(peer.id, stamp);
        }
        for (const id of link.seen.keys())
          if (!current.has(id)) {
            left.push(id);
            link.seen.delete(id);
          }
        const packet = {
          v: 1,
          type: "state",
          map: this.map.id,
          version: this.map.version,
          rev: this.revision,
          full: link.full,
          self,
          up,
          ...(motion.length ? { motion } : {}),
          left,
          connected: active.length,
          minute,
        } as const;
        if (link.full) stats.full++;
        else stats.deltas++;
        stats.up += up.length;
        stats.movementUpdates += motion.length;
        stats.removed += left.length;
        stats.unfiltered += active.length - 1;
        stats.bytesJson += Buffer.byteLength(JSON.stringify(packet));
        envelope(socket, packet);
        if (link.full) sendSave(link.session);
        link.full = false;
      }
      if (active.length && interval > 0) {
        const i = measuredTicks++ % tickDurations.length;
        tickIntervals[i] = interval;
        tickDurations[i] = performance.now() - now;
      }
    }
  }
  return {
    WorldRoom,
    roomName,
    join,
    joinCharacter,
    initialSpawn,
    async revokeAuthentication(ids: string[]) {
      const checks = await Promise.all(
        [...durable]
          .filter((s) => ids.includes(s.durable!.control.authId))
          .map((s) => end(s, !!s.socket || sessions.has(s.player.id), "AUTH")),
      );
      return checks.every(Boolean);
    },
    async start() {
      for (const map of mapIds)
        listings.set(
          map,
          await matchMaker.createRoom(roomName, { map, bootstrap }),
        );
      if (store) maintenance = setInterval(maintain, 250);
    },
    async shutdown() {
      closing = true;
      clearInterval(maintenance);
      const results = await Promise.all(
        [...durable].map((s) => end(s, sessions.has(s.player.id))),
      );
      return results.filter((saved) => !saved).length;
    },
    rooms: listings,
    persistenceDiagnostics: () => {
      let oldest: number | null = null;
      const now = Date.now();
      for (const session of durable) {
        const saved = session.durable?.status().savedAt;
        if (saved !== undefined) oldest = Math.max(oldest ?? 0, now - saved);
      }
      return persistenceMetrics.snapshot(oldest);
    },
    diagnostics: () => ({
      ...stats,
      tickWorkMs: percentiles(tickDurations),
      tickIntervalMs: percentiles(tickIntervals),
      roomTicks: Object.fromEntries(
        [...roomMetrics].map(([map, { lastDelays, ...metrics }]) => [
          map,
          {
            ...metrics,
            deadline: metrics.planned + worldStep * 1000,
            delayMs: percentiles(lastDelays, metrics.ticks),
          },
        ]),
      ),
      bufferedBytes: [...sessions.values()].reduce(
        (total, session) =>
          total + (session.socket ? socketBuffer(session.socket) : 0),
        0,
      ),
      activeByMap: Object.fromEntries(
        mapIds.map((map) => [
          map,
          [...sessions.values()].filter((s) => s.map === map && s.socket)
            .length,
        ]),
      ),
      rooms: listings.size,
      sessions: sessions.size,
      persistent: durable.size,
      releasesPending: pendingReleases.size,
      reserved: tickets.size,
      offline: [...sessions.values()].filter((s) => !s.socket).length,
    }),
  };
}
