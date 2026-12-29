import { useEffect, useRef, useState } from "react";

export interface AnimatedNumberProps {
  value: number;
  durationMs?: number;
  format?: (value: number) => string;
  className?: string;
}

function shouldSkipAnimation(): boolean {
  if (typeof window === "undefined") return true;
  if (import.meta.env.MODE === "test") return true;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

export function AnimatedNumber({
  value,
  durationMs = 600,
  format = (n) => String(Math.round(n)),
  className,
}: AnimatedNumberProps) {
  const skip = shouldSkipAnimation();
  const [displayValue, setDisplayValue] = useState<number>(skip ? value : 0);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (skip) {
      setDisplayValue(value);
      return;
    }

    let startTs: number | null = null;
    const from = 0;
    const target = value;

    const tick = (ts: number) => {
      if (startTs === null) startTs = ts;
      const elapsed = ts - startTs;
      const progress = Math.min(1, elapsed / durationMs);
      // Cubic ease-out matching the restrained Swiss deceleration feel
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayValue(from + (target - from) * eased);
      if (progress < 1) {
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        setDisplayValue(target);
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [value, durationMs, skip]);

  return (
    <span className={className ? `font-mono tabular-nums ${className}` : "font-mono tabular-nums"}>
      {format(displayValue)}
    </span>
  );
}
