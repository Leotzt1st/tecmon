import {
  asRecord,
  isStatusResponse,
  protocolVersion,
  type StatusRequest,
} from "@tecmon/protocol";

export type Connection =
  | "unchecked"
  | "connecting"
  | "available"
  | "unavailable"
  | "incompatible"
  | "error";

export async function checkStatus(
  signal: AbortSignal,
  timeoutMs = 3000,
): Promise<Connection> {
  const request: StatusRequest = {
    type: "status.request",
    version: protocolVersion,
    requestId: crypto.randomUUID(),
    payload: {},
  };
  const query = new URLSearchParams({
    requestId: request.requestId,
    version: String(request.version),
  });
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch("/api/v1/status?" + query, {
      signal: AbortSignal.any([signal, timeout]),
      cache: "no-store",
    });
    if ([502, 504].includes(response.status)) return "unavailable";
    if (!response.headers.get("content-type")?.includes("application/json")) {
      return response.status === 503 || response.status === 500
        ? "unavailable"
        : "error";
    }
    const body: unknown = await response.json();
    const message = asRecord(body);
    if (
      message?.requestId === request.requestId &&
      ((response.status === 409 &&
        message.type === "protocol.error" &&
        asRecord(message.payload)?.code === "VERSION_MISMATCH") ||
        (message.type === "status.response" &&
          typeof message.version === "number" &&
          message.version !== protocolVersion))
    )
      return "incompatible";
    if (!isStatusResponse(body, request.requestId)) return "error";
    if (response.status === 503 && !body.payload.available)
      return "unavailable";
    return response.ok && body.payload.available ? "available" : "error";
  } catch (error) {
    if (signal.aborted) throw error;
    return error instanceof SyntaxError || timeout.aborted
      ? "error"
      : "unavailable";
  }
}
