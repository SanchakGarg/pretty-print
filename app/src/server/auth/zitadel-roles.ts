import { ADMIN_ROLE, MAKER_ROLE, type ZitadelConfig } from "./config";
import { OidcDown, OidcError } from "./oidc";

/*
 * Changing who is an admin or maker, in Zitadel itself: the project's user
 * grants, through the Management API (v1, still served by Zitadel v4). Needs
 * a service user's token that may manage grants on the project.
 */

type Fetch = typeof fetch;

export type Grant = {
  id: string;
  userId: string;
  roleKeys: string[];
  email: string;
  name: string;
};

const PAGE = 200;

const text = (v: unknown) => (typeof v === "string" ? v : "");

export class ZitadelRoles {
  constructor(
    private config: Pick<ZitadelConfig, "url" | "projectId">,
    private token: string,
    private orgId = "",
    private fetcher: Fetch = fetch,
  ) {}

  private async json<T>(method: string, path: string, payload?: unknown): Promise<T> {
    const url = `${this.config.url}${path}`;
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}`, accept: "application/json" };
    if (payload !== undefined) headers["content-type"] = "application/json";
    if (this.orgId) headers["x-zitadel-orgid"] = this.orgId;
    let res: Response;
    try {
      res = await this.fetcher(url, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      throw new OidcDown(`Zitadel at ${this.config.url} did not answer: ${(error as Error).message}`);
    }
    const raw = await res.text();
    let data: any;
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      throw new OidcDown(`Zitadel answered ${res.status} with something that is not JSON (${path}).`);
    }
    if (!res.ok) throw new OidcError(`${data.code ?? res.status}: ${data.message ?? data.error ?? "refused"}`);
    return data as T;
  }

  /** Every grant on the project, all pages. */
  async grants(): Promise<Grant[]> {
    const out: Grant[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const res = await this.json<{ result?: any[] }>("POST", "/management/v1/users/grants/_search", {
        query: { offset, limit: PAGE },
        queries: [{ projectIdQuery: { projectId: this.config.projectId } }],
      });
      const rows = res.result ?? [];
      for (const g of rows) {
        const name = text(g.displayName) || [text(g.firstName), text(g.lastName)].filter(Boolean).join(" ") || text(g.userName) || text(g.email);
        out.push({ id: text(g.id), userId: text(g.userId), roleKeys: Array.isArray(g.roleKeys) ? g.roleKeys.filter((k: unknown) => typeof k === "string") : [], email: text(g.email) || text(g.preferredLoginName), name });
      }
      if (rows.length < PAGE) return out;
    }
  }

  private add(userId: string, roleKeys: string[]) {
    return this.json("POST", `/management/v1/users/${encodeURIComponent(userId)}/grants`, { projectId: this.config.projectId, roleKeys });
  }
  private change(userId: string, grantId: string, roleKeys: string[]) {
    return this.json("PUT", `/management/v1/users/${encodeURIComponent(userId)}/grants/${encodeURIComponent(grantId)}`, { roleKeys });
  }
  private remove(userId: string, grantId: string) {
    return this.json("DELETE", `/management/v1/users/${encodeURIComponent(userId)}/grants/${encodeURIComponent(grantId)}`);
  }

  /** Make this Zitadel user an admin, a maker or neither, keeping any other role keys they hold. */
  async setRole(zitadelUserId: string, role: "admin" | "maker" | "member"): Promise<void> {
    const grant = (await this.grants()).find((g) => g.userId === zitadelUserId);
    const ours = [ADMIN_ROLE(), MAKER_ROLE()];
    const keys = (grant?.roleKeys ?? []).filter((k) => !ours.includes(k));
    if (role === "admin") keys.push(ADMIN_ROLE());
    if (role === "maker") keys.push(MAKER_ROLE());
    if (!grant) {
      if (keys.length) await this.add(zitadelUserId, keys);
    } else if (keys.length === 0) {
      await this.remove(zitadelUserId, grant.id);
    } else {
      await this.change(zitadelUserId, grant.id, keys);
    }
  }
}
