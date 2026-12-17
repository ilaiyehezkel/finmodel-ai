"use client";

import GradeBadge, { GradeLegend } from "./Grade";
import InfoTip from "./InfoTip";

// A row of key numbers. Each tile: label, value, a grade (word + icon +
// colour) or "Not graded", one line of context, and the exact rule on hover.
// tiles: [{ id, label, value, grade, word?, detail, rule }]
export default function MetricStrip({ title, tiles, legend = true, legendNote }) {
  return (
    <section className="rpt-strip" aria-label={title}>
      {title && <h2 className="rpt-strip-title">{title}</h2>}
      <ul className="rpt-tiles">
        {tiles.map((t) => (
          <li key={t.id} className={`rpt-tile ${t.grade ? `rpt-tile--${t.grade}` : ""}`}>
            <div className="rpt-tile-head">
              <span className="rpt-tile-label">{t.label}</span>
              {t.rule && <InfoTip text={t.rule} label={`How ${t.label} is graded`} />}
            </div>
            <div className="rpt-tile-value num">{t.value}</div>
            <div className="rpt-tile-grade">{t.grade ? <GradeBadge grade={t.grade} word={t.word} /> : <span className="rpt-ungraded">Not graded</span>}</div>
            {t.detail && <div className="rpt-tile-detail">{t.detail}</div>}
          </li>
        ))}
      </ul>
      {legend && <GradeLegend note={legendNote} />}
    </section>
  );
}
