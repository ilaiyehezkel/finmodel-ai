"use client";

import { motion } from "framer-motion";
import { EASE } from "../../components/motionKit";
import FitBadge from "./FitBadge";
import { useAgreement } from "../../components/Agreement";
import { agreementStep } from "../../../lib/legal";

export const AI_TIP = "Uses AI (1 message): FinModel suggests the assumptions, which you can edit. All math is done by tested code.";

// Plain text tag for methods where AI suggests the starting assumptions.
export function AiTag() {
  return (
    <span className="ai-tag" tabIndex={0} aria-label={`Uses AI. ${AI_TIP}`} data-tip={AI_TIP}>Uses AI</span>
  );
}

// One row of the numbered methods list. Explanation and Use appear on hover
// or keyboard focus (always shown on touch screens). With `fit`, the row
// shows the fit marker, label and reason.
export default function MethodRow({ n, method, q, note, fit, index = 0, fitDelay = 0 }) {
  const { status, requireAgreement } = useAgreement();
  const href = `/valuation/use/${method.id}${q}`;
  // Clicking Use is when the Terms and Privacy agreement is asked for.
  const onUse = async (e) => {
    if (agreementStep(status) !== "ask") return;
    e.preventDefault();
    if (await requireAgreement()) window.location.href = href;
  };
  return (
    <motion.li
      className="mrow"
      initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: index * 0.03, ease: EASE }}
    >
      <span className="mrow-n">{String(n).padStart(2, "0")}</span>
      <div className="mrow-body">
        <div className="mrow-title">
          <a className="mrow-name" href={href} onClick={onUse}>{method.name}</a>
          {method.usesAI && <AiTag />}
        </div>
        {fit ? (
          <p className="mrow-line">
            <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.25, delay: fitDelay }}><FitBadge label={fit} /></motion.span>{" "}
            <span>{note}</span>
          </p>
        ) : (
          <p className="mrow-line">{note || method.summary}</p>
        )}
      </div>
      <div className="mrow-actions">
        <a className="arrow-link arrow-link--quiet" href={`/valuation/learn/${method.id}${q}`}>Explanation</a>
        <a className="arrow-link" href={href} onClick={onUse}>Use <span aria-hidden="true">→</span></a>
      </div>
    </motion.li>
  );
}
