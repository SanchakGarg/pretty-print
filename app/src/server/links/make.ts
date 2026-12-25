import { PrinterLink } from "@server/bambu/link";
import { PretendLink } from "@server/bambu/pretend";

import { isPretend, linkConfigKey, linkKindOf, type LinkRow } from "./config";
import { MoonrakerLink } from "./moonraker";
import { PrusaLinkLink } from "./prusalink";
import type { Link } from "./types";

/** A link that is not Bambu's: they all speak the common Link interface. */
export type OtherLink = Link & { readonly kind: "moonraker" | "prusalink" };
/** Whatever a printer is reached through; `kind` tells which. */
export type AnyLink = PrinterLink | OtherLink;

/** The link class for a printer row, built but not started; null when it has none or lacks details. */
export function makeLink(p: LinkRow): AnyLink | null {
  if (!linkConfigKey(p)) return null;
  switch (linkKindOf(p)) {
    case "bambu":
      // A test machine's made-up printer: two nozzles on the H2 series.
      if (isPretend(p)) return new PretendLink({ twoNozzles: /\bH2/i.test(p.model ?? ""), nozzle: Number(p.nozzle) || 0.4 });
      return new PrinterLink({
        host: p.host!,
        serial: p.serial!,
        accessCode: p.accessCode!,
      });
    case "moonraker":
      return new MoonrakerLink({
        host: p.host!,
        port: p.port,
        apiKey: p.apiKey,
        model: p.model,
      });
    case "prusalink":
      return new PrusaLinkLink({
        host: p.host!,
        port: p.port,
        apiKey: p.apiKey!,
        cameraUrl: p.cameraUrl,
      });
    default:
      return null;
  }
}
