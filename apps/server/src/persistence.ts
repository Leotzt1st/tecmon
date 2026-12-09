import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import {
  StoreFailure,
  type Character,
  type CharacterStore,
  type Control,
  type SavedPosition,
} from "./database.js";
import type { SaveStatus } from "@tecmon/world-engine/realtime";
import { Timing } from "./timing.js";

const interval = 120000;
const stamp = (s: SavedPosition) =>
  [s.map, s.version, s.x, s.y, s.direction, s.canRun].join(":");

type SaveKind = "autosave" | "checkpoint" | "final";

export class PersistenceMetrics {
  readonly accepted = { autosave: 0, checkpoint: 0, final: 0 };
  waiting = 0;
  running = 0;
  peakWaiting = 0;
  peakPerCharacter = 0;
  rejected = 0;
  unchanged = 0;
  confirmed = 0;
  failed = 0;
  retries = 0;
  published = 0;
  readonly snapshotMs = new Timing();
  readonly queueMs = new Timing();
  readonly confirmMs = new Timing();
  readonly autosaveDelayMs = new Timing();

  snapshot(oldestCheckpointAgeMs: number | null) {
    return {
      ...this,
      accepted: { ...this.accepted },
      snapshotMs: this.snapshotMs.snapshot(),
      queueMs: this.queueMs.snapshot(),
      confirmMs: this.confirmMs.snapshot(),
      autosaveDelayMs: this.autosaveDelayMs.snapshot(),
      oldestCheckpointAgeMs,
    };
  }
}

export class CharacterPersistence {
  private tail = Promise.resolve();
  private queued = 0;
  private confirmed: string;
  private observed: string;
  private revision: bigint;
  private phase: SaveStatus = "saved";
  private currentSavedAt: number;
  private uncertain = false;
  notify?: () => void;
  due: number;

  constructor(
    private readonly store: CharacterStore,
    readonly control: Control,
    character: Character,
    original: SavedPosition,
    private readonly metrics = new PersistenceMetrics(),
  ) {
    this.revision = BigInt(character.revision);
    this.currentSavedAt = character.savedAt.getTime();
    this.confirmed = stamp(original);
    this.observed = this.confirmed;
    // Derive a stable first-save phase from the world lease. Later periods remain 120 s.
    this.due =
      performance.now() +
      1000 +
      (parseInt(control.controlId.slice(0, 8), 16) % (interval - 1000));
  }

  status() {
    return { phase: this.phase, savedAt: this.currentSavedAt };
  }
  private set(next: SaveStatus) {
    if (next === this.phase) return;
    this.phase = next;
    this.notify?.();
  }
  observe(snapshot: SavedPosition) {
    this.observed = stamp(snapshot);
    if (this.phase === "saved" && this.observed !== this.confirmed)
      this.set("pending");
  }
  autosave(snapshot: SavedPosition, now: number) {
    if (now < this.due || this.queued || this.uncertain) return;
    this.metrics.autosaveDelayMs.record(now - this.due);
    this.due += interval * (1 + Math.floor((now - this.due) / interval));
    void this.checkpoint(snapshot, false, false, "autosave").catch(() => {});
  }
  get unresolved() {
    return this.uncertain;
  }
  checkpoint(
    snapshot: SavedPosition,
    mandatory = false,
    requireAuth = false,
    kind: SaveKind = "checkpoint",
  ) {
    if (this.queued >= 3 || this.uncertain) {
      this.metrics.rejected++;
      return Promise.reject(new StoreFailure("UNAVAILABLE"));
    }
    const captureStarted = performance.now();
    this.queued++;
    const operation = randomUUID();
    const state = { ...snapshot };
    const key = stamp(state);
    const enqueued = performance.now();
    this.metrics.snapshotMs.record(enqueued - captureStarted);
    this.metrics.accepted[kind]++;
    this.metrics.waiting++;
    this.metrics.peakWaiting = Math.max(
      this.metrics.peakWaiting,
      this.metrics.waiting,
    );
    this.metrics.peakPerCharacter = Math.max(
      this.metrics.peakPerCharacter,
      this.queued,
    );
    const work = this.tail
      .then(async () => {
        this.metrics.waiting--;
        this.metrics.running++;
        this.metrics.queueMs.record(performance.now() - enqueued);
        if (this.uncertain) throw new StoreFailure("UNAVAILABLE");
        if (!mandatory && key === this.confirmed) {
          this.metrics.unchanged++;
          this.set("saved");
          return;
        }
        this.set("saving");
        const revision = this.revision + 1n;
        for (let attempt = 0; ; attempt++) {
          try {
            const saved = await this.store.save(
              this.control,
              revision,
              operation,
              state,
              requireAuth,
            );
            this.revision = revision;
            this.confirmed = key;
            this.currentSavedAt = saved.getTime();
            this.metrics.confirmed++;
            this.metrics.confirmMs.record(performance.now() - enqueued);
            this.set(this.observed === key ? "saved" : "pending");
            return;
          } catch (error) {
            if (error instanceof StoreFailure || attempt >= 1) {
              if (!(error instanceof StoreFailure) || error.code === "STALE")
                this.uncertain = true;
              this.set("failed");
              throw error;
            }
            this.metrics.retries++;
            await pause(60);
          }
        }
      })
      .catch((error: unknown) => {
        this.metrics.failed++;
        throw error;
      })
      .finally(() => {
        this.queued--;
        this.metrics.running--;
      });
    this.tail = work.catch(() => {});
    return work;
  }
}
