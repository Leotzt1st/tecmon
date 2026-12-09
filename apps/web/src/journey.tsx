import "./world.css";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import { directions, type Direction } from "@tecmon/world-engine/map";
import type { EngineState, RendererPreference } from "./game/bridge.js";
import {
  GraphicsProfileSetting,
  type GraphicsProfile,
} from "./game/graphics-profile.js";
import {
  appearanceFields,
  defaultAppearance,
  paintTrainer,
  validatedAppearance,
  type Appearance,
} from "./game/world/appearance.js";
import {
  createSession,
  type WorldControls,
  type WorldHud,
  type WorldSession,
} from "./game/world/session.js";

export type JourneyMemory = { appearance: Appearance; session: WorldSession };
type Props = {
  preference: RendererPreference;
  reduced: boolean;
  profile: GraphicsProfile;
  changeProfile: (profile: GraphicsProfile) => void;
  memory: RefObject<JourneyMemory | undefined>;
  back: () => void;
};

const facingLabels: Record<Direction, string> = {
  south: "Sul",
  west: "Oeste",
  east: "Leste",
  north: "Norte",
};
const touchLabels: Record<Direction, string> = {
  south: "Descer",
  west: "Esquerda",
  east: "Direita",
  north: "Subir",
};

function Customization({
  initial,
  confirm,
  back,
}: {
  initial: Appearance;
  confirm: (appearance: Appearance) => void;
  back: () => void;
}) {
  const [appearance, setAppearance] = useState(() =>
    validatedAppearance(initial),
  );
  const [facing, setFacing] = useState<Direction>("south");
  const art = useRef<HTMLCanvasElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(() => {
    const ctx = art.current?.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, 32, 32);
      paintTrainer(ctx, appearance, facing);
    }
  }, [appearance, facing]);

  return (
    <section className="trainer panel" aria-labelledby="trainer-title">
      <header className="trainer-header">
        <p>Pré-alpha D02</p>
        <h2 id="trainer-title" ref={heading} tabIndex={-1}>
          Personalize seu treinador
        </h2>
      </header>
      <div className="trainer-layout">
        <div className="trainer-preview">
          <canvas
            ref={art}
            width={32}
            height={32}
            role="img"
            aria-label={`Aparência do treinador, orientação ${facingLabels[facing]}`}
          />
          <label htmlFor="facing">Orientação</label>
          <select
            id="facing"
            value={facing}
            onChange={(e) =>
              setFacing(
                directions.find((d) => d === e.currentTarget.value) ?? "south",
              )
            }
          >
            {directions.map((dir) => (
              <option value={dir} key={dir}>
                {facingLabels[dir]}
              </option>
            ))}
          </select>
        </div>
        <div className="trainer-fields">
          {appearanceFields.map(({ key, label, options }) => (
            <label key={key} htmlFor={key}>
              {label}
              <select
                id={key}
                aria-label={label}
                value={appearance[key]}
                onChange={(e) =>
                  setAppearance({
                    ...appearance,
                    [key]: Number(e.currentTarget.value),
                  })
                }
              >
                {options.map((name, index) => (
                  <option key={name} value={index}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </div>
      <div className="actions trainer-actions">
        <button
          className="button primary"
          onClick={() => confirm(validatedAppearance(appearance))}
        >
          Confirmar aparência
        </button>
        <button
          className="button secondary"
          onClick={() => setAppearance({ ...defaultAppearance })}
        >
          Restaurar padrão
        </button>
        <button className="button secondary" onClick={back}>
          Cancelar
        </button>
      </div>
    </section>
  );
}

function Exploration({
  choice,
  preference,
  reduced,
  profile,
  changeProfile,
  back,
}: {
  choice: JourneyMemory;
  preference: RendererPreference;
  reduced: boolean;
  profile: GraphicsProfile;
  changeProfile: (profile: GraphicsProfile) => void;
  back: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const controls = useRef<WorldControls | undefined>(undefined);
  const [engine, setEngine] = useState<EngineState>({ phase: "loading" });
  const [hud, setHud] = useState<WorldHud>();
  const [attempt, retry] = useState(0);
  const [pause, setPause] = useState(false);
  const paused = useRef(false);
  const activeProfile = useRef(profile);

  useEffect(() => {
    activeProfile.current = profile;
    controls.current?.setProfile(profile);
  }, [profile]);

  const openMenu = useCallback(() => {
    paused.current = true;
    controls.current?.pause(true);
    setPause(true);
  }, []);
  const resume = () => {
    paused.current = false;
    controls.current?.pause(false);
    setPause(false);
  };
  useEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(() => {
    const modal = dialog.current;
    if (pause && !modal?.open) modal?.showModal();
    else if (!pause && modal?.open) {
      modal.close();
      heading.current?.focus();
    }
  }, [pause]);

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const controller = new AbortController();
    const { signal } = controller;
    setEngine({ phase: "loading" });
    setHud(undefined);
    void import("./game/bootstrap.js")
      .then(({ bootGame }) => {
        if (signal.aborted) return;
        return bootGame({
          host: parent,
          preference,
          reducedMotion: reduced,
          signal,
          update: (state) => {
            if (!signal.aborted) setEngine(state);
          },
          world: {
            appearance: choice.appearance,
            session: choice.session,
            profile: activeProfile.current,
            menu: openMenu,
            observe: (state) => {
              if (!signal.aborted) setHud(state);
            },
            controls: (value) => {
              controls.current = value;
              value.pause(paused.current);
              value.setProfile(activeProfile.current);
            },
          },
        });
      })
      .catch(() => {
        if (!signal.aborted)
          setEngine({ phase: "error", reason: "initialization" });
      });
    return () => {
      controller.abort();
      controls.current = undefined;
    };
  }, [choice, preference, reduced, attempt, openMenu]);

  function down(event: PointerEvent<HTMLButtonElement>, direction?: Direction) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    if (direction)
      controls.current?.press("pointer-" + event.pointerId, direction);
    else controls.current?.run("pointer-" + event.pointerId);
  }
  function up(event: PointerEvent<HTMLButtonElement>) {
    controls.current?.release("pointer-" + event.pointerId);
  }

  return (
    <section
      className="graphics exploration panel"
      aria-labelledby="exploration-title"
    >
      <header className="graphics-header">
        <div>
          <h2
            id="exploration-title"
            tabIndex={-1}
            ref={heading}
            data-testid="world-map"
            data-map={hud?.mapId}
          >
            {hud?.name ?? "Exploração"}
          </h2>
          {engine.phase === "ready" && (
            <p>
              Renderizador: <strong>{engine.renderer}</strong>
              {engine.fallback ? " (fallback)" : ""}
            </p>
          )}
        </div>
        <div className="world-actions">
          {hud && (
            <span
              className="world-clock"
              aria-label="Horário e fase do mundo"
              data-testid="world-clock"
            >
              {hud.time} <span>{hud.phase}</span>
            </span>
          )}
          <button className="button secondary" onClick={openMenu}>
            Menu
          </button>
        </div>
      </header>
      <div className="display world-display">
        <div
          className="canvas-host"
          ref={host}
          hidden={engine.phase !== "ready"}
          data-testid="world-canvas"
        />
        {engine.phase === "loading" && (
          <div className="feedback">
            <p role="status">Carregando exploração…</p>
            <progress
              aria-label="Carregamento da exploração"
              max={1}
              value={engine.progress}
            />
          </div>
        )}
        {engine.phase === "error" && (
          <div className="feedback">
            <p role="alert">
              {engine.reason === "context"
                ? "O contexto WebGL foi perdido."
                : "O mundo não pôde ser carregado."}
            </p>
            <button
              className="button primary"
              onClick={() => retry((x) => x + 1)}
            >
              Tentar novamente
            </button>
          </div>
        )}
        {hud?.busy && engine.phase === "ready" && (
          <span className="world-loading" role="status">
            Carregando mapa…
          </span>
        )}
      </div>
      {engine.phase === "ready" && (
        <div className="world-hud">
          <p className="keyboard-help">
            WASD ou setas para caminhar. E ou Enter para interagir. Esc abre o
            menu.
          </p>
          <p className="running-state" data-testid="running-state">
            {hud?.canRun
              ? "Corrida disponível (Shift)"
              : "Corrida bloqueada até avançar na história"}
          </p>
          <p aria-live="polite" className="world-notice">
            {hud?.notice}
          </p>
          {hud?.notice && (
            <button
              className="button quiet world-dismiss"
              onClick={() => {
                controls.current?.dismiss();
                heading.current?.focus();
              }}
            >
              Fechar mensagem
            </button>
          )}
          <div className="touch-controls" aria-label="Controles de toque">
            <div className="dpad">
              {(["north", "west", "south", "east"] as const).map(
                (dir, index) => (
                  <button
                    type="button"
                    className={"button secondary dpad-" + dir}
                    aria-label={touchLabels[dir]}
                    key={dir}
                    onPointerDown={(event) => down(event, dir)}
                    onPointerUp={up}
                    onPointerCancel={up}
                    onLostPointerCapture={up}
                  >
                    {["↑", "←", "↓", "→"][index]}
                  </button>
                ),
              )}
            </div>
            <div className="touch-actions">
              <button
                className="button secondary"
                onClick={() => controls.current?.interact()}
              >
                Interagir
              </button>
              <button
                className="button secondary"
                aria-disabled={!hud?.canRun}
                onPointerDown={(event) => {
                  if (hud?.canRun) down(event);
                }}
                onPointerUp={up}
                onPointerCancel={up}
                onLostPointerCapture={up}
              >
                Corrida
              </button>
            </div>
          </div>
        </div>
      )}
      <dialog
        className="panel"
        ref={dialog}
        aria-labelledby="pause-title"
        onCancel={(event) => {
          event.preventDefault();
          resume();
        }}
      >
        <h2 id="pause-title">Exploração pausada</h2>
        <GraphicsProfileSetting profile={profile} change={changeProfile} />
        <div className="actions">
          <button className="button primary" onClick={resume} autoFocus>
            Continuar exploração
          </button>
          <button className="button secondary" onClick={back}>
            Sair para tela inicial
          </button>
        </div>
      </dialog>
    </section>
  );
}

export default function Journey({
  memory,
  preference,
  reduced,
  profile,
  changeProfile,
  back,
}: Props) {
  const initial = memory.current?.appearance ?? defaultAppearance;
  const [choice, choose] = useState<JourneyMemory>();
  if (choice)
    return (
      <Exploration
        choice={choice}
        preference={preference}
        reduced={reduced}
        profile={profile}
        changeProfile={changeProfile}
        back={back}
      />
    );
  return (
    <Customization
      initial={initial}
      back={back}
      confirm={(appearance) => {
        const next = {
          appearance,
          session: memory.current?.session ?? createSession(),
        };
        memory.current = next;
        choose(next);
      }}
    />
  );
}
