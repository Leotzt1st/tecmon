export const protocolVersion = 1;
export const projectVersion = "0.1.0-d01";
export const technicalRoom = "d01_technical";

type Envelope<Type extends string, Payload> = {
  version: typeof protocolVersion;
  requestId: string;
  type: Type;
  payload: Payload;
};
export type StatusRequest = Envelope<"status.request", Record<string, never>>;
export type StatusResponse = Envelope<
  "status.response",
  {
    project: "TECMON";
    projectVersion: string;
    available: boolean;
  }
>;
export type HealthResponse = Envelope<
  "health.live" | "health.ready",
  { ok: boolean }
>;
export type TechnicalPing = Envelope<"technical.ping", { nonce: string }>;
export type TechnicalPong = Envelope<"technical.pong", { nonce: string }>;
export type ErrorCode =
  | "INVALID_MESSAGE"
  | "VERSION_MISMATCH"
  | "UNKNOWN_TYPE"
  | "NOT_FOUND"
  | "INTERNAL_ERROR";
export type ProtocolError = Envelope<"protocol.error", { code: ErrorCode }>;

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function isRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

export function envelope<Type extends string, Payload>(
  type: Type,
  requestId: string,
  payload: Payload,
): Envelope<Type, Payload> {
  return { type, version: protocolVersion, requestId, payload };
}

export function protocolError(
  requestId: string,
  code: ErrorCode,
): ProtocolError {
  return envelope("protocol.error", requestId, { code });
}

export function parsePing(value: unknown): TechnicalPing | ProtocolError {
  const input = asRecord(value);
  if (!input || !isRequestId(input.requestId))
    return protocolError("invalid", "INVALID_MESSAGE");
  const { requestId } = input;
  if (input.version !== protocolVersion)
    return protocolError(requestId, "VERSION_MISMATCH");
  if (input.type !== "technical.ping")
    return protocolError(requestId, "UNKNOWN_TYPE");
  const payload = asRecord(input.payload);
  if (
    Object.keys(input).length !== 4 ||
    !payload ||
    Object.keys(payload).length !== 1 ||
    typeof payload.nonce !== "string" ||
    !/^[a-z0-9]{1,32}$/.test(payload.nonce)
  )
    return protocolError(requestId, "INVALID_MESSAGE");
  return envelope("technical.ping", requestId, { nonce: payload.nonce });
}

export function isStatusResponse(
  value: unknown,
  id: string,
): value is StatusResponse {
  const message = asRecord(value);
  const payload = asRecord(message?.payload);
  return (
    message?.version === protocolVersion &&
    message.requestId === id &&
    message.type === "status.response" &&
    payload?.project === "TECMON" &&
    typeof payload.projectVersion === "string" &&
    typeof payload.available === "boolean"
  );
}
