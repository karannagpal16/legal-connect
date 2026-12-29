import { useEffect, useRef, useState, type PointerEvent } from "react";
import { cutLogo, type Area } from "@/lib/cardReader";

const inside = (value: number) => Math.max(0, Math.min(1, value));

/** Shows one side of the card; the advocate drags a box around the logo. */
export function LogoPicker({ side, label, onPick }: { side: HTMLCanvasElement; label: string; onPick: (logo: string) => void }) {
  const [src, setSrc] = useState("");
  const [area, setArea] = useState<Area | null>(null);
  const [removePaper, setRemovePaper] = useState(true);
  const [error, setError] = useState("");
  const start = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { setSrc(side.toDataURL("image/jpeg", 0.85)); setArea(null); }, [side]);

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: inside((event.clientX - box.left) / box.width), y: inside((event.clientY - box.top) / box.height) };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    const now = point(event), from = start.current;
    setArea({ x: Math.min(from.x, now.x), y: Math.min(from.y, now.y), width: Math.abs(now.x - from.x), height: Math.abs(now.y - from.y) });
  };
  const big = area && area.width > 0.03 && area.height > 0.03;
  const use = (chosen: Area) => {
    try { setError(""); onPick(cutLogo(side, chosen, removePaper)); } catch (problem) { setError((problem as Error).message); }
  };

  return (
    <div className="space-y-3">
      <div
        role="img" aria-label={label}
        className="relative touch-none select-none overflow-hidden rounded-lg border border-border"
        style={{ cursor: "crosshair" }}
        onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); start.current = point(event); setArea(null); }}
        onPointerMove={move}
        onPointerUp={() => { start.current = null; }}
        onPointerCancel={() => { start.current = null; }}
      >
        {src ? <img src={src} alt="" draggable={false} className="block w-full" /> : null}
        {area ? <span className="absolute border-2 border-white outline outline-2 outline-black" style={{ left: `${area.x * 100}%`, top: `${area.y * 100}%`, width: `${area.width * 100}%`, height: `${area.height * 100}%` }} /> : null}
      </div>
      <label className="flex min-h-[44px] items-center gap-3 text-sm"><input type="checkbox" className="h-5 w-5" checked={removePaper} onChange={(event) => setRemovePaper(event.target.checked)} /> Remove the white paper behind it</label>
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={!big} onClick={() => area && use(area)} className="min-h-[44px] rounded-lg bg-primary px-5 font-bold text-primary-foreground disabled:opacity-50">Use the boxed part</button>
        <button type="button" onClick={() => use({ x: 0, y: 0, width: 1, height: 1 })} className="min-h-[44px] rounded-lg border border-border px-5 font-bold">Use the whole picture</button>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
