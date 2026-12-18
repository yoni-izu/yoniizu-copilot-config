# Valix internal UI API (session-only)

The Valix web UI talks to roughly 150 routes that are **not** the published
API. They are documented here so that a question like "can the API do X?" can
be answered, and so that nobody mistakes them for something a token reaches.
Facts come from the source on branch `dev/emmanuel.zakharov` (2026-12-08) of
`Elmnt-Internal/ip.infra.val.valix`; the deployed build is newer.

## Access

- Authentication is the Entra SAML session cookie `__Host-valix-session`
  (one hour, held in server memory). A bearer token is answered
  `401 Sign in with Microsoft to continue.` on every one of these routes
  (verified live 2026-12-17).
- Sign-in works only in the user's regular work browser. Conditional Access
  rejects the VS Code integrated browser.
- Every `POST` must carry an `Origin` equal to the public origin, and requests
  marked `Sec-Fetch-Site: cross-site` or `same-site` are refused, so these
  routes are meant for the UI's own pages only.
- Roles `Viewer`, `Operator` and `Admin` come from Entra app-role assignment
  and map to about 90 capability IDs (`valix/web/rbac_catalog.json`; groups:
  `diagnostics`, `links`, `hardware`, `services`, `runs`, `database`,
  `settings`, `golden`, `power`, `collection`, `console`, `transfer`,
  `workspace`, `audit`, `rbac`). `GET /api/auth/session` returns the caller's
  roles and permissions.

Do not build a client around a copied session cookie without the app owner's
or IT's explicit approval. If the user needs something from the UI, they do it
in their browser.

## Route map

`<owner>` is `pods/{pod}` for a rack or `standalone/{hostname}` for a
standalone ELS system; most workflows are registered under both.

| Prefix | What it is |
|--------|------------|
| `/api/pods`, `/api/config`, `/api/<owner>/state`, `/config`, `/topology`, `/settings` | Rack list, configuration, live state, tray mapping (Settings) |
| `/api/<owner>/runs`, `/collection`, `/retention`, `/csv` | Scan runs and background collection campaigns: start, cancel, pause, resume, export |
| `/api/<owner>/services` | Service runs and their logs |
| `/api/<owner>/actions/enumeration`, `current-enumeration`, `tray-vpd` | The UI versions of the three v1 operations, plus stop, evidence and archive downloads |
| `/api/<owner>/actions/sbr-flash`, `sbr-read`, `retimer-flash`, `p2p-bundle`, `tool-distributor`, `data-transfer` | Switch and retimer flashing, tool bundles, file transfer to trays |
| `/api/<owner>/actions/bmc-ssh`, `console-ssh`, `tray-session`, `tray-connections`, `preflight`, `read-versions`, `clock-mode`, `onboard-switches`, `ubb` | Console and BMC access checks, interactive tray sessions, versions, clocking, UBB |
| `/api/<owner>/database/…`, `/api/database/…` | PostgreSQL run viewer, measurement tables and CSV/XLSX export, explorer queries, storage snapshots |
| `/api/fleet`, `/api/golden-images`, `/api/rbac` | Admin: fleet scan, golden image catalogue, role policy |

## Which requests touch hardware

`hardware_request()` in `valix/web/workspace.py` is the app's own definition.
For a rack or standalone system, these contact hardware and make a running
background collection campaign yield:

- any `POST` under `actions/`, except `actions/ubb/preview`,
  `actions/a1-ltssm-analysis…` and `actions/console-ssh/{check,repair,enroll}`
- `POST runs`, `POST runs/{id}/cancel`, `POST services/run`
- `GET actions/bmc-ssh/check` (the one `GET` that does)

Everything else is passive. The repository README adds a general warning that
flashing, enumeration and power actions can leave a tray needing manual
recovery.

## Errors

`{"error": "<message>"}` with `400` validation, `401` unauthenticated, `403`
permission or cross-origin, `404` missing, `405` wrong method, `409` busy or
conflict, `415` body not `application/json`, `503` database failure.

## Source map

| Path | Content |
|------|---------|
| `README.md` | Architecture, deployment, run and campaign model, database schemas (`valix_runs`, `rtscan`, `pscan`, `oamscan`). Its "SAML is not active" note is stale. |
| `valix/web/api.py`, `workspace.py`, `fleet.py`, `standalone_batch.py` | Route handlers |
| `valix/web/sso.py`, `rbac.py`, `rbac_catalog.json`, `router.py` | Session gate, roles, capabilities |
| `valix/actions/` | Hardware workflows (`enumeration.py`, `current_enumeration.py`, `tray_reboot.py`, flashing, LTSSM, UBB) |
| `.github/skills/` | The Valix team's own skills: `valix-data-export`, `valix-database-map`, `fetch`, `ask`, deploy procedures |

The deployment is Docker Compose (`app` plus an nginx `proxy`) on the VM
`ppnphost`, with an external PostgreSQL database `valix`. The team reads
stored run data through a read-only database role from that host; their
`valix-data-export` skill is the reference for it.
