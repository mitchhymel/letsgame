import { useRef, type PointerEvent } from "react";
import { BANDS, DIAL_MAX } from "./logic";

/**
 * A half-circle dial from 0 (left) to 100 (right). Interactive when `onChange`
 * is given; can show the scoring zones around a target and several needles.
 */

const W = 400;
const H = 220;
const CX = 200;
const CY = 205;
const R = 185;

export interface Needle {
  value: number;
  color: string;
  label?: string;
}

const ZONE_COLORS = ["#ff5d8f", "#ffcc4d", "#4dd4ff"]; // 4 pts, 3 pts, 2 pts

function point(value: number, r = R): [number, number] {
  const theta = Math.PI * (1 - value / DIAL_MAX);
  return [CX + r * Math.cos(theta), CY - r * Math.sin(theta)];
}

function wedge(from: number, to: number): string {
  const a = Math.max(0, from);
  const b = Math.min(DIAL_MAX, to);
  const [x1, y1] = point(a);
  const [x2, y2] = point(b);
  return `M ${CX} ${CY} L ${x1} ${y1} A ${R} ${R} 0 0 1 ${x2} ${y2} Z`;
}

export function Dial(props: {
  left: string;
  right: string;
  target?: number | null;
  needles?: Needle[];
  onChange?(value: number): void;
  disabled?: boolean;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragging = useRef(false);

  const valueFromPointer = (e: PointerEvent) => {
    const rect = svgRef.current!.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W - CX;
    const y = CY - ((e.clientY - rect.top) / rect.height) * H;
    let theta = Math.atan2(Math.max(y, 0), x);
    if (y < 0) theta = x < 0 ? Math.PI : 0;
    return Math.round(DIAL_MAX * (1 - theta / Math.PI));
  };

  const interactive = !!props.onChange && !props.disabled;
  const handlers = interactive
    ? {
        onPointerDown: (e: PointerEvent) => {
          dragging.current = true;
          (e.target as Element).setPointerCapture?.(e.pointerId);
          props.onChange!(valueFromPointer(e));
        },
        onPointerMove: (e: PointerEvent) => {
          if (dragging.current) props.onChange!(valueFromPointer(e));
        },
        onPointerUp: () => (dragging.current = false),
        onPointerCancel: () => (dragging.current = false),
      }
    : {};

  // Draw the widest zone first so narrower ones sit on top.
  const zones = [...BANDS].reverse();

  return (
    <div className={`dial ${interactive ? "interactive" : ""}`}>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} {...handlers}>
        <path d={wedge(0, DIAL_MAX)} fill="#2a2550" stroke="#4b4380" strokeWidth={3} />
        {props.target != null &&
          zones.map((band, i) => (
            <path
              key={band.within}
              d={wedge(props.target! - band.within - 0.5, props.target! + band.within + 0.5)}
              fill={ZONE_COLORS[zones.length - 1 - i]}
            />
          ))}
        {props.target != null &&
          zones.map((band) => {
            const [x, y] = point(props.target!, R - 18);
            return band.within === BANDS[0].within ? (
              <text key="pts" x={x} y={y} textAnchor="middle" className="zone-label">
                {BANDS[0].points}
              </text>
            ) : null;
          })}
        {(props.needles ?? []).map((n, i) => {
          const [x, y] = point(n.value, R - 8);
          const [lx, ly] = point(n.value, R + 2);
          return (
            <g key={i}>
              <line x1={CX} y1={CY} x2={x} y2={y} stroke={n.color} strokeWidth={6} strokeLinecap="round" />
              {n.label && (
                <text x={lx} y={ly - 4} textAnchor="middle" className="needle-label" fill={n.color}>
                  {n.label}
                </text>
              )}
            </g>
          );
        })}
        <circle cx={CX} cy={CY} r={12} fill="#14112a" stroke="#4b4380" strokeWidth={3} />
      </svg>
      <div className="dial-ends">
        <span>{props.left}</span>
        <span>{props.right}</span>
      </div>
    </div>
  );
}

/** Distinct, readable colors for player needles on the TV. */
export const PLAYER_COLORS = ["#ffffff", "#7cf29c", "#c38bff", "#ff9a4d", "#4dd4ff", "#ff5d8f", "#ffe14d", "#9ad0ff"];
