"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./sales-office.module.css";

/** One colour per meaning on every chart. Checked for colour-blind readers and contrast on white. */
export const COLOURS = { sales: "#9a3fb0", expenses: "#e76624", profit: "#008f72" } as const;
export type Series = { name: string; colour: string; values: number[] };

function ticks(low: number, high: number) {
  const span = high - low || 1;
  const power = 10 ** Math.floor(Math.log10(span / 4));
  const size = [1, 2, 5, 10].map((step) => step * power).find((step) => span / step <= 5) ?? 10 * power;
  const list: number[] = [];
  for (let value = Math.floor(low / size) * size; value < high + size * 0.999; value += size) list.push(Math.round(value * 1000) / 1000);
  return list.length > 1 ? list : [0, size];
}
const compact = (value: number) => Math.abs(value) >= 10_000 ? new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value) : value.toLocaleString("en-KE");

/** Columns side by side for each step of a period. The table under the chart carries every number. */
export function Columns({ title, labels, series, format, unit }: { title: string; labels: string[]; series: Series[]; format: (value: number) => string; unit: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(720);
  const [active, setActive] = useState<number | null>(null);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const watcher = new ResizeObserver(([entry]) => setRoom(Math.max(260, Math.floor(entry.contentRect.width))));
    watcher.observe(element);
    return () => watcher.disconnect();
  }, []);
  const left = 54, top = 10, height = 220, bottom = 26;
  const band = Math.max((room - left - 8) / Math.max(1, labels.length), series.length * 6 + 6);
  const width = Math.max(room, left + 8 + band * labels.length);
  const all = series.flatMap((entry) => entry.values);
  const marks = ticks(Math.min(0, ...all), Math.max(0, ...all, 1));
  const [low, high] = [marks[0], marks.at(-1)!];
  const y = (value: number) => top + (high - value) / (high - low) * height;
  const bar = Math.max(3, Math.min(24, (band * 0.72 - 2 * (series.length - 1)) / series.length));
  const group = bar * series.length + 2 * (series.length - 1);
  const every = Math.ceil(56 / band);
  const column = (x: number, value: number) => {
    const from = y(0), to = y(value), round = Math.min(4, bar / 2, Math.abs(from - to)), way = value >= 0 ? 1 : -1;
    return `M${x},${from}V${to + way * round}Q${x},${to} ${x + round},${to}H${x + bar - round}Q${x + bar},${to} ${x + bar},${to + way * round}V${from}Z`;
  };
  const tipLeft = active === null ? 0 : Math.min(Math.max(left + band * (active + 0.5), 90), width - 90);
  return <figure className={styles.chart}>
    <figcaption><strong>{title}</strong><small>{unit}</small>{series.length > 1 ? <span className={styles.legend}>{series.map((entry) => <span key={entry.name}><i style={{ background: entry.colour }}/>{entry.name}</span>)}</span> : null}</figcaption>
    <div ref={box} className={styles.plot} onPointerLeave={() => setActive(null)}>
      <svg width={width} height={top + height + bottom} role="group" aria-label={title}>
        {marks.map((mark) => <g key={mark}><line x1={left} x2={width} y1={y(mark)} y2={y(mark)} stroke={mark === 0 ? "#b9aebd" : "#ece7ee"}/><text x={left - 8} y={y(mark) + 4} textAnchor="end">{compact(mark)}</text></g>)}
        {labels.map((label, index) => {
          const start = left + band * index;
          return <g key={`${label}-${index}`} opacity={active === null || active === index ? 1 : 0.55}>
            {series.map((entry, place) => entry.values[index] ? <path key={entry.name} d={column(start + (band - group) / 2 + place * (bar + 2), entry.values[index])} fill={entry.colour}/> : null)}
            {index % every === 0 ? <text x={start + band / 2} y={top + height + 18} textAnchor="middle">{label}</text> : null}
            <rect x={start} y={top} width={band} height={height} fill="transparent" tabIndex={0} role="img" aria-label={`${label}: ${series.map((entry) => `${entry.name} ${format(entry.values[index])}`).join(", ")}`} onPointerEnter={() => setActive(index)} onPointerDown={() => setActive(index)} onFocus={() => setActive(index)} onBlur={() => setActive(null)}/>
          </g>;
        })}
      </svg>
      {active !== null && labels[active] !== undefined ? <div className={styles.tip} style={{ left: tipLeft }}><small>{labels[active]}</small>{series.map((entry) => <p key={entry.name}><i style={{ background: entry.colour }}/><b>{format(entry.values[active])}</b> {entry.name}</p>)}</div> : null}
    </div>
  </figure>;
}
