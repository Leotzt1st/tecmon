import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Phaser from "phaser";

function CanvasProbe({ onDestroyed }: { onDestroyed: () => void }) {
  const parent = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = parent.current;
    if (!container) throw new Error("Contêiner do diagnóstico ausente");

    const game = new Phaser.Game({
      type: Phaser.CANVAS,
      parent: container,
      width: 480,
      height: 320,
      pixelArt: true,
      audio: { noAudio: true },
      scale: { mode: Phaser.Scale.RESIZE },
      scene: {
        create(this: Phaser.Scene) {
          this.add.rectangle(48, 48, 32, 32, 0x26a269);
        },
      },
    });

    game.events.once(Phaser.Core.Events.DESTROY, onDestroyed);
    return () => game.destroy(true);
  }, [onDestroyed]);

  return (
    <div
      ref={parent}
      aria-label="Canvas de diagnóstico"
      style={{ width: "100%", height: 320 }}
    />
  );
}

function Diagnostic() {
  const [closing, setClosing] = useState(false);
  const [destroyed, setDestroyed] = useState(false);
  return (
    <>
      <h1>Diagnóstico TECMON D00</h1>
      <button disabled={closing} onClick={() => setClosing(true)}>
        Encerrar canvas
      </button>
      {closing ? (
        <p role="status">
          {destroyed ? "Canvas encerrado" : "Encerrando canvas"}
        </p>
      ) : (
        <CanvasProbe onDestroyed={markDestroyed} />
      )}
    </>
  );

  function markDestroyed() {
    setDestroyed(true);
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("Raiz do diagnóstico ausente");
createRoot(root).render(<Diagnostic />);
