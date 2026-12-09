import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
} from "react";
import {
  defaultAppearance,
  paintTrainer,
  type Appearance,
} from "./game/world/appearance.js";
import { createSession } from "./game/world/session.js";
import {
  WorldConnection,
  worldErrors,
  type ConnectionView,
} from "./game/world/network.js";
import { Customization, Exploration, type JourneyMemory } from "./journey.js";

type Account = { username: string; expiresAt: string };
type SessionRow = {
  id: string;
  current: boolean;
  createdAt: string;
  expiresAt: string;
};
type Character = {
  id: string;
  slot: number;
  name: string;
  appearance: Appearance;
  revision: string;
  map: string;
  savedAt: string;
  controlled: boolean;
};
type Props = Pick<
  ComponentProps<typeof Exploration>,
  "preference" | "reduced" | "profile" | "changeProfile"
> & { back: () => void };
type Edit = { slot: number; character?: Character };
const mapLabels: Record<string, string> = {
  "eldoria-starter-town": "Vila de Alvorada",
  "eldoria-route-01": "Trilha do Vale",
  "eldoria-route-02": "Trilha das Lanternas",
  "starter-home": "Casa inicial",
  "recovery-center": "Centro de recuperação",
  workshop: "Oficina",
};
const labels: Record<string, string> = {
  ...worldErrors,
  AUTH: "Credenciais inválidas ou sessão encerrada.",
  INVALID: "Confira os dados preenchidos.",
  PAYLOAD_TOO_LARGE: "A solicitação excede o tamanho permitido.",
  RATE: "Aguarde antes de tentar novamente.",
  TAKEN: "Esse nome de usuário está indisponível.",
  SESSIONS_FULL: "Limite de sessões da conta atingido.",
  SLOT_USED: "Essa vaga já foi preenchida. Atualize a lista.",
  STALE: "O treinador mudou em outra sessão. Selecione a vaga novamente.",
  UNAVAILABLE:
    "Contas temporariamente indisponíveis. A exploração como convidado continua disponível.",
};

class ApiError extends Error {
  constructor(readonly code: string) {
    super(labels[code] ?? labels.UNAVAILABLE);
  }
}
async function api<T>(
  route: string,
  method = "GET",
  payload?: object,
  signal?: AbortSignal,
  revision?: string,
): Promise<T> {
  const response = await fetch("/api/v1/" + route, {
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
      : AbortSignal.timeout(8000),
    method,
    headers:
      method === "GET"
        ? undefined
        : {
            "content-type": "application/json",
            "x-tecmon-request": "1",
            ...(revision === undefined
              ? {}
              : { "if-match": '"' + revision + '"' }),
          },
    body: method === "GET" ? undefined : JSON.stringify(payload ?? {}),
  });
  const data = await response.json();
  if (!response.ok) throw new ApiError(data.code ?? "UNAVAILABLE");
  return data as T;
}
const message = (failure: unknown) =>
  failure instanceof ApiError ? failure.message : labels.UNAVAILABLE;
const timeLabel = (value: string) =>
  new Date(value).toLocaleString("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
  });

function Sprite({ appearance }: { appearance: Appearance }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = ref.current?.getContext("2d");
    if (context) {
      context.clearRect(0, 0, 32, 32);
      paintTrainer(context, appearance, "south");
    }
  }, [appearance]);
  return (
    <canvas
      className="account-sprite"
      width={32}
      height={32}
      aria-hidden="true"
      ref={ref}
    />
  );
}

export default function AccountJourney({ back, ...settings }: Props) {
  const [account, setAccount] = useState<Account>();
  const [characters, setCharacters] = useState<Character[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [edit, setEdit] = useState<Edit>();
  const [playing, setPlaying] = useState<{
    choice: JourneyMemory;
    network: WorldConnection;
  }>();
  const [view, setView] = useState<ConnectionView>();
  const active = useRef<WorldConnection>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const working = useRef(false);

  async function refresh(signal?: AbortSignal) {
    try {
      const next = await api<Account>("auth/session", "GET", undefined, signal);
      const [list, current] = await Promise.all([
        api<{ characters: Character[] }>(
          "characters",
          "GET",
          undefined,
          signal,
        ),
        api<{ sessions: SessionRow[] }>(
          "auth/sessions",
          "GET",
          undefined,
          signal,
        ),
      ]);
      if (!signal?.aborted) {
        setAccount(next);
        setCharacters(list.characters);
        setSessions(current.sessions);
      }
    } catch (cause) {
      if (signal?.aborted) return;
      setAccount(undefined);
      setCharacters([]);
      setSessions([]);
      if (!(cause instanceof ApiError && cause.code === "AUTH"))
        setNotice(message(cause));
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => {
      controller.abort();
      active.current?.close();
    };
  }, []);
  useEffect(() => {
    heading.current?.focus();
  }, [account, mode, loading, edit, playing]);
  useEffect(() => {
    if (notice) alert.current?.focus();
  }, [notice]);

  async function run(task: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setNotice("");
    try {
      await task();
    } catch (cause) {
      setNotice(message(cause));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get("password") ?? "");
    if (mode === "register" && password !== fields.get("confirmation")) {
      setNotice("A confirmação precisa corresponder à senha.");
      return;
    }
    void run(async () => {
      await api("auth/" + mode, "POST", {
        username: fields.get("username"),
        password,
      });
      form.reset();
      await refresh();
    });
  }
  function confirmAppearance(appearance: Appearance, name: string) {
    if (!edit) return;
    void run(async () => {
      if (edit.character) {
        const { hair, hairColor, outfit, outfitColor } = appearance;
        try {
          await api(
            "characters/" + edit.character.id + "/appearance",
            "PATCH",
            {
              hair,
              hairColor,
              outfit,
              outfitColor,
            },
            undefined,
            edit.character.revision,
          );
        } catch (error) {
          if (error instanceof ApiError && error.code === "STALE") {
            setEdit(undefined);
            await refresh();
          }
          throw error;
        }
      } else {
        await api("characters", "POST", { slot: edit.slot, name, appearance });
      }
      setEdit(undefined);
      await refresh();
    });
  }
  function play(character: Character) {
    void run(async () => {
      const network = new WorldConnection((next) => {
        if (active.current === network) setView(next);
      });
      active.current = network;
      setView(undefined);
      try {
        await network.connectCharacter(character.id);
        if (active.current === network) {
          setPlaying({
            choice: {
              appearance: character.appearance,
              session: createSession(),
            },
            network,
          });
        }
      } catch (cause) {
        if (active.current !== network) return;
        network.close();
        active.current = undefined;
        await refresh();
        setNotice(
          cause instanceof Error &&
            Object.values(worldErrors).includes(cause.message)
            ? cause.message
            : labels.UNAVAILABLE,
        );
      }
    });
  }
  function returnFromWorld(expired = false) {
    const network = active.current;
    active.current = undefined;
    void (async () => {
      if (expired) setNotice("Sessão da conta encerrada. Entre novamente.");
      setBusy(true);
      try {
        await network?.leave();
      } catch {
        if (!expired)
          setNotice("Não foi possível confirmar o encerramento da exploração.");
      }
      setPlaying(undefined);
      await refresh();
      setBusy(false);
    })();
  }
  useEffect(() => {
    if (playing && view?.authEnded && active.current) returnFromWorld(true);
  }, [view?.authEnded, playing]);

  if (playing)
    return (
      <Exploration
        {...settings}
        choice={playing.choice}
        view={view}
        network={playing.network}
        back={() => {
          if (!busy && active.current) returnFromWorld();
        }}
      />
    );
  if (edit)
    return (
      <Customization
        initial={edit.character?.appearance ?? defaultAppearance}
        online
        permanent
        cosmeticOnly={!!edit.character}
        connecting={busy}
        confirm={confirmAppearance}
        connectionError={notice}
        back={() => setEdit(undefined)}
      />
    );
  return (
    <section className="panel account-panel" aria-labelledby="account-title">
      <header className="graphics-header">
        <h2 id="account-title" ref={heading} tabIndex={-1}>
          {account
            ? "Seus treinadores"
            : mode === "login"
              ? "Entrar na conta"
              : "Criar conta"}
        </h2>
        <button
          type="button"
          className="button secondary"
          onClick={back}
          disabled={busy}
        >
          Voltar ao menu
        </button>
      </header>
      {notice && (
        <p role="alert" ref={alert} tabIndex={-1}>
          {notice}
        </p>
      )}
      {loading && <p role="status">Consultando conta…</p>}
      {!loading && !account && (
        <>
          <form className="account-form" onSubmit={authenticate} key={mode}>
            <label className="control">
              Nome de usuário
              <input
                name="username"
                autoComplete="username"
                required
                minLength={3}
                maxLength={24}
                pattern="[A-Za-z0-9_]{3,24}"
              />
            </label>
            <label className="control">
              Senha
              <input
                name="password"
                type="password"
                autoComplete={
                  mode === "login" ? "current-password" : "new-password"
                }
                required
                maxLength={256}
                minLength={15}
              />
            </label>
            {mode === "register" && (
              <label className="control">
                Confirmar senha
                <input
                  name="confirmation"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={15}
                  maxLength={256}
                />
              </label>
            )}
            {mode === "register" && (
              <p>
                Use uma senha com 15 a 128 caracteres. Frases com espaços são
                aceitas.
              </p>
            )}
            <div className="actions">
              <button className="button primary" type="submit" disabled={busy}>
                {mode === "login" ? "Entrar" : "Cadastrar"}
              </button>
              <button
                className="button secondary"
                type="button"
                disabled={busy}
                onClick={() => {
                  setNotice("");
                  setMode(mode === "login" ? "register" : "login");
                }}
              >
                {mode === "login" ? "Criar conta" : "Tenho uma conta"}
              </button>
            </div>
          </form>
          <p>Recuperação por e-mail ainda indisponível.</p>
        </>
      )}
      {account && (
        <>
          <p>
            Conta <strong>{account.username}</strong>
          </p>
          <div className="account-slots">
            {[1, 2, 3].map((slot) => {
              const character = characters.find((item) => item.slot === slot);
              return (
                <section
                  className="account-slot"
                  aria-label={"Vaga " + slot}
                  key={slot}
                >
                  <h3>{character?.name ?? "Vaga " + slot + " livre"}</h3>
                  {character ? (
                    <>
                      <Sprite appearance={character.appearance} />
                      <p>{mapLabels[character.map] ?? "Localização salva"}</p>
                      <p>Salvo em {timeLabel(character.savedAt)}</p>
                      {character.controlled && <p>Em exploração</p>}
                      <div className="actions">
                        <button
                          className="button primary"
                          type="button"
                          onClick={() => play(character)}
                          disabled={busy || character.controlled}
                        >
                          Jogar
                        </button>
                        <button
                          className="button secondary"
                          type="button"
                          onClick={() => setEdit({ slot, character })}
                          disabled={busy || character.controlled}
                        >
                          Editar aparência
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      className="button secondary"
                      type="button"
                      onClick={() => setEdit({ slot })}
                      disabled={busy}
                    >
                      Criar treinador
                    </button>
                  )}
                </section>
              );
            })}
          </div>
          <details>
            <summary>Sessões da conta</summary>
            <ul>
              {sessions.map((session) => (
                <li key={session.id}>
                  {session.current ? "Sessão atual" : "Outra sessão"} · começou{" "}
                  {timeLabel(session.createdAt)} · expira{" "}
                  {timeLabel(session.expiresAt)}
                  {!session.current && (
                    <button
                      className="button quiet"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const result = await api<{ saved: boolean }>(
                            "auth/sessions/revoke",
                            "POST",
                            { id: session.id },
                          );
                          await refresh();
                          if (!result.saved)
                            setNotice(
                              "Sessão encerrada. Um salvamento final ficou sem confirmação.",
                            );
                        })
                      }
                    >
                      Encerrar sessão
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <button
              className="button secondary"
              type="button"
              disabled={busy || sessions.length < 2}
              onClick={() =>
                void run(async () => {
                  const result = await api<{ saved: boolean }>(
                    "auth/sessions/revoke-others",
                    "POST",
                  );
                  await refresh();
                  if (!result.saved)
                    setNotice(
                      "Sessões encerradas. Um salvamento final ficou sem confirmação.",
                    );
                })
              }
            >
              Encerrar as demais
            </button>
          </details>
          <div className="actions">
            <button
              className="button secondary"
              type="button"
              disabled={busy}
              onClick={() => void run(() => refresh())}
            >
              Atualizar lista
            </button>
            <button
              className="button secondary"
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await api<{ saved: boolean | null }>(
                    "auth/logout",
                    "POST",
                  );
                  setMode("login");
                  await refresh();
                  if (!result.saved)
                    setNotice(
                      "Sessão encerrada. Um salvamento final ficou sem confirmação.",
                    );
                })
              }
            >
              Sair da conta
            </button>
          </div>
        </>
      )}
    </section>
  );
}
