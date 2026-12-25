/** The maker role: who gets it from Zitadel, and which printer routes it may reach. */
import { describe, expect, it } from "vitest";

import { canSlice, isAdmin } from "@shared/roles";

describe("maker role", () => {
  it("comes from Zitadel's maker role, with admin over it", async () => {
    process.env.DATABASE_URL ??= "postgresql://nobody:nobody@127.0.0.1:1/none";
    const { roleFrom } = await import("@server/routes/sign-in-oidc");
    expect(roleFrom(["maker"])).toBe("maker");
    expect(roleFrom(["maker", "admin"])).toBe("admin");
    expect(roleFrom(["something"])).toBe("member");
    process.env.ZITADEL_MAKER_ROLE = "slicer";
    try {
      expect(roleFrom(["maker"])).toBe("member");
      expect(roleFrom(["slicer"])).toBe("maker");
    } finally {
      delete process.env.ZITADEL_MAKER_ROLE;
    }
  });

  it("can slice, but is not an admin", () => {
    expect(canSlice("maker")).toBe(true);
    expect(canSlice("admin")).toBe(true);
    expect(canSlice("member")).toBe(false);
    expect(isAdmin("maker")).toBe(false);
  });

  it("may read the printers and their options, and nothing that changes them", async () => {
    process.env.DATABASE_URL ??= "postgresql://nobody:nobody@127.0.0.1:1/none";
    const { makerMay } = await import("@server/routes/printers");
    for (const path of ["/api/printers", "/api/printers/", "/api/printers/options", "/api/printers/M-ABCD/temps"]) expect(makerMay("GET", path), path).toBe(true);
    expect(makerMay("POST", "/api/printers/M-ABCD/sync")).toBe(true);
    for (const [method, path] of [
      ["GET", "/api/printers/catalogue"],
      ["GET", "/api/printers/M-ABCD/camera"],
      ["GET", "/api/printers/M-ABCD/profiles"],
      ["POST", "/api/printers"],
      ["POST", "/api/printers/M-ABCD/control"],
      ["PATCH", "/api/printers/M-ABCD"],
      ["PUT", "/api/printers/order"],
    ] as const) {
      expect(makerMay(method, path), `${method} ${path}`).toBe(false);
    }
  });
});
