import { describe, expect, it } from "vitest";
import {
  recoverInput,
  worldTickPlan,
  type ReceivedInput,
} from "../../apps/server/src/world-timing.js";

const input = (
  receivedAt: number,
  direction: "east" | "west" | null,
  run = false,
): ReceivedInput => ({
  receivedAt,
  command: {
    v: 1,
    type: "move",
    map: "eldoria-starter-town",
    seq: 2,
    direction,
    run,
  },
});

describe("D04-CLOSE authoritative tick intervals", () => {
  it("keeps nominal deadlines and recovers three fixed steps after a 160 ms delay", () => {
    expect(worldTickPlan(50, 50)).toEqual({
      first: 50,
      next: 100,
      recovered: 0,
      skipped: 0,
    });
    expect(worldTickPlan(50, 210)).toEqual({
      first: 50,
      next: 250,
      recovered: 3,
      skipped: 0,
    });
  });

  it("discards the oldest slots after a long pause without carrying debt", () => {
    expect(worldTickPlan(50, 800)).toEqual({
      first: 650,
      next: 850,
      recovered: 3,
      skipped: 12,
    });
    expect(worldTickPlan(850, 850).recovered).toBe(0);
  });

  it("recovers only a prior, fresh and continuing direction", () => {
    const old = input(49, "east");
    expect(recoverInput(old, input(160, "east"), 50, 160)).toEqual(old.command);
    expect(
      recoverInput(undefined, input(160, "east"), 50, 160),
    ).toBeUndefined();
    expect(recoverInput(input(51, "east"), undefined, 50, 160)).toBeUndefined();
    expect(recoverInput(old, input(160, null), 50, 160)).toBeUndefined();
    expect(recoverInput(old, input(160, "west"), 50, 160)).toBeUndefined();
    expect(
      recoverInput(old, input(160, "east", true), 50, 160),
    ).toBeUndefined();
    expect(recoverInput(old, undefined, 200, 300)).toBeUndefined();
  });
});
