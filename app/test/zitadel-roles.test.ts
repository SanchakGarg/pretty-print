/* Changing roles in Zitadel: the grants calls, against a fake Zitadel. */
import { describe, expect, it } from "vitest";

import { ZitadelRoles } from "@server/auth/zitadel-roles";

type Call = { method: string; path: string; body: any; headers: Record<string, string> };

function fake(grants: any[]) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method: init.method ?? "GET", path, body, headers: init.headers as Record<string, string> });
    if (path === "/management/v1/users/grants/_search") {
      const { offset, limit } = body.query;
      return new Response(JSON.stringify({ result: grants.slice(offset, offset + limit) }));
    }
    return new Response("{}");
  }) as typeof fetch;
  return { calls, roles: new ZitadelRoles({ url: "https://auth.example.org", projectId: "proj-1" }, "tok", "org-9", fetcher) };
}

const writes = (calls: Call[]) => calls.filter((c) => c.path !== "/management/v1/users/grants/_search");

describe("setRole", () => {
  it("adds a grant when the person has none", async () => {
    const { calls, roles } = fake([]);
    await roles.setRole("u1", "admin");
    expect(writes(calls)).toEqual([expect.objectContaining({ method: "POST", path: "/management/v1/users/u1/grants", body: { projectId: "proj-1", roleKeys: ["admin"] } })]);
    expect(calls[0]!.headers).toMatchObject({ authorization: "Bearer tok", "x-zitadel-orgid": "org-9" });
    expect(calls[0]!.body.queries).toEqual([{ projectIdQuery: { projectId: "proj-1" } }]);
  });

  it("swaps maker for admin and keeps an unrelated key", async () => {
    const { calls, roles } = fake([{ id: "g1", userId: "u1", roleKeys: ["maker", "reviewer"] }]);
    await roles.setRole("u1", "admin");
    expect(writes(calls)).toEqual([expect.objectContaining({ method: "PUT", path: "/management/v1/users/u1/grants/g1", body: { roleKeys: ["reviewer", "admin"] } })]);
  });

  it("deletes the grant when a member is left with no keys", async () => {
    const { calls, roles } = fake([{ id: "g1", userId: "u1", roleKeys: ["maker"] }]);
    await roles.setRole("u1", "member");
    expect(writes(calls)).toEqual([expect.objectContaining({ method: "DELETE", path: "/management/v1/users/u1/grants/g1" })]);
  });

  it("does nothing to add a member with no grant", async () => {
    const { calls, roles } = fake([]);
    await roles.setRole("u1", "member");
    expect(writes(calls)).toEqual([]);
  });

  it("pages through every grant", async () => {
    const many = Array.from({ length: 450 }, (_, i) => ({ id: `g${i}`, userId: `u${i}`, roleKeys: ["maker"], displayName: `P ${i}`, email: `p${i}@x.org` }));
    const { calls, roles } = fake(many);
    const all = await roles.grants();
    expect(all).toHaveLength(450);
    expect(all[3]).toMatchObject({ userId: "u3", name: "P 3", email: "p3@x.org" });
    expect(calls.map((c) => c.body.query.offset)).toEqual([0, 200, 400]);
  });
});
