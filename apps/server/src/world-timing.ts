import { worldStep, type WorldInput } from "@tecmon/world-engine/realtime";

export const worldStepMs = worldStep * 1000;
export const maxWorldSteps = 4;
// Include one frame for input arrival before the oldest retained step.
const maxInputAgeMs = (maxWorldSteps + 1) * worldStepMs;

export type ReceivedInput = { command: WorldInput; receivedAt: number };

export function worldTickPlan(planned: number, now: number) {
  const due = 1 + Math.floor(Math.max(0, now - planned) / worldStepMs);
  const recovered = Math.min(due - 1, maxWorldSteps - 1);
  const skipped = due - 1 - recovered;
  return {
    recovered,
    skipped,
    first: planned + skipped * worldStepMs,
    next: planned + due * worldStepMs,
  };
}

export function recoverInput(
  previous: ReceivedInput | undefined,
  latest: ReceivedInput | undefined,
  at: number,
  now: number,
) {
  if (
    !previous?.command.direction ||
    previous.receivedAt > at ||
    now - previous.receivedAt > maxInputAgeMs ||
    (latest &&
      (latest.command.direction !== previous.command.direction ||
        latest.command.run !== previous.command.run))
  )
    return undefined;
  return previous.command;
}
