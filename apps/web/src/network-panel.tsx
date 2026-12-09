import { useState } from "react";
import type { ConnectionView } from "./game/world/network.js";

export function NetworkPanel({
  view,
  send,
  suspend,
  restore,
}: {
  view: ConnectionView;
  send: (text: string) => void;
  suspend: () => void;
  restore: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const [draft, setDraft] = useState("");
  const [muted, setMuted] = useState(new Set<string>());
  return (
    <section className="world-network" aria-label="Multiplayer local">
      <p role="status">
        {view.status} · {view.connected} no mapa · {view.visible} visíveis
        {view.rtt !== null && " · RTT " + view.rtt + " ms"}
      </p>
      {view.notice && <p role="alert">{view.notice}</p>}
      {view.save && (
        <p role="status" aria-label="Salvamento">
          {view.save.phase === "pending"
            ? "Alterações pendentes"
            : view.save.phase === "saving"
              ? "Salvando…"
              : view.save.phase === "failed"
                ? "Falha ao salvar"
                : "Salvo"}
          {" · Último registro " +
            new Date(view.save.savedAt).toLocaleTimeString("pt-BR", {
              hour: "2-digit",
              minute: "2-digit",
            })}
        </p>
      )}
      <button
        type="button"
        className="button secondary"
        aria-expanded={opened}
        onClick={() => {
          if (opened) restore();
          else suspend();
          setOpened(!opened);
        }}
      >
        {opened ? "Fechar chat" : "Abrir chat"}
      </button>
      {opened && (
        <>
          <ol className="world-chat-messages" aria-label="Mensagens do mapa">
            {view.messages
              .filter((message) => !muted.has(message.player))
              .map((message) => (
                <li key={message.id}>
                  <time dateTime={new Date(message.at).toISOString()}>
                    {new Date(message.at).toLocaleTimeString("pt-BR", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>{" "}
                  <strong>{message.name}</strong>
                  {" · "}
                  {message.text}{" "}
                  <button
                    type="button"
                    className="button quiet"
                    onClick={() =>
                      setMuted(
                        (previous) => new Set([...previous, message.player]),
                      )
                    }
                  >
                    Silenciar {message.name}
                  </button>
                </li>
              ))}
          </ol>
          {muted.size > 0 && (
            <button
              type="button"
              className="button quiet"
              onClick={() => setMuted(new Set())}
            >
              Limpar silenciamentos
            </button>
          )}
          <form
            className="world-chat-entry"
            onSubmit={(event) => {
              event.preventDefault();
              if (draft.trim() && view.status === "Conectado") {
                send(draft);
                setDraft("");
              }
            }}
          >
            <label className="control">
              Mensagem do mapa
              <input
                value={draft}
                maxLength={160}
                onFocus={suspend}
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="button primary"
              disabled={view.status !== "Conectado" || !draft.trim()}
            >
              Enviar
            </button>
          </form>
          <p>
            Respeite os demais jogadores. Evite compartilhar dados pessoais.
          </p>
        </>
      )}
    </section>
  );
}
