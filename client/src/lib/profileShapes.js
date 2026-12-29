// Steel profile cross-sections a markup box can be drawn as (style.borderStyle "profile-*"),
// filling the box they're drawn in. Keep the ids in step with MARK_STYLE_ENUMS.borderStyle in
// server/src/utils/markupRoutes.js.

export const PROFILE_SHAPES = [
  ["profile-w", "Wide flange / I-beam"],
  ["profile-c", "Channel"],
  ["profile-l", "Angle"],
  ["profile-hss", "Rectangular tube (HSS)"],
  ["profile-pipe", "Pipe / round tube"],
];

export const isProfileShape = (borderStyle) => String(borderStyle || "").startsWith("profile-");

/** The standard profile look — solid red steel with a thin black outline — applied when one is picked. */
export const PROFILE_STYLE = { borderColor: "#000000", borderWidth: 1, fillColor: "#cc2200", fillOpacity: 1 };

/**
 * SVG path (y-down px) of a profile filling the box; null when `shape` isn't a profile. Wall
 * thickness follows the box's size. Hollow ones wind their hole the other way round, so the
 * default (nonzero) fill leaves it open on screen and in the PDF alike.
 */
export function profilePath(shape, x, y, w, h) {
  const min = Math.min(w, h);
  const r = x + w;
  const b = y + h;
  switch (shape) {
    case "profile-w": {
      const f = min * 0.06; // flange
      const c = x + w / 2;
      const hw = min * 0.02; // half the web
      const k = min * 0.04; // fillet
      return (
        `M${x},${y} H${r} V${y + f} H${c + hw + k} A${k},${k} 0 0 0 ${c + hw},${y + f + k} V${b - f - k} ` +
        `A${k},${k} 0 0 0 ${c + hw + k},${b - f} H${r} V${b} H${x} V${b - f} H${c - hw - k} ` +
        `A${k},${k} 0 0 0 ${c - hw},${b - f - k} V${y + f + k} A${k},${k} 0 0 0 ${c - hw - k},${y + f} H${x} Z`
      );
    }
    case "profile-c": {
      const t = Math.min(w * 0.2, h * 0.07);
      const tip = t * 0.5; // flanges taper toward their tips
      return `M${x},${y} H${r} V${y + tip} L${x + t},${y + t * 1.4} V${b - t * 1.4} L${r},${b - tip} V${b} H${x} Z`;
    }
    case "profile-l": {
      const t = min * 0.1;
      const cut = t * 0.5; // bevelled leg ends
      const k = t * 0.6; // inside corner
      return `M${x},${y} L${x + t},${y + cut} V${b - t - k} L${x + t + k},${b - t} H${r - cut} L${r},${b} H${x} Z`;
    }
    case "profile-hss": {
      const t = min * 0.1;
      return `M${x},${y} H${r} V${b} H${x} Z M${x + t},${y + t} V${b - t} H${r - t} V${y + t} Z`;
    }
    case "profile-pipe": {
      // Always round: the largest circle centered in the box.
      const cx = x + w / 2;
      const cy = y + h / 2;
      const ring = (rad, sweep) =>
        `M${cx - rad},${cy} A${rad},${rad} 0 0 ${sweep} ${cx + rad},${cy} A${rad},${rad} 0 0 ${sweep} ${cx - rad},${cy} Z`;
      return `${ring(min / 2, 1)} ${ring(min * 0.42, 0)}`;
    }
    default:
      return null;
  }
}
