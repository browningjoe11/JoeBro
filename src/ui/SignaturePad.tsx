import { useEffect, useRef, useState } from "react";
import { Button } from "./Button";

interface Props {
  label?: string;
  /** Called with a PNG data URL after each stroke, or null when cleared. */
  onChange: (png: string | null) => void;
  disabled?: boolean;
  /** Height of the drawing box in CSS pixels. */
  height?: number;
}

/**
 * A box to draw a signature with a finger, pen or mouse (S7; M2 reuses it for onsite approvals).
 * The ink is the --paper-ink token on a paper background, so it prints and goes into PDFs cleanly.
 */
export function SignaturePad({ label = "Draw your signature", onChange, disabled, height = 180 }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [empty, setEmpty] = useState(true);

  // Match the canvas's pixels to its size on screen (sharp on phones), and start blank.
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    const width = c.clientWidth || 600;
    c.width = Math.round(width * ratio);
    c.height = Math.round(height * ratio);
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = getComputedStyle(c).getPropertyValue("--paper-ink").trim() || getComputedStyle(c).color;
  }, [height]);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function down(e: React.PointerEvent<HTMLCanvasElement>) {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drawing.current = true;
    const p = point(e);
    last.current = p;
    const ctx = e.currentTarget.getContext("2d");
    if (!ctx) return;
    ctx.beginPath();
    ctx.arc(p.x, p.y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fill();
  }
  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current || disabled) return;
    e.preventDefault();
    const ctx = e.currentTarget.getContext("2d");
    const p = point(e);
    if (ctx && last.current) {
      ctx.beginPath();
      ctx.moveTo(last.current.x, last.current.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }
    last.current = p;
  }
  function up(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    drawing.current = false;
    last.current = null;
    setEmpty(false);
    try {
      onChange(e.currentTarget.toDataURL("image/png"));
    } catch {
      onChange(null);
    }
  }
  function clear() {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (c && ctx) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.restore();
    }
    setEmpty(true);
    onChange(null);
  }

  return (
    <div className="sigpad">
      <div className="sigpad-head">
        <span className="field-label">
          <label>{label}</label>
        </span>
        <Button size="sm" variant="ghost" onClick={clear} disabled={disabled || empty}>
          Clear
        </Button>
      </div>
      <div className="sigpad-box">
        <canvas
          ref={canvas}
          className="sigpad-canvas"
          style={{ height }}
          role="img"
          aria-label={empty ? `${label}: empty` : `${label}: signed`}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onPointerLeave={(e) => drawing.current && up(e)}
        />
        <span className="sigpad-line" aria-hidden="true">
          ✕
        </span>
      </div>
      <p className="field-hint">Use your finger on a phone or tablet, or your mouse on a computer.</p>
    </div>
  );
}
