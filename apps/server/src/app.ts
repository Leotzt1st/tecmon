import Fastify, { LogController } from "fastify";
import {
  envelope,
  asRecord,
  isRequestId,
  projectVersion,
  protocolError,
  protocolVersion,
  type HealthResponse,
  type StatusResponse,
} from "@tecmon/protocol";

export function createApp(isReady: () => boolean, logger = false) {
  const app = Fastify({
    logger: logger
      ? {
          redact: ["req.headers.authorization", "req.headers.cookie"],
          level: "info",
        }
      : false,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 2048,
    requestTimeout: 5000,
    connectionTimeout: 5000,
  });
  if (logger) {
    app.addHook("onResponse", async (request, reply) => {
      request.log.info(
        { route: request.routeOptions.url, statusCode: reply.statusCode },
        "Resposta técnica",
      );
    });
  }
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (_request.url.length > 512)
      return reply
        .code(414)
        .send(protocolError(_request.id, "INVALID_MESSAGE"));
  });
  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send(protocolError(request.id, "NOT_FOUND")),
  );
  app.setErrorHandler((error, request, reply) => {
    request.log.error(
      {
        code:
          error instanceof Error && "code" in error ? error.code : undefined,
      },
      "Erro técnico",
    );
    return reply.code(500).send(protocolError(request.id, "INTERNAL_ERROR"));
  });
  app.get("/health/live", async (request): Promise<HealthResponse> =>
    envelope("health.live", request.id, { ok: true }),
  );
  app.get("/health/ready", async (request, reply): Promise<HealthResponse> => {
    const ok = isReady();
    reply.code(ok ? 200 : 503);
    return envelope("health.ready", request.id, { ok });
  });
  app.get("/api/v1/status", async (request, reply) => {
    const query = asRecord(request.query);
    if (!isRequestId(query?.requestId))
      return reply.code(400).send(protocolError(request.id, "INVALID_MESSAGE"));
    const { requestId } = query;
    if (query.version !== String(protocolVersion))
      return reply.code(409).send(protocolError(requestId, "VERSION_MISMATCH"));
    if (Object.keys(query).length !== 2)
      return reply.code(400).send(protocolError(requestId, "INVALID_MESSAGE"));
    const available = isReady();
    const message: StatusResponse = envelope("status.response", requestId, {
      project: "TECMON",
      projectVersion,
      available,
    });
    return reply.code(available ? 200 : 503).send(message);
  });
  return app;
}
