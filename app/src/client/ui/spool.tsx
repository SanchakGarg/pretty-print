import { useId } from "react";

/*
 * A spool of filament, small and in 3D: seen three-quarters on, its axis
 * running left to right, the back flange behind, the wound filament between
 * (as thick as what is left), and the front flange with the filament's face
 * and the hub, whose spokes turn while it feeds. The spool itself is always
 * the same grey plastic, in either theme; only the filament takes a colour.
 */

const W = 36;
const H = 36;
const CY = H / 2;
/** Where the two flanges sit (close together: a thin spool), and how far round they are. */
const FRONT = 11;
const BACK = 20;
const RIM = 16.5;
/** Ellipses are circles squashed this much across. */
const SQUASH = 0.4;
const HUB = 5;
const MOST = 14.8;

/** The spool's own colours: never the theme's, never the filament's. */
const PLASTIC = "#e4e1da";
const PLASTIC_BACK = "#c9c4ba";
const HUB_FILL = "#bdb7ac";
const LINE = "#2a2622";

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
  size = 48,
  className = "",
}: {
  /** "#RRGGBB"; null shows a grey filament. */
  colour: string | null | undefined;
  /** A multicolour spool's colours, banded across the winding. */
  colours?: readonly string[] | null;
  /** 0 to 100, when the printer knows. Unknown draws it mostly full. */
  remain?: number | null;
  turning?: boolean;
  /** Nothing loaded: the bare spool, faded. */
  empty?: boolean;
  /** Width in px; the height follows. */
  size?: number;
  className?: string;
}) {
  const id = `sp${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const bands = (colours ?? []).filter(isHex);
  const fill = isHex(colour) ? colour : (bands[0] ?? "#9a9a9a");
  const left = Math.max(0, Math.min(100, remain ?? 85)) / 100;
  // By area, so half used looks half used.
  const r = Math.sqrt(HUB * HUB + (MOST * MOST - HUB * HUB) * left);
  const ink = { stroke: LINE, strokeWidth: 1, vectorEffect: "non-scaling-stroke" as const, strokeLinejoin: "round" as const };
  const height = (size * H) / W;
  const body = `M${FRONT} ${CY - r}H${BACK}A${r * SQUASH} ${r} 0 0 1 ${BACK} ${CY + r}H${FRONT}Z`;

  return (
    <svg aria-hidden viewBox={`0 0 ${W} ${H}`} width={size} height={height} className={`block flex-none overflow-visible ${empty ? "opacity-50" : ""} ${className}`}>
      <style>{CSS}</style>
      <defs>
        <linearGradient id={`${id}-shade`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.45" />
          <stop offset="0.3" stopColor="#fff" stopOpacity="0.1" />
          <stop offset="0.6" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.3" />
        </linearGradient>
        <linearGradient id={`${id}-plastic`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.55" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.12" />
        </linearGradient>
        {bands.length > 1 && (
          <linearGradient id={`${id}-bands`} x1="0" x2="0" y1={CY - r} y2={CY + r} gradientUnits="userSpaceOnUse">
            {bands.flatMap((c, i) => [
              <stop key={`${i}a`} offset={i / bands.length} stopColor={c} />,
              <stop key={`${i}b`} offset={(i + 1) / bands.length} stopColor={c} />,
            ])}
          </linearGradient>
        )}
      </defs>

      {/* the back flange, with its edge */}
      <ellipse cx={BACK + 1.2} cy={CY} rx={RIM * SQUASH} ry={RIM} fill={PLASTIC_BACK} {...ink} />
      <ellipse cx={BACK} cy={CY} rx={RIM * SQUASH} ry={RIM} fill={PLASTIC_BACK} {...ink} />

      {/* the wound filament */}
      {!empty && (
        <>
          <path d={body} fill={bands.length > 1 ? `url(#${id}-bands)` : fill} />
          <path d={body} fill={`url(#${id}-shade)`} />
          <path d={body} fill="none" {...ink} />
        </>
      )}

      {/* the front flange: its edge, then its face, squashed into an ellipse */}
      <ellipse cx={FRONT + 1.2} cy={CY} rx={RIM * SQUASH} ry={RIM} fill={PLASTIC_BACK} {...ink} />
      <g transform={`translate(${FRONT} ${CY}) scale(${SQUASH} 1)`}>
        <circle r={RIM} fill={PLASTIC} {...ink} />
        <circle r={RIM} fill={`url(#${id}-plastic)`} />
        {!empty && (
          <>
            <circle r={r} fill={bands.length > 1 ? `url(#${id}-bands)` : fill} />
            <circle r={r} fill="#000" fillOpacity={0.1} />
            <circle r={r} fill="none" {...ink} />
            <circle r={(r + HUB) / 2} fill="none" stroke="#000" strokeOpacity={0.15} strokeWidth={0.7} vectorEffect="non-scaling-stroke" />
          </>
        )}
        <g className={turning ? "pp-spool-spin" : undefined}>
          <circle r={HUB} fill={HUB_FILL} {...ink} />
          {[0, 120, 240].map((a) => (
            <line key={a} x1={0} y1={-1.8} x2={0} y2={-HUB + 0.6} transform={`rotate(${a})`} {...ink} strokeLinecap="round" />
          ))}
          <circle r={1.5} fill={LINE} />
        </g>
        {/* a glint on the rim */}
        <path d={`M${-RIM * 0.8} ${-RIM * 0.42}A${RIM * 0.9} ${RIM * 0.9} 0 0 1 ${-RIM * 0.32} ${-RIM * 0.84}`} fill="none" stroke="#fff" strokeOpacity={0.9} strokeWidth={1.3} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </g>
    </svg>
  );
}
