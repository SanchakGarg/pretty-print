# Security

What is protected, how, and what is not done yet.

## What is protected

- **Sign-in lasts 24 hours.** Counted from signing in, however much the site is used; then the person signs in again. Change it with `SESSION_HOURS`. The cookie is `httpOnly`, `SameSite=Lax`, and `Secure` when the request came over HTTPS (see the proxy section).
- **Sessions are stored hashed.** The browser holds a random token; the database holds only its SHA-256. A copy of the database holds no usable sessions. Expired sessions are deleted at start and every hour.
- **Nothing without signing in.** Every `/api` route needs a session except `GET /api/health`, `GET /api/session/mode` and the sign-in routes (`GET /api/accounts` and `POST`/`DELETE /api/session` for the test sign-in; `GET /api/auth/login`, `GET /api/auth/callback` and `DELETE /api/session` with Zitadel). Uploaded models, plate files and pictures, thumbnails, G-code and camera streams are all under `/api`. Only the built site (JS, CSS, `index.html`) is public. Admin routes answer 404 to members. A test walks every route without a session and expects 401.
- **Rate limits** (in memory, one instance): sign-in 10/min per address (every sign-in step counts); uploads 30/min per person; other writes 120/min per person; reads 600/min per address; 4 open camera streams per person. Over the limit: `429` with `Retry-After`. Override with `RATE_SIGN_IN_PER_MIN`, `RATE_UPLOAD_PER_MIN`, `RATE_WRITE_PER_MIN`, `RATE_READ_PER_MIN`, `RATE_CAMERAS_PER_USER`.
- **Printer secrets are encrypted in the database.** The Bambu access code, the PrusaLink/Moonraker key and the camera address (which may hold a login) are sealed with AES-256-GCM as `enc:v1:<keyId>:<base64>`. Only the server code that talks to printers sees them in plain. Screens get "is set" flags, and the camera address with its login hidden.
- **Headers and CSRF.** `Content-Security-Policy` (own origin only; the page's one inline script is allowed by hash), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`, `frame-ancestors 'none'`, and HSTS on HTTPS requests. Every write to `/api` must come from the site's own address (Origin check). Error answers carry no stack traces; details go to the log.

## The encryption key

The key is **not** in the database and **not** in the data volume. It lives in the host's `.env` (or a file).

- **Make one:** `openssl rand -base64 32`
- **Give it to the app:** `APP_ENCRYPTION_KEY=<that value>` in `.env`, or `APP_ENCRYPTION_KEY_FILE=/run/secrets/pp_key` for a docker secret.
- **No key:** in production the app refuses to start and says so. In development (`NODE_ENV` not `production`) it makes a key in `~/.pretty-print/dev-encryption.key` (outside `DATA_DIR`) and warns loudly. Never reuse that key on a real server.
- **Back it up** somewhere safe, apart from the database backups. A backup of the database alone is then useless to a thief, and a thief of the key alone has nothing to open.
- **If it is lost:** the sealed values can not be opened. Nothing else is lost. The affected printers show as not set up, and an admin enters their access codes, keys and camera addresses again (Printers, then the printer's details).
- **Rotate:** make a new key. Set `APP_ENCRYPTION_KEY=<new>` and `APP_ENCRYPTION_KEYS_OLD=<oldKeyId>:<old key>` (comma-separated for several). On start every value is read with whichever key wrote it and sealed again with the new one; the log says how many. When it reports none left on the old key, remove `APP_ENCRYPTION_KEYS_OLD`. The key id is the 8 characters after `enc:v1:` in a stored value, and the start-up log line `[secrets] key <id>` names the current one.
- **Existing installs:** plain-text secrets are sealed automatically on the first start with a key. The step is safe to repeat.

## TLS is the proxy's job

The app speaks plain HTTP inside docker. HTTPS is ended by a reverse proxy in front of it. The proxy must:

- send `X-Forwarded-Proto` (`https`), `X-Forwarded-For` (the real client) and `X-Forwarded-Host` (the address people typed);
- be the only way in (do not publish the app's port to the network as well);
- allow long-lived responses and not buffer them: camera feeds (`multipart/x-mixed-replace`) and `/api/events` (server-sent events).

Then set `TRUST_PROXY=1` in `.env`. Only then are those headers believed: for the sign-in cookie's `Secure` flag, HSTS, the CSRF Origin check and rate limiting by client address. Without a proxy leave it `0`, or anyone could forge them. `COOKIE_SECURE=1` marks the cookie `Secure` always.

## Sign-in: Zitadel, or the test list

Which sign-in the site has comes from the settings alone:

- **No Zitadel settings:** the test sign-in, "pick an account from the list". Anyone who can reach the site can be anyone. Only for trying it out, on a trusted network.
- **All of `ZITADEL_URL`, `ZITADEL_CLIENT_ID`, `ZITADEL_PROJECT_ID` and `APP_URL`:** people sign in on Zitadel's own login page, with whatever it offers (Google, password, passkeys, second factors). The account list (`GET /api/accounts`) and the pick route are not mounted at all, and the browser never downloads the picker.
- **Some but not all:** the app does not start, and says why in its log. A typo never falls back to the open list.

How it works: OpenID Connect, authorization code with PKCE, done by our server. `/api/auth/login` sends the browser to Zitadel with a random state, nonce and PKCE challenge kept on our side (and a short-lived, HttpOnly cookie that ties them to this browser). Zitadel sends it back to `APP_URL/api/auth/callback` with a code; the server trades the code and the PKCE verifier for tokens at Zitadel's token address over HTTPS, checks the ID token's issuer, audience, nonce and expiry, and reads who it is (and their roles) from Zitadel's userinfo. The browser never holds a Zitadel token. A way back this browser did not start, or with the wrong state, is refused, so nobody can be signed in as someone else by a link. Signing out here also signs out at Zitadel.

Who may sign in: everyone Zitadel lets sign in to the application. People with the role `admin` in the Zitadel project are admins (`ZITADEL_ADMIN_ROLE` renames it), people with the role `maker` are makers (`ZITADEL_MAKER_ROLE` renames it), and everyone else is a member. Makers get the Slicer: they put their own files on plates, slice and send them without review, and see only plates they made. So who can sign in to Zitadel decides who gets in. Name, email and role are copied from Zitadel at each sign-in. The first time, an existing account here with the same email is taken over, so people keep their prints. Removing someone in Zitadel stops new sign-ins; a sign-in already open lasts until `SESSION_HOURS` runs out.

Setting up, in Zitadel:

1. A project (its Resource Id in `ZITADEL_PROJECT_ID`) with the role `admin`, granted to the admins. Leave "Assert Roles on Authentication" and "Check authorization on Authentication" off, or people without a role cannot sign in at all.
2. In that project, an application of type **Web** with authentication method **PKCE**. Its Client ID goes in `ZITADEL_CLIENT_ID`.
   - Redirect URI: `APP_URL/api/auth/callback`, e.g. `http://192.168.7.17:3000/api/auth/callback`.
   - Post logout URI: `APP_URL/sign-in`.
   - Turn on **Development Mode** while `APP_URL` is `http://` (Zitadel only takes `https://` addresses otherwise).
3. `ZITADEL_URL` is Zitadel's public address (the issuer), e.g. `https://auth.makerspace.tools`. The browser and the app server must both reach it.

## Not done yet

- **Disk encryption.** Uploaded files (the `models` and `appdata` volumes) and the Postgres volume are plain on disk. Encrypting them is the host's job (LUKS, an encrypted ZFS dataset, etc.).
- **Database password.** `POSTGRES_PASSWORD` still defaults to `change-me`, and the app warns at start while it is. Set a real one in `.env` (on an existing install, change it in Postgres too: the volume keeps the old one).

## Settings

| Variable | Default | |
|---|---|---|
| `APP_ENCRYPTION_KEY` / `APP_ENCRYPTION_KEY_FILE` | none | Required in production |
| `APP_ENCRYPTION_KEYS_OLD` | none | `keyId:key,...` for rotation |
| `TRUST_PROXY` | `0` | Believe the proxy's `X-Forwarded-*` headers |
| `COOKIE_SECURE` | `0` | Always mark the session cookie `Secure` |
| `SESSION_HOURS` | `24` | Sign-in lifetime |
| `ZITADEL_URL`, `ZITADEL_CLIENT_ID`, `ZITADEL_PROJECT_ID`, `APP_URL` | none | All set: sign-in on Zitadel's login page. None: test sign-in. |
| `ZITADEL_ADMIN_ROLE` | `admin` | The role key in the Zitadel project that makes someone an admin; everyone else is a member |
| `ZITADEL_MAKER_ROLE` | `maker` | The role key in the Zitadel project that makes someone a maker (the Slicer page) |
| `ZITADEL_SERVICE_TOKEN` (or `ZITADEL_SERVICE_TOKEN_FILE`, a file holding it) | none | A Zitadel service user's token, so Settings > Roles can change admins and makers in Zitadel. Without it the Roles tab is read-only |
| `ZITADEL_ORG_ID` | none | The Zitadel organisation the grants live in, when the token's default is not it (sent as `x-zitadel-orgid`) |
| `ZITADEL_GOOGLE_DOMAINS` | none | Comma-separated email domains whose people get a Zitadel user made the first time they sign in with Google |
| `RATE_*` | see above | Rate limits |

## Managing roles from Pretty Print

Admins can see and change who is an admin or maker in Settings > Roles. Zitadel stays the source of truth: changes are written to the project's user grants there.

1. In Zitadel, make a machine user (Users > Service Users) for Pretty Print.
2. Give it the **Project Owner** role on the project in `ZITADEL_PROJECT_ID` (or **Org User Manager** on the organisation).
3. Create a personal access token (PAT) for it and set `ZITADEL_SERVICE_TOKEN` (or point `ZITADEL_SERVICE_TOKEN_FILE` at a file holding it). Set `ZITADEL_ORG_ID` only if the grants live in a different organisation than the token's own.

Without the token the Roles tab is read-only and links to the Zitadel console. Treat the token like a password: it can change who is an admin. It stays on the server and is never sent to the browser. With the test sign-in (no Zitadel), roles are kept in this database instead.
