import {
  lazy,
  StrictMode,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { projectVersion } from "@tecmon/protocol";
import { checkStatus, type Connection } from "./status.js";
import type {
  EngineState,
  Renderer,
  RendererPreference,
} from "./game/bridge.js";
import "./style.css";
import type { JourneyMemory } from "./journey.js";
import {
  GraphicsProfileSetting,
  readGraphicsProfile,
  saveGraphicsProfile,
  type GraphicsProfile,
} from "./game/graphics-profile.js";

const Journey = lazy(() => import("./journey.js"));
const AccountJourney = lazy(() => import("./account-journey.js"));
const legacy = document.documentElement.dataset.stage === "d01";
const localDiagnostic =
  new URLSearchParams(location.search).get("diagnostico") === "d02";

const labels: Record<Connection, string> = {
  unchecked: "Servidor ainda não consultado",
  connecting: "Consultando servidor local",
  available: "Servidor local disponível",
  unavailable: "Servidor local indisponível",
  incompatible: "Protocolo do servidor incompatível",
  error: "Falha na comunicação com o servidor",
};

function Dialog({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="dialog-title"
      onCancel={close}
      className="panel"
    >
      <h2 id="dialog-title">{title}</h2>
      {children}
      <button className="button secondary" onClick={close} autoFocus>
        Fechar
      </button>
    </dialog>
  );
}

function Graphics({
  preference,
  reduced,
  reportRenderer,
  back,
}: {
  preference: RendererPreference;
  reduced: boolean;
  reportRenderer: (renderer: Renderer) => void;
  back: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<EngineState>({ phase: "loading" });
  const [attempt, retry] = useState(0);

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const controller = new AbortController();
    const { signal } = controller;
    setState({ phase: "loading" });
    void import("./game/bootstrap.js")
      .then(({ bootGame }) =>
        signal.aborted
          ? undefined
          : bootGame({
              host: parent,
              preference,
              reducedMotion: reduced,
              signal,
              update: (next) => {
                if (signal.aborted) return;
                setState(next);
                if (next.phase === "ready") reportRenderer(next.renderer);
              },
            }),
      )
      .catch(() => {
        if (!signal.aborted)
          setState({ phase: "error", reason: "initialization" });
      });
    return () => controller.abort();
  }, [attempt, preference, reduced, reportRenderer]);

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <section className="graphics panel" aria-labelledby="graphics-title">
      <header className="graphics-header">
        <div>
          <h2 id="graphics-title" ref={heading} tabIndex={-1}>
            Cena técnica
          </h2>
          {state.phase === "ready" && (
            <p role="status">
              Renderizador: <strong>{state.renderer}</strong>
              {state.fallback ? " (fallback)" : ""}
            </p>
          )}
        </div>
        <button className="button secondary" onClick={back}>
          Voltar ao menu
        </button>
      </header>
      <div className="display">
        <div
          className="canvas-host"
          ref={host}
          hidden={state.phase !== "ready"}
          data-testid="canvas-host"
        />
        {state.phase === "loading" && (
          <div className="feedback">
            <p role="status">Carregando cena técnica…</p>
            <progress
              aria-label="Carregamento da cena"
              max={1}
              value={state.progress}
            />
          </div>
        )}
        {state.phase === "error" && (
          <div className="feedback">
            <p role="alert">
              {state.reason === "context"
                ? "O contexto WebGL foi perdido."
                : state.reason === "asset"
                  ? "A arte da cena não foi carregada."
                  : "A cena gráfica não pôde ser iniciada."}
            </p>
            <button
              className="button primary"
              onClick={() => retry((value) => value + 1)}
            >
              Tentar novamente
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function App() {
  const [screen, setScreen] = useState<
    "home" | "graphics" | "journey" | "account"
  >("home");
  const [localJourney, setLocalJourney] = useState(localDiagnostic);
  const journeyMemory = useRef<JourneyMemory | undefined>(undefined);
  const [dialog, setDialog] = useState<"settings" | "about">();
  const [preference, setPreference] = useState<RendererPreference>("auto");
  const [profile, setProfile] = useState(readGraphicsProfile);
  const [reduced, setReduced] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [lastRenderer, setRenderer] = useState<Renderer>();
  const [connection, setConnection] = useState<Connection>("unchecked");
  const [request, setRequest] = useState(0);
  const start = useRef<HTMLButtonElement>(null);
  const dialogTrigger = useRef<HTMLButtonElement | null>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    setConnection("connecting");
    void checkStatus(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setConnection(next);
      })
      .catch(() => {
        if (!controller.signal.aborted) setConnection("error");
      });
    return () => controller.abort();
  }, [request]);

  useEffect(() => {
    if (screen === "home" && restoreFocus.current) {
      start.current?.focus();
      restoreFocus.current = false;
    }
  }, [screen]);

  function closeDialog() {
    setDialog(undefined);
    requestAnimationFrame(() => dialogTrigger.current?.focus());
  }

  function home() {
    restoreFocus.current = true;
    setScreen("home");
  }

  function changeProfile(next: GraphicsProfile) {
    setProfile(next);
    saveGraphicsProfile(next);
  }

  return (
    <div className="shell" data-reduced={reduced}>
      <header className="top">
        <div className="brand">
          <span aria-hidden="true" className="sigil" /> Tecmon
        </div>
        <span className="version">
          Pré-alpha {legacy ? "D01" : localJourney ? "D02" : "D04"}{" "}
          <span>
            {legacy ? projectVersion : localJourney ? "0.2.0-d02" : "0.4.0-d04"}
          </span>
        </span>
      </header>
      <main>
        {screen === "home" ? (
          <section className="hero" aria-labelledby="game-title">
            <div className="hero-copy">
              <h1 id="game-title">TECMON</h1>
              <p>Sua jornada. Sua facção. Sua lenda.</p>
              <div className="actions">
                <button
                  className="button primary"
                  ref={start}
                  onClick={() => {
                    setLocalJourney(localDiagnostic);
                    setScreen(legacy ? "graphics" : "journey");
                  }}
                >
                  {" "}
                  <span aria-hidden="true">▶</span> Iniciar
                </button>
                {!legacy && !localDiagnostic && (
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => {
                      setLocalJourney(false);
                      setScreen("account");
                    }}
                  >
                    Minha conta
                  </button>
                )}
                <button
                  className="button secondary"
                  onClick={(event) => {
                    dialogTrigger.current = event.currentTarget;
                    setDialog("settings");
                  }}
                >
                  Configurações
                </button>
                <button
                  className="button secondary"
                  onClick={(event) => {
                    dialogTrigger.current = event.currentTarget;
                    setDialog("about");
                  }}
                >
                  Créditos
                </button>
                {!legacy && (
                  <button
                    className="button secondary"
                    onClick={() => setScreen("graphics")}
                  >
                    Diagnóstico gráfico
                  </button>
                )}
                {!legacy && !localDiagnostic && (
                  <button
                    className="button secondary"
                    onClick={() => {
                      setLocalJourney(true);
                      setScreen("journey");
                    }}
                  >
                    Exploração local de diagnóstico
                  </button>
                )}
              </div>
            </div>
          </section>
        ) : screen === "graphics" ? (
          <Graphics
            preference={preference}
            reduced={reduced}
            reportRenderer={setRenderer}
            back={home}
          />
        ) : screen === "account" ? (
          <Suspense fallback={<p role="status">Carregando conta…</p>}>
            <AccountJourney
              back={home}
              preference={preference}
              reduced={reduced}
              profile={profile}
              changeProfile={changeProfile}
            />
          </Suspense>
        ) : (
          <Suspense fallback={<p role="status">Carregando personalização…</p>}>
            <Journey
              memory={journeyMemory}
              online={!localJourney}
              preference={preference}
              reduced={reduced}
              profile={profile}
              changeProfile={changeProfile}
              back={home}
            />
          </Suspense>
        )}
        <section className="connection panel" aria-label="Conexão local">
          <div className="connection-message">
            <span
              aria-hidden="true"
              className="indicator"
              data-state={connection}
            />
            <span role="status">{labels[connection]}</span>
          </div>
          <button
            className="button quiet"
            disabled={connection === "connecting"}
            onClick={() => setRequest((value) => value + 1)}
          >
            Verificar conexão
          </button>
        </section>
      </main>
      <footer>© Tecmon. Direitos reservados.</footer>

      {dialog === "settings" && (
        <Dialog title="Configurações" close={closeDialog}>
          <label className="control">
            <input
              type="checkbox"
              checked={reduced}
              onChange={(event) => setReduced(event.currentTarget.checked)}
            />{" "}
            Reduzir animações
          </label>
          <label className="control">
            Renderizador
            <select
              value={preference}
              onChange={(event) =>
                setPreference(
                  event.currentTarget.value === "canvas" ? "canvas" : "auto",
                )
              }
            >
              <option value="auto">Automático (WebGL prioritário)</option>
              <option value="canvas">Canvas (diagnóstico)</option>
            </select>
          </label>
          <p>Último renderizador: {lastRenderer ?? "Ainda não inicializado"}</p>
          {!legacy && (
            <GraphicsProfileSetting profile={profile} change={changeProfile} />
          )}
        </Dialog>
      )}
      {dialog === "about" && (
        <Dialog title="Créditos" close={closeDialog}>
          <p>
            <strong>Tecmon</strong> · Pré-alpha {legacy ? "D01" : "D02"}
          </p>
          <p>Direitos reservados. Arte original desta versão.</p>
          <p>
            React, Phaser, Vite, Fastify e Colyseus conservam suas licenças de
            terceiros.
          </p>
        </Dialog>
      )}
    </div>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Contêiner da aplicação ausente.");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
