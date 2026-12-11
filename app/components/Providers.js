"use client";

import { MotionConfig } from "framer-motion";
import { Suspense } from "react";
import { AgreementProvider } from "./Agreement";
import { SurfaceMemory } from "./Surface";

// With reduced motion on, Framer Motion skips transform and layout
// animations and keeps opacity, so movement becomes a simple fade.
export default function Providers({ children }) {
  return (
    <MotionConfig reducedMotion="user" transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}>
      <AgreementProvider>{children}</AgreementProvider>
      <Suspense fallback={null}><SurfaceMemory /></Suspense>
    </MotionConfig>
  );
}
