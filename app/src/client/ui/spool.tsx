import { useId } from "react";

/*
 * A spool of filament, small and in 3D: seen three-quarters on, its axis
 * running left to right, the back flange behind, the wound filament in
 * between (as thick as what is left), and a clear front flange you see the
 * filament through, with the hub and its spokes. The spokes turn while it
 * feeds. Inked in the theme's ink like the rest of the app; the filament is
 * the one colour that is not the theme's.
 */

const W = 44;
const H = 36;
const CY = H / 2;
/** Where the two flanges sit, and how far round they are. */
const FRONT = 12;
const BACK = 32;
const RIM = 16;
/** Ellipses are circles squashed this much across. */
const SQUASH = 0.36;
const HUB = 5.5;
const MOST = 14.6;

const isHex = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

const CSS = `
.pp-spool-spin{transform-box:fill-box;transform-origin:center}
@media (prefers-reduced-motion:no-preference){.pp-spool-spin{animation:pp-spool-spin 2.4s linear infinite}}
@keyframes pp-spool-spin{to{transform:rotate(360deg)}}
`;

export function Spool3D({
  colour,
  colours,
  remain,
  turning = false,
  empty = false,
  size = 44,
  className = "",
}: {
  /** "#RRGGBB"; null shows a grey filament. */
  colour: string | null | undefined;
  /** A multicolour spool's colours, banded across the winding. */
  colours?: readonly string[] | null;
  /** 0 to 100, when the printer knows. Unknown draws it mostly full. */
  remain?: number | null;
  turning?: boolean;
  /** Nothing loaded: the flanges alone, dashed. */
  empty?: boolean;
  /** Width in px; the height follows. */
  size?: number;
  className?: string;
}) {
  const id = `sp${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const bands = (colours ?? []).filter(isHex);
  const fill = isHex(colour) ? colour : bands[0] ?? "var(--color-pencil, #9a9a9a)";
  const left = Math.max(0, Math.min(100, remain ?? 85)) / 100;
  // By area, so half used looks half used.
  const r = Math.sqrt(HUB * HUB + (MOST * MOST - HUB * HUB) * left);
  const ink = { stroke: "var(--color-ink)", strokeWidth: 1.4, vectorEffect: "non-scaling-stroke" as const, strokeLinejoin: "round" as const };
  const height = (size * H) / W;
  const body = `M${FRONT} ${CY - r}H${BACK}A${r * SQUASH} ${r} 0 0 1 ${BACK} ${CY + r}H${FRONT}Z`;
  // Windings: a few rings round the filament between the flanges.
  const rings = [0.25, 0.5, 0.75].map((t) => FRONT + (BACK - FRONT) * t);

  return (
    <svg aria-hidden viewBox={`0 0 ${W} ${H}`} width={size} height={height} className={`block flex-none overflow-visible ${className}`}>
      <style>{CSS}</style>
      <defs>
        <linearGradient id={`${id}-shade`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.5" />
          <stop offset="0.3" stopColor="#fff" stopOpacity="0.12" />
          <stop offset="0.6" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.32" />
        </linearGradient>
        {bands.length > 1 && (
          <linearGradient id={`${id}-bands`} x1={FRONT} x2={BACK + r * SQUASH} y1="0" y2="0" gradientUnits="userSpaceOnUse">
            {bands.flatMap((c, i) => [
              <stop key={`${i}a`} offset={i / bands.length} stopColor={c} />,
              <stop key={`${i}b`} offset={(i + 1) / bands.length} stopColor={c} />,
            ])}
          </linearGradient>
        )}
        <clipPath id={`${id}-body`}>
          <path d={body} />
        </clipPath>
      </defs>

      {/* the back flange */}
      <ellipse cx={BACK} cy={CY} rx={RIM * SQUASH} ry={RIM} fill="var(--color-well)" {...ink} opacity={empty ? 0.5 : 1} />
      <ellipse cx={BACK + 1.1} cy={CY} rx={RIM * SQUASH * 0.92} ry={RIM - 0.8} fill="none" stroke="var(--color-ink)" strokeOpacity={0.18} strokeWidth={1} vectorEffect="non-scaling-stroke" />

      {!empty && (
        <>
          {/* the wound filament */}
          <path d={body} fill={bands.length > 1 ? `url(#${id}-bands)` : fill} />
          <g clipPath={`url(#${id}-body)`}>
            {rings.map((x) => (
              <path key={x} d={`M${x} ${CY - r}A${r * SQUASH} ${r} 0 0 1 ${x} ${CY + r}`} fill="none" stroke="#000" strokeOpacity={0.16} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
            ))}
            <path d={body} fill={`url(#${id}-shade)`} />
          </g>
          <path d={body} fill="none" {...ink} />
        </>
      )}

      {/* the front: filament face, clear flange, hub and spokes, squashed into an ellipse */}
      <g transform={`translate(${FRONT} ${CY}) scale(${SQUASH} 1)`}>
        {!empty && (
          <>
            <circle r={r} fill={fill} />
            <circle r={r} fill="#000" fillOpacity={0.14} />
            <circle r={r * 0.72} fill="none" stroke="#000" strokeOpacity={0.14} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
          </>
        )}
        <circle r={RIM} fill="var(--color-card)" fillOpacity={empty ? 0.2 : 0.3} {...ink} strokeDasharray={empty ? "3 3" : undefined} />
        <g className={turning ? "pp-spool-spin" : undefined}>
          <circle r={HUB} fill="var(--color-well)" {...ink} />
          {[0, 120, 240].map((a) => (
            <line key={a} x1={0} y1={-2} x2={0} y2={-HUB + 0.6} transform={`rotate(${a})`} {...ink} strokeWidth={1.2} strokeLinecap="round" />
          ))}
          <circle r={1.8} fill="var(--color-ink)" />
        </g>
        {/* a glint on the clear flange */}
        <path d={`M${-RIM * 0.74} ${-RIM * 0.4}A${RIM * 0.82} ${RIM * 0.82} 0 0 1 ${-RIM * 0.3} ${-RIM * 0.76}`} fill="none" stroke="#fff" strokeOpacity={0.85} strokeWidth={1.6} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </g>
    </svg>
  );
}
