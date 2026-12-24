import { useEffect, useRef } from "react";
import type { RoomState } from "../hooks/useGameState";
import type { TranslateFunction } from "../i18n";
import { usePlayOnce } from "./RoundCards";
import { PlayerToken, getPlayerColor } from "./ui";

/** Final standings: a podium for the top three, confetti the first time */
export function WinnerPodium({
  roomState,
  t,
}: {
  roomState: RoomState;
  t: TranslateFunction;
}) {
  const players = roomState.players;
  const sorted = [...players].sort((a, b) => b.score - a.score);
  // Equal scores share a place
  const scores = [...new Set(sorted.map((p) => p.score))];
  const place = (score: number) => scores.indexOf(score) + 1;
  const winners = sorted.filter((p) => place(p.score) === 1);

  const podium = [1, 2, 3]
    .map((n) => ({ n, players: sorted.filter((p) => place(p.score) === n) }))
    .filter((step) => step.players.length > 0);
  // Second on one side of the winner, third on the other
  const steps = [podium[1], podium[0], podium[2]].filter(Boolean);
  const rest = sorted.filter((p) => place(p.score) > 3);

  const celebrate = usePlayOnce(`game-end-${roomState.currentRound}`);

  return (
    <div className="winner-podium">
      {celebrate && <Confetti />}
      <h3 className="winner-podium-title">
        {winners.length > 1
          ? t("gameEnd.tie", { names: winners.map((p) => p.name).join(" & ") })
          : t("gameEnd.wins", { name: winners[0]?.name ?? "" })}
      </h3>

      <div className="podium" dir="ltr">
        {steps.map((step) => (
          <div key={step.n} className={`podium-step place-${step.n}`}>
            <div className="podium-players">
              {step.n === 1 && <span className="podium-crown">👑</span>}
              {step.players.map((p) => (
                <div key={p.id} className="podium-player">
                  <PlayerToken
                    imageUrl={p.tokenImage}
                    playerColor={getPlayerColor(players.indexOf(p))}
                    playerName={p.name}
                    size="small"
                  />
                  <span className="podium-name" dir="auto">
                    {p.name}
                  </span>
                </div>
              ))}
            </div>
            <div className="podium-block">
              <b>{step.n}</b>
              <span dir="auto">
                {t("gameEnd.points", { score: step.players[0].score })}
              </span>
            </div>
          </div>
        ))}
      </div>

      {rest.length > 0 && (
        <ol className="podium-rest">
          {rest.map((p) => (
            <li key={p.id}>
              <span>{place(p.score)}.</span>
              <strong>{p.name}</strong>
              <span>{t("gameEnd.points", { score: p.score })}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const COLORS = ["#ffd54a", "#a78bfa", "#5fe39a", "#ff6b9a", "#4fc3f7", "#ffffff"];

/** Light canvas confetti, about four seconds, nothing for reduced motion */
function Confetti() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => {
      canvas.width = window.innerWidth * dpr;
      canvas.height = window.innerHeight * dpr;
    };
    resize();
    window.addEventListener("resize", resize);

    const W = () => canvas.width;
    const H = () => canvas.height;
    const pieces = Array.from({ length: 160 }, (_, i) => {
      const fromLeft = i % 2 === 0;
      return {
        x: fromLeft ? 0 : W(),
        y: H() * 0.7,
        vx: (fromLeft ? 1 : -1) * (4 + Math.random() * 9) * dpr,
        vy: -(10 + Math.random() * 12) * dpr,
        size: (6 + Math.random() * 6) * dpr,
        color: COLORS[i % COLORS.length],
        angle: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * 0.3,
        delay: Math.random() * 25,
      };
    });

    let frame = 0;
    let raf = 0;
    const tick = () => {
      frame++;
      ctx.clearRect(0, 0, W(), H());
      for (const p of pieces) {
        if (frame < p.delay) continue;
        p.vy += 0.35 * dpr;
        p.vx *= 0.985;
        p.x += p.vx;
        p.y += p.vy;
        p.angle += p.spin;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        ctx.restore();
      }
      if (frame < 260) raf = requestAnimationFrame(tick);
      else ctx.clearRect(0, 0, W(), H());
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={ref} className="confetti-canvas" aria-hidden />;
}
