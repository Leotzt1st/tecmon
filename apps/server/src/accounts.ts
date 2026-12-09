import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { asRecord } from "@tecmon/protocol";
import {
  parseAppearance,
  defaultAppearance,
} from "@tecmon/world-engine/appearance";
import { startingMap } from "@tecmon/world-engine/map";
import {
  cookieSeconds,
  StoreFailure,
  type AuthSession,
  type Character,
  type CharacterStore,
} from "./database.js";
import { hashPassword, validPassword, verifyPassword } from "./passwords.js";
import type { createWorld } from "./world.js";
import { Timing } from "./timing.js";

const cookieName = "tecmon_d04";
const csrfHeader = "x-tecmon-request";
const usernameRule = /^[A-Za-z0-9_]{3,24}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sessionToken = /^[A-Za-z0-9_-]{43}$/;
const cosmeticKeys = ["hair", "hairColor", "outfit", "outfitColor"] as const;
const loginWindow = 5 * 60000;

const errorStatus: Record<string, number> = {
  INVALID: 400,
  PAYLOAD_TOO_LARGE: 413,
  ORIGIN: 403,
  AUTH: 401,
  NOT_FOUND: 404,
  RATE: 429,
  TAKEN: 409,
  SESSIONS_FULL: 409,
  CHARACTER_BUSY: 409,
  SLOT_USED: 409,
  FULL: 409,
  UNAVAILABLE: 503,
  STALE: 409,
};

function failure(reply: FastifyReply, code: string) {
  return reply
    .code(errorStatus[code] ?? 503)
    .send({ code, requestId: reply.request.id });
}
const digest = (token: string) => createHash("sha256").update(token).digest();

function setCookie(reply: FastifyReply, token: string, age: number) {
  const secure = reply.request.protocol === "https" ? "; Secure" : "";
  reply.header(
    "Set-Cookie",
    cookieName +
      "=" +
      token +
      "; HttpOnly; SameSite=Strict; Path=/api/v1; Max-Age=" +
      age +
      secure,
  );
}
function getToken(request: FastifyRequest) {
  const list =
    request.headers.cookie?.split(";").map((item) => item.trim()) ?? [];
  const selected = list.filter((item) => item.startsWith(cookieName + "="));
  if (selected.length !== 1) return;
  const token = selected[0].slice(cookieName.length + 1);
  return sessionToken.test(token) ? token : undefined;
}
function exact(
  value: Record<string, unknown> | undefined,
  keys: readonly string[],
) {
  return (
    !!value &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}
function displayName(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 80 ||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
  )
    return;
  const name = value.normalize("NFKC").trim().replace(/ +/g, " ");
  if (
    [...name].length >= 3 &&
    [...name].length <= 20 &&
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _-]*$/u.test(name)
  )
    return name;
}
const isId = (value: unknown): value is string =>
  typeof value === "string" && uuid.test(value);

function characterView(character: Character) {
  return {
    id: character.id,
    slot: character.slot,
    name: character.displayName,
    appearance: parseAppearance(character.appearance) ?? defaultAppearance,
    revision: character.revision,
    map: character.map,
    savedAt: character.savedAt,
    controlled: character.controlled,
  };
}

export function registerAccounts(
  app: FastifyInstance,
  store: CharacterStore | undefined,
  origins: Set<string>,
  world: ReturnType<typeof createWorld>,
) {
  let hashing = 0;
  let deriving = 0;
  const metric = {
    requests: 0,
    admitted: 0,
    rejected: 0,
    busy: 0,
    peakAdmission: 0,
    peakDeriving: 0,
  };
  const httpTime = new Timing();
  const hashTime = new Timing();
  const verifyTime = new Timing();
  const derive = async <T>(timer: Timing, work: () => Promise<T>) => {
    deriving++;
    metric.peakDeriving = Math.max(metric.peakDeriving, deriving);
    try {
      return await timer.measure(work);
    } finally {
      deriving--;
    }
  };
  let dummy: Promise<string> | undefined;
  const attempts = new Map<string, { until: number; count: number }>();
  function failures(key: string, increment = false) {
    const now = performance.now();
    const item = attempts.get(key);
    if (item && item.until > now) {
      if (increment) item.count++;
      return item.count;
    }
    if (!increment) return 0;
    if (attempts.size >= 2048) {
      for (const [old, entry] of attempts)
        if (entry.until <= now) attempts.delete(old);
      if (attempts.size >= 2048) return 2048;
    }
    attempts.set(key, { until: now + loginWindow, count: 1 });
    return 1;
  }
  function endpoint(
    method: "GET" | "POST" | "PATCH",
    url: string,
    run: (
      req: FastifyRequest,
      reply: FastifyReply,
      db: CharacterStore,
      auth: AuthSession | undefined,
    ) => Promise<unknown>,
    publicRoute = false,
    allowInactiveSession = false,
  ) {
    app.route({
      method,
      url,
      bodyLimit: 2048,
      ...(publicRoute
        ? {
            onResponse: async (
              _request: FastifyRequest,
              reply: FastifyReply,
            ) => {
              metric.requests++;
              httpTime.record(reply.elapsedTime);
            },
          }
        : {}),
      errorHandler(error, request, reply) {
        if (error.code === "FST_ERR_CTP_BODY_TOO_LARGE")
          return failure(reply, "PAYLOAD_TOO_LARGE");
        return app.errorHandler(error, request, reply);
      },
      handler: async (request, reply) => {
        const origin = request.headers.origin;
        if (
          (origin && !origins.has(origin)) ||
          (method !== "GET" && request.headers[csrfHeader] !== "1")
        )
          return failure(reply, "ORIGIN");
        if (!store?.ready()) return failure(reply, "UNAVAILABLE");
        try {
          let auth: AuthSession | undefined;
          if (!publicRoute) {
            const token = getToken(request);
            if (token) auth = await store.authenticate(digest(token));
            if (!auth && !allowInactiveSession) return failure(reply, "AUTH");
          }
          return await run(request, reply, store, auth);
        } catch (error) {
          return failure(
            reply,
            error instanceof StoreFailure ? error.code : "UNAVAILABLE",
          );
        }
      },
    });
  }
  for (const mode of ["register", "login"] as const) {
    endpoint(
      "POST",
      "/api/v1/auth/" + mode,
      async (request, reply, db) => {
        const input = asRecord(request.body);
        if (
          !exact(input, ["username", "password"]) ||
          typeof input?.username !== "string" ||
          !usernameRule.test(input.username) ||
          !validPassword(input.password)
        )
          return failure(reply, "INVALID");
        const uname = input.username.toLowerCase();
        const userKey = "login:" + uname;
        if (
          failures("ip:" + mode + ":" + request.ip, true) > 150 ||
          hashing >= 2 ||
          (mode === "login" && failures(userKey) >= 5)
        ) {
          metric.rejected++;
          if (hashing >= 2) metric.busy++;
          return failure(reply, "RATE");
        }
        hashing++;
        metric.admitted++;
        metric.peakAdmission = Math.max(metric.peakAdmission, hashing);
        try {
          const password = input.password;
          const token = randomBytes(32).toString("base64url");
          let issued: AuthSession;
          if (mode === "register") {
            issued = await db.createAccount(
              input.username,
              await derive(hashTime, () => hashPassword(password)),
              digest(token),
            );
            reply.code(201);
          } else {
            const account = await db.findAccount(uname);
            const previous =
              account?.passwordHash ??
              (await (dummy ??= derive(hashTime, () =>
                hashPassword(randomBytes(32).toString("base64url")),
              )));
            const valid = await derive(verifyTime, () =>
              verifyPassword(password, previous),
            );
            if (!account || account.status !== "active" || !valid) {
              failures(userKey, true);
              return failure(reply, "AUTH");
            }
            attempts.delete(userKey);
            issued = await db.login(account, digest(token));
          }
          setCookie(reply, token, cookieSeconds);
          return { username: issued.username, expiresAt: issued.expiresAt };
        } finally {
          hashing--;
        }
      },
      true,
    );
  }
  endpoint(
    "GET",
    "/api/v1/auth/session",
    async (_request, _reply, _db, auth) => ({
      username: auth!.username,
      expiresAt: auth!.expiresAt,
    }),
  );
  endpoint(
    "GET",
    "/api/v1/auth/sessions",
    async (_request, _reply, db, auth) => ({
      sessions: await db.sessions(auth!),
    }),
  );
  for (const action of [
    "logout",
    "sessions/revoke",
    "sessions/revoke-others",
  ]) {
    endpoint(
      "POST",
      "/api/v1/auth/" + action,
      async (request, reply, db, auth) => {
        const input = asRecord(request.body);
        if (
          action === "sessions/revoke" &&
          (!exact(input, ["id"]) || !isId(input?.id))
        )
          return failure(reply, "INVALID");
        if (
          action !== "sessions/revoke" &&
          request.body !== undefined &&
          !exact(input, [])
        )
          return failure(reply, "INVALID");
        if (!auth && action === "logout") {
          setCookie(reply, "", 0);
          // The retry can confirm revocation, but the previous final save is unknown.
          return { ok: true, saved: null };
        }
        const id =
          action === "logout"
            ? auth!.id
            : action === "sessions/revoke"
              ? (input!.id as string)
              : null;
        const revoked = await db.revoke(auth!, id);
        if (id === auth!.id) setCookie(reply, "", 0);
        const saved = await world.revokeAuthentication(revoked);
        return { ok: true, saved };
      },
      false,
      action === "logout",
    );
  }
  endpoint("GET", "/api/v1/characters", async (_req, _reply, db, auth) => ({
    characters: (await db.listCharacters(auth!)).map(characterView),
  }));
  endpoint("POST", "/api/v1/characters", async (request, reply, db, auth) => {
    const input = asRecord(request.body);
    const name = displayName(input?.name);
    const appearance = parseAppearance(input?.appearance);
    const slot = input?.slot;
    if (
      !exact(input, ["slot", "name", "appearance"]) ||
      !name ||
      !appearance ||
      (slot !== 1 && slot !== 2 && slot !== 3)
    )
      return failure(reply, "INVALID");
    const spawn = world.initialSpawn();
    const id = await db.createCharacter(
      auth!,
      slot,
      name,
      appearance,
      startingMap,
      spawn.version,
      spawn.position,
    );
    const [character] = await db.listCharacters(auth!, id);
    return reply.code(201).send(characterView(character));
  });
  endpoint(
    "GET",
    "/api/v1/characters/:id",
    async (request, reply, db, auth) => {
      const id = asRecord(request.params)?.id;
      if (!isId(id)) return failure(reply, "INVALID");
      const [character] = await db.listCharacters(auth!, id);
      return character ? characterView(character) : failure(reply, "NOT_FOUND");
    },
  );
  endpoint(
    "PATCH",
    "/api/v1/characters/:id/appearance",
    async (request, reply, db, auth) => {
      const id = asRecord(request.params)?.id;
      const input = asRecord(request.body);
      const cosmetic =
        input && parseAppearance({ ...defaultAppearance, ...input });
      if (!isId(id) || !exact(input, cosmeticKeys) || !cosmetic)
        return failure(reply, "INVALID");
      const match = request.headers["if-match"];
      if (
        match !== undefined &&
        (typeof match !== "string" || !/^"[0-9]{1,19}"$/.test(match))
      )
        return failure(reply, "INVALID");
      const { hair, hairColor, outfit, outfitColor } = cosmetic;
      const character = await db.edit(
        auth!,
        id,
        { hair, hairColor, outfit, outfitColor },
        match?.slice(1, -1),
      );
      return characterView(character);
    },
  );
  endpoint(
    "POST",
    "/api/v1/characters/:id/world-ticket",
    async (request, reply, _db, auth) => {
      const id = asRecord(request.params)?.id;
      if (
        !isId(id) ||
        (request.body !== undefined && !exact(asRecord(request.body), []))
      )
        return failure(reply, "INVALID");
      const result = await world.joinCharacter(auth!, id);
      return "code" in result ? failure(reply, result.code!) : result;
    },
  );
  return () => ({
    ...metric,
    inAdmission: hashing,
    inDerivation: deriving,
    admissionLimit: 2,
    waiting: 0,
    httpMs: httpTime.snapshot(),
    hashMs: hashTime.snapshot(),
    verifyMs: verifyTime.snapshot(),
  });
}
