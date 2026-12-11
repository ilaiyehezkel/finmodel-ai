"use client";

import { useEffect, useRef, useState } from "react";
import { animate, useInView, useReducedMotion } from "framer-motion";
import { parseNumberText, formatNumberText } from "../../lib/numberText";

export const EASE = [0.22, 1, 0.36, 1];

// A number that tweens to its new value (200–400ms ease-out). With reduced
// motion it changes at once.
export function AnimatedNumber({ value, format, duration = 0.4, from }) {
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(from ?? value);
  const prev = useRef(from ?? value);
  useEffect(() => {
    if (!Number.isFinite(value)) { setShown(value); return; }
    const start = Number.isFinite(prev.current) ? prev.current : value;
    prev.current = value;
    if (reduce || start === value) { setShown(value); return; }
    const controls = animate(start, value, { duration, ease: EASE, onUpdate: setShown });
    return () => controls.stop();
  }, [value, reduce, duration]);
  return <>{format(shown)}</>;
}

// Drives a looping preview. Every preview plays once when it first scrolls
// into view, so the animation is visible without hovering. After that, on
// devices with a pointer it replays every `period` ms while hovered; touch
// screens keep the single play. `cycle` changes restart the animation
// through a React key.
export function usePreviewLoop(ref, { hovered, period }) {
  const reduce = useReducedMotion();
  const inView = useInView(ref, { once: true, amount: 0.4 });
  const [touch, setTouch] = useState(false);
  const [cycle, setCycle] = useState(0);
  useEffect(() => { setTouch(window.matchMedia("(hover: none)").matches); }, []);
  useEffect(() => {
    if (reduce || !inView) return;
    setCycle((c) => (c === 0 ? 1 : c));
  }, [inView, reduce]);
  const looping = !reduce && !touch && hovered;
  useEffect(() => {
    if (!looping) return;
    const t = setInterval(() => setCycle((c) => c + 1), period);
    return () => clearInterval(t);
  }, [looping, period]);
  const active = !reduce && (looping || (inView && cycle > 0));
  // Static frame: shown before the first play, and always with reduced motion.
  return { active, cycle, still: reduce || cycle === 0 };
}

// Formatted text with one number in it ("$1,234.5B", "12.5%"): when the
// number changes and the text around it doesn't, the number tweens with the
// same decimals and separators (lib/numberText.js). Anything else just swaps.
export function TweenText({ text, duration = 0.4 }) {
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(text);
  const prev = useRef(text);
  useEffect(() => {
    const a = parseNumberText(prev.current);
    const b = parseNumberText(text);
    prev.current = text;
    if (reduce || !a || !b || a.prefix !== b.prefix || a.suffix !== b.suffix || a.value === b.value) { setShown(text); return; }
    const controls = animate(a.value, b.value, {
      duration, ease: EASE,
      onUpdate: (v) => setShown(formatNumberText(b, v)),
      onComplete: () => setShown(text),
    });
    return () => controls.stop();
  }, [text, reduce, duration]);
  return <>{shown}</>;
}
