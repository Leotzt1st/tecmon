import { Client } from "@colyseus/sdk";
import {
  isMapId,
  mapVersion,
  type MapDefinition,
} from "@tecmon/world-engine/map";
import {
  advanceMovement,
  type MovementInput,
  type MovementState,
} from "@tecmon/world-engine/motion";
import {
  reconnectSeconds,
  roomCapacity,
  worldChannel,
  worldProtocol,
  worldStep,
  type ChatEvent,
  type Guest,
  type PublicPlayer,
  type SaveStatus,
  type WorldCommand,
  type WorldEvent,
  type WorldInput,
  type WorldState,
} from "@tecmon/world-engine/realtime";

type Seat = Parameters<Client["consumeSeatReservation"]>[0];
type LiveRoom = Awaited<ReturnType<Client["consumeSeatReservation"]>>;
type TimedPlayer = { at: number; value: PublicPlayer };

export const worldErrors: Readonly<Record<string, string>> = {
  INVALID: "Nome, aparência ou mensagem inválida.",
  VERSION: "Protocolo incompatível.",
  NAME_TAKEN: "Esse nome temporário está em uso.",
  FULL: "Mapa cheio. Tente novamente quando houver uma vaga.",
  RATE: "Limite de mensagens ou comandos atingido.",
  COOLDOWN: "Aguarde antes de enviar outra mensagem.",
  TRANSFER: "Não foi possível concluir a travessia.",
  UNAVAILABLE: "Servidor indisponível.",
  AUTH: "Sessão da conta encerrada. Entre novamente.",
  CHARACTER_BUSY: "Este treinador já está em exploração.",
  NOT_FOUND: "Treinador indisponível nesta conta.",
};
type Status =
  | "Conectando"
  | "Entrando no mapa"
  | "Conectado"
  | "Reconectando"
  | "Transferindo"
  | "Sessão expirada";
export type ConnectionView = {
  status: Status;
  connected: number;
  visible: number;
  rtt: number | null;
  messages: ChatEvent[];
  notice: string;
  save?: { phase: SaveStatus; savedAt: number };
  authEnded?: boolean;
};

export class WorldConnection {
  private readonly client: Client;
  private readonly abort = new AbortController();
  private room?: LiveRoom;
  private closed = false;
  private transferring = false;
  private expectedMap?: WorldState["map"];
  private receivedAt = 0;
  private pending: WorldInput[] = [];
  private seq = 0;
  private elapsed = 0;
  private nextPing = 0;
  private nextSync = 0;
  private ping?: { id: number; at: number };
  private deadline?: ReturnType<typeof setTimeout>;
  private readonly tracks = new Map<string, TimedPlayer[]>();
  private readonly view: ConnectionView = {
    status: "Conectando",
    connected: 0,
    visible: 0,
    rtt: null,
    messages: [],
    notice: "",
  };
  state?: WorldState;
  private renderPosition?: MovementState;

  constructor(
    private readonly notify: (view: ConnectionView) => void,
    endpoint = location.origin + "/realtime",
  ) {
    this.client = new Client(endpoint);
  }

  get display() {
    return this.view;
  }

  private set(next: Partial<ConnectionView>) {
    if (this.closed) return;
    const keys = Object.keys(next) as (keyof ConnectionView)[];
    if (keys.some((key) => this.view[key] !== next[key])) {
      Object.assign(this.view, next);
      this.notify({ ...this.view });
    }
  }

  async connect(guest: Guest) {
    return this.admit("/api/v1/world/guest", { v: worldProtocol, ...guest });
  }

  async connectCharacter(id: string) {
    return this.admit(
      "/api/v1/characters/" + encodeURIComponent(id) + "/world-ticket",
      {},
    );
  }

  private async admit(route: string, body: object) {
    const response = await fetch(route, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tecmon-request": "1" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(8000)]),
    });
    const data = (await response.json()) as { seat?: Seat; code?: string };
    if (!response.ok || !data.seat)
      throw Error(worldErrors[data.code ?? ""] ?? worldErrors.UNAVAILABLE);
    this.set({ status: "Entrando no mapa" });
    await this.open(data.seat);
  }

  private async open(seat: Seat, previous?: LiveRoom) {
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const room = await Promise.race([
      this.client.consumeSeatReservation(seat).then((value) => {
        if (this.closed || timedOut) {
          void value.leave();
          throw Error(worldErrors.UNAVAILABLE);
        }
        return value;
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(Error(worldErrors.UNAVAILABLE));
        }, 9000);
      }),
    ]).finally(() => clearTimeout(timer));
    this.room = room;
    this.clearDeadline();
    this.transferring = false;
    Object.assign(room.reconnection, {
      minUptime: 0,
      minDelay: 300,
      maxDelay: 4000,
      // The session deadline, not the retry counter, ends the 120 s window.
      maxRetries: 40,
      maxEnqueuedMessages: 1,
      backoff: (attempt: number, delay: number) =>
        Math.min(3700, delay * 2 ** attempt) + Math.random() * 250,
    });
    this.clearPrediction();
    this.state = undefined;
    this.tracks.clear();
    this.set({
      status: "Entrando no mapa",
      connected: 0,
      visible: 0,
      messages: [],
      notice: "",
    });
    room.onMessage(worldChannel, (event: WorldEvent) => {
      if (this.room === room && !this.closed) this.receive(event, room);
    });
    room.onDrop(() => {
      if (this.room !== room || this.closed) return;
      this.clearPrediction();
      this.tracks.clear();
      this.set({ status: "Reconectando", visible: 0 });
      this.deadline ??= setTimeout(() => {
        if (this.room === room) {
          this.expire();
          void room.leave();
        }
      }, reconnectSeconds * 1000);
    });
    room.onReconnect(() => {
      if (this.room !== room || this.closed) return;
      this.clearDeadline();
      this.clearPrediction();
      this.state = undefined;
      this.set({ status: "Entrando no mapa", notice: "" });
      this.send({ v: 1, type: "sync" });
    });
    room.onLeave(() => {
      if (this.room !== room || this.closed || this.transferring) return;
      this.expire();
    });
    if (previous) void previous.leave();
    this.send({ v: 1, type: "compact" });
    this.nextPing = 0;
  }

  private clearPrediction() {
    this.pending = [];
    this.elapsed = 0;
    this.renderPosition = undefined;
  }

  private expire() {
    this.clearDeadline();
    this.room = undefined;
    this.state = undefined;
    this.clearPrediction();
    this.tracks.clear();
    this.set({
      status: "Sessão expirada",
      connected: 0,
      visible: 0,
      messages: [],
    });
  }

  private clearDeadline() {
    clearTimeout(this.deadline);
    this.deadline = undefined;
  }

  private send(command: WorldCommand) {
    if (this.room?.connection.isOpen) this.room.send(worldChannel, command);
  }

  chat(text: string) {
    if (this.view.status === "Conectado")
      this.send({ v: 1, type: "chat", text });
  }

  private receive(event: WorldEvent, room: LiveRoom) {
    if (!event || event.v !== worldProtocol) return;
    switch (event.type) {
      case "state": {
        if (
          !isMapId(event.map) ||
          event.version !== mapVersion ||
          !Number.isFinite(event.minute) ||
          !Number.isSafeInteger(event.rev) ||
          !event.self ||
          !Number.isFinite(event.self.x) ||
          !Number.isFinite(event.self.y) ||
          !Array.isArray(event.up) ||
          (event.motion !== undefined && !Array.isArray(event.motion)) ||
          event.up.length + (event.motion?.length ?? 0) >= roomCapacity ||
          !Array.isArray(event.left) ||
          (this.expectedMap && event.map !== this.expectedMap) ||
          (this.state &&
            (this.state.map !== event.map || this.state.rev >= event.rev))
        )
          return;
        const now = performance.now();
        if (
          (!event.full && (!this.state || event.rev !== this.state.rev + 1)) ||
          event.motion?.some((item) => event.full || !this.tracks.has(item.id))
        ) {
          if (now >= this.nextSync) {
            this.nextSync = now + 600;
            this.send({ v: 1, type: "sync" });
          }
          return;
        }
        const hadState = !!this.state;
        if (!hadState) this.seq = event.self.ack;
        this.expectedMap = event.map;
        this.pending = this.pending.filter(
          (input) => input.seq > event.self.ack,
        );
        if (event.full) this.tracks.clear();
        for (const id of event.left) this.tracks.delete(id);
        for (const peer of event.up) {
          const series = this.tracks.get(peer.id) ?? [];
          if (series.length === 4) series.shift();
          series.push({ at: now, value: peer });
          this.tracks.set(peer.id, series);
        }
        for (const motion of event.motion ?? []) {
          const series = this.tracks.get(motion.id)!;
          const value = { ...series.at(-1)!.value, ...motion };
          if (series.length === 4) series.shift();
          series.push({ at: now, value });
        }
        this.state = event;
        this.receivedAt = now;
        if (!this.transferring)
          this.set({
            status: "Conectado",
            connected: event.connected,
            visible: this.tracks.size,
          });
        return;
      }
      case "chat":
        if (this.state?.map === event.map)
          this.set({
            messages: [...this.view.messages.slice(-49), event],
            notice: "",
          });
        return;
      case "error":
        if (event.code === "AUTH") {
          this.expire();
          this.set({ authEnded: true, notice: worldErrors.AUTH });
          void room.leave().catch(() => {});
          return;
        }
        this.set({ notice: worldErrors[event.code] ?? worldErrors.INVALID });
        return;
      case "save":
        if (
          Number.isFinite(event.savedAt) &&
          (event.phase !== this.view.save?.phase ||
            event.savedAt !== this.view.save.savedAt)
        )
          this.set({ save: { phase: event.phase, savedAt: event.savedAt } });
        return;
      case "pong":
        if (this.ping?.id === event.id)
          this.set({ rtt: Math.round(performance.now() - this.ping.at) });
        return;
      case "transfer":
        if (
          this.transferring ||
          !isMapId(event.map) ||
          event.map === this.state?.map ||
          !event.seat
        )
          return;
        this.transferring = true;
        this.clearPrediction();
        this.set({ status: "Transferindo" });
        {
          const oldMap = this.expectedMap;
          this.expectedMap = event.map;
          void this.open(event.seat as Seat, room).catch(() => {
            if (this.closed) return;
            this.expectedMap = oldMap;
            this.transferring = false;
            this.set({
              status: room.connection.isOpen ? "Conectado" : "Reconectando",
              notice: worldErrors.TRANSFER,
            });
          });
        }
    }
  }

  step(
    map: MapDefinition,
    input: MovementInput,
    dt: number,
  ): MovementState | undefined {
    const state = this.state;
    const now = performance.now();
    if (!state || state.map !== map.id) return;
    if (this.view.status !== "Conectado")
      return this.renderPosition ?? state.self;
    if (now >= this.nextPing) {
      this.nextPing = now + 1500;
      this.ping = { id: Math.floor(now), at: now };
      this.send({ v: 1, type: "ping", id: this.ping.id });
    }
    this.elapsed += dt;
    if (this.elapsed >= worldStep) {
      this.elapsed -= worldStep;
      if (this.pending.length < 24) {
        const command: WorldInput = {
          v: 1,
          type: "move",
          map: map.id,
          seq: ++this.seq,
          direction: input.direction ?? null,
          run: input.run,
        };
        this.pending.push(command);
        this.send(command);
      } else if (now >= this.nextSync) {
        this.pending = [];
        this.nextSync = now + 1000;
        this.send({ v: 1, type: "sync" });
      }
    }
    const position: MovementState = { ...state.self };
    for (const command of this.pending)
      advanceMovement(
        position,
        { direction: command.direction ?? undefined, run: command.run },
        worldStep,
        map,
        { canRun: state.self.canRun },
      );
    if (!this.renderPosition) this.renderPosition = { ...position };
    else {
      const old = this.renderPosition;
      if (Math.hypot(position.x - old.x, position.y - old.y) > 24)
        Object.assign(old, position);
      else {
        const weight = 1 - Math.exp(-25 * dt);
        old.x += (position.x - old.x) * weight;
        old.y += (position.y - old.y) * weight;
        old.gait = position.gait;
        old.facing = position.facing;
      }
    }
    return position;
  }

  rendered() {
    return this.renderPosition;
  }

  minute() {
    return this.state
      ? (this.state.minute +
          Math.min(1, (performance.now() - this.receivedAt) / 1000) +
          (this.view.rtt ?? 0) / 2000) %
          1440
      : undefined;
  }

  remotePlayers(): PublicPlayer[] {
    const target = performance.now() - 100;
    return [...this.tracks.values()].map((series) => {
      const index = series.findIndex((sample) => sample.at >= target);
      if (index < 1) return (index === 0 ? series[0] : series.at(-1)!).value;
      const a = series[index - 1],
        b = series[index];
      const t = (target - a.at) / Math.max(1, b.at - a.at);
      return {
        ...b.value,
        x: a.value.x + (b.value.x - a.value.x) * t,
        y: a.value.y + (b.value.y - a.value.y) * t,
      };
    });
  }

  close() {
    void this.leave().catch(() => {});
  }

  async leave() {
    this.closed = true;
    this.abort.abort();
    this.clearDeadline();
    const active = this.room;
    this.room = undefined;
    this.tracks.clear();
    this.clearPrediction();
    if (active) await active.leave();
  }
}
