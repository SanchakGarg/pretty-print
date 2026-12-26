import fs from "node:fs";

/*
 * Which sign-in this install uses, from its settings alone.
 *
 *   No Zitadel settings at all   → "pick": the test accounts list, as before.
 *   Every Zitadel setting given  → "zitadel": people sign in on Zitadel's own
 *                                  login page (Google, passwords, passkeys,
 *                                  whatever it offers) and come back signed
 *                                  in. The account list and pick routes do
 *                                  not exist.
 *   Some given, some missing     → the app refuses to start. A typo must never
 *                                  fall back to the open account list.
 */

export type ZitadelConfig = {
  /** Zitadel's public address, the OIDC issuer, e.g. https://auth.makerspace.tools. */
  url: string;
  /** The Client ID of the Web application (PKCE) in Zitadel. */
  clientId: string;
  /** The Zitadel project the application is in: its roles say who is an admin. */
  projectId: string;
  /** This site's own address, for the way back from Zitadel. Never taken from a request. */
  appUrl: string;
};

export class AuthConfigError extends Error {}

const REQUIRED = ["ZITADEL_URL", "ZITADEL_CLIENT_ID", "ZITADEL_PROJECT_ID", "APP_URL"] as const;

const value = (env: NodeJS.ProcessEnv, name: string) => (env[name] ?? "").trim();

const cleanUrl = (name: string, raw: string) => {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AuthConfigError(`${name} is not an address: "${raw}". Write it like https://auth.example.org.`);
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new AuthConfigError(`${name} must start with http:// or https://.`);
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
};

/** The Zitadel settings, null when none are given. Throws when they are half there. */
export function zitadelConfig(env: NodeJS.ProcessEnv = process.env): ZitadelConfig | null {
  const given = Object.fromEntries(REQUIRED.map((k) => [k, value(env, k)])) as Record<(typeof REQUIRED)[number], string>;
  // APP_URL alone is not a Zitadel setting; the others are.
  if (!given.ZITADEL_URL && !given.ZITADEL_CLIENT_ID && !given.ZITADEL_PROJECT_ID) return null;
  const missing = REQUIRED.filter((k) => !given[k]);
  if (missing.length) {
    throw new AuthConfigError(`Zitadel sign-in is half set up: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing. Set all of ${REQUIRED.join(", ")}, or none of them for the test sign-in.`);
  }
  return {
    url: cleanUrl("ZITADEL_URL", given.ZITADEL_URL),
    clientId: given.ZITADEL_CLIENT_ID,
    projectId: given.ZITADEL_PROJECT_ID,
    appUrl: cleanUrl("APP_URL", given.APP_URL),
  };
}

/** The role key in the Zitadel project that makes someone an admin. Everyone else who signs in is a member. */
export const ADMIN_ROLE = () => value(process.env, "ZITADEL_ADMIN_ROLE") || "admin";

/** The role key in the Zitadel project that makes someone a maker: they get the Slicer and print their own plates. */
export const MAKER_ROLE = () => value(process.env, "ZITADEL_MAKER_ROLE") || "maker";

/**
 * A Zitadel service user's token (PAT), so Pretty Print can change role grants.
 * `ZITADEL_SERVICE_TOKEN`, or `ZITADEL_SERVICE_TOKEN_FILE` naming a file that holds it. Empty when neither is set.
 */
export function zitadelServiceToken(env: NodeJS.ProcessEnv = process.env): string {
  const direct = value(env, "ZITADEL_SERVICE_TOKEN");
  if (direct) return direct;
  const file = value(env, "ZITADEL_SERVICE_TOKEN_FILE");
  if (!file) return "";
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

/** The Zitadel organisation the grants live in, when the token's own default is not it. Optional. */
export const zitadelOrgId = (env: NodeJS.ProcessEnv = process.env) => value(env, "ZITADEL_ORG_ID");
