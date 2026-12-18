---
name: valix
description: "Use the Valix API and CLI to list lab racks, check API-token grants, and read PCIe enumeration job results; covers the hardware-touching inspection, Run Enumeration and tray power-cycle operations and their approval rules. Use when: Valix, valix.elmnt.local, PCIe rack enumeration, current enumeration, rack tray mapping, tray VPD power cycle, Valix API token, or the Valix web UI."
argument-hint: "Valix question or API task — racks | grants | job results | starting an inspection | UI and internal API"
---

# Valix — PCIe Link Validation & Analytics

Valix (`https://valix.elmnt.local`, app owner Emmanuel Zakharov) is the lab web
app for operating and validating PCIe rack hardware: rack pods (`pd01`, `a01`,
…) and standalone ELS systems. Its UI drives tray consoles, switch
programming, scans and collection campaigns, and stores results in PostgreSQL.

Only a small part is a published API: the token-based **Valix Enumeration API
v1** (seven operations). Use the tracked read-only client `valix` for it.
Everything else in the UI is a browser-session API that a token cannot reach;
see [Internal UI API](references/internal-ui-api.md).

## Authentication and transport

- Issue a bearer token in the Valix UI under **Settings → API Tokens**, in the
  regular work browser. The VS Code integrated browser cannot sign in
  (Microsoft Conditional Access rejects it); do not ask the user to retry there.
- A token carries per-rack grants. **Run Enumeration** and **Tray VPD** are
  separate grants that can be limited to specific racks or disabled at
  issuance (Tray VPD is opt-in); a token without them can still list racks and
  run Check Current Enumeration. Ask for a token with both disabled unless the
  task needs them.
- Store the token in `~/.copilot-private/valix/token` with mode `0600`, or set
  `VALIX_TOKEN` in the calling process. The file must contain the token and
  nothing else. Keep the token out of command arguments, shell history,
  tracked files, logs, chat, and screenshots. Do not ask the user to paste a
  token into chat. To save one, the user runs this in a terminal and pastes
  only the token at the hidden prompt:

  ```bash
  install -d -m 700 ~/.copilot-private/valix
  ( umask 077; read -rsp 'Valix token: ' t && printf '%s\n' "$t" > ~/.copilot-private/valix/token ); echo
  ```

- TLS verification is always enabled; do not use `curl -k`. Valix's
  certificate is issued by `ElmntSubCA` ← `ElmntRootCA`, which is not in system
  trust on dev hosts, and the server does not send the root. Pin trust for
  Valix only at `~/.copilot-private/valix/ca.pem` (or `VALIX_CA_FILE`): either
  the `ElmntRootCA` certificate from IT, or Valix's own server certificate
  exported from the browser. When the file is present the client trusts only
  it; a missing explicit `VALIX_CA_FILE` fails closed. Before relying on a new
  pin, compare `openssl x509 -in ~/.copilot-private/valix/ca.pem -noout
  -fingerprint -sha256` with the fingerprint the browser shows for
  `valix.elmnt.local`. A pinned server certificate stops verifying when Valix
  renews it (current one expires 2029-11-19); replace and recheck the pin then.
- `VALIX_URL` can override the origin for an approved test environment; plain
  HTTP is accepted only for loopback tests.

## Read-only commands

```bash
valix racks                                   # racks, their trays, tray mapping revision
valix grants                                  # which operations the token may use, per rack
valix grants pd01 a03
valix job current-enumeration pd01 <job-id>   # progress and results of a started job
valix job enumeration pd01 <job-id>
valix job tray-vpd pd01 <job-id>
valix get /api/v1/enumeration/racks           # any documented GET under /api/v1/
```

Responses are JSON; `--timeout` is bounded to 1-60 seconds. The client is
**GET-only** and refuses paths outside `/api/v1/`.

- `valix racks` returns `{"racks": [{"rack", "trays", "mapping_revision"}]}`.
  A rack is what the UI and source call a *pod*. `mapping_revision` is the
  version of the rack's tray mapping (Settings); starts are tied to it so that
  a job never runs against a mapping edited underneath it.
- `valix grants` starts nothing: it looks up a job ID that cannot exist and
  reads `403` as "not authorized" and `404` as "authorized" for that rack and
  operation. Run it before proposing an operation.
- `valix job` polls a job that was started through the API. Job IDs are hex
  strings (32 lowercase hex characters in the source).

## Operations and action classes

| Operation | Route under `/api/v1/racks/{rack}/` | Effect | Class | Token grant |
|-----------|-------------------------------------|--------|-------|-------------|
| List racks | (`GET /api/v1/enumeration/racks`) | none | observe | any valid token |
| Read a job | `GET <operation>/{job_id}` | none | observe | that operation's grant |
| Check Current Enumeration | `POST current-enumeration` | Opens each selected tray's console, reads PCI config headers and compares them with the reference map. Writes nothing to the tray, but holds the rack's operation lock and the tray consoles while it runs. | touch | none beyond a valid token (as observed) |
| Run Enumeration | `POST enumeration` | Rescans PCIe and **programs switch registers** on the selected trays. Cannot be interrupted cleanly mid-command. | disturb | Run Enumeration |
| Tray VPD | `POST tray-vpd` | **Power-cycles one tray**. Last resort; no automatic retry or rollback. | disturb | Tray VPD (opt-in) |

None of these tests PCIe traffic; a matching inspection means the
configuration reads back as expected, nothing more.

## Hard rules

1. **Starts are not automated.** The client does not send `POST`. Do not start
   an inspection, Run Enumeration or power cycle with a generic caller unless
   the user names the rack and trays, confirms nobody else is using that rack,
   and asks for that specific operation in this conversation.
2. **Never guess a request body.** The `POST` schemas (`StartRequest`,
   `RunRequest`, `VpdRequest`) are defined only in `/api/openapi.json`, which
   needs a browser session; the token gets `401` there. Work from a copy the
   user saved from their browser (keep it as `references/openapi.json`). The
   field notes in [API v1](references/api-v1.md) come from the UI's internal
   handlers and are hints, not the contract.
3. **Unknown is never free.** `409` means the rack is busy or needs recovery
   inspection. Report it; do not retry in a loop, and never treat a failed or
   empty lookup as proof the rack is idle.
4. **Run Enumeration and Tray VPD need a separately stated reason.** Prefer
   the read-only inspection first. Tray VPD is for when BMC/COAP or a warm
   reboot is unavailable or insufficient, and the user says so.
5. **No `curl -k`, no token in argv.** With curl, pass
   `--cacert ~/.copilot-private/valix/ca.pem` and feed the header through
   `-H @-` on stdin.
6. Do not use the token, a copied session cookie or SSH to the deployment VM
   (`ppnphost`) to reach the internal UI API or the database without the app
   owner's or IT's explicit approval.

## Errors

| Status | Meaning |
|--------|---------|
| `401 Valid enumeration bearer token required.` | Missing, mistyped, revoked or expired token on a v1 route |
| `401 Sign in with Microsoft to continue.` | The path is not one of the seven v1 routes; it needs a browser session |
| `403 … is not authorized for this rack.` | The token lacks that operation's grant for the rack |
| `404 Unknown or disabled pod '<rack>'.` | No such rack; check `valix racks` |
| `404 Inspection not found.` | No job with that ID for this rack and operation |
| `400` | Validation failure, e.g. a stale mapping revision; re-read `valix racks` |
| `409` | Rack busy, another operation holds its lock, or recovery inspection is pending |
| `503` | Valix's database is unavailable |

The `401`, `403` and `404` rows were observed on the live service; `400`, `409`
and `503` are the server's conventions in the source.

## Beyond the token API

- **Web UI**: everything else (runs, collection campaigns, flashing, LTSSM
  analysis, UBB, database viewer, fleet, golden images) is done by the user in
  their regular browser.
- **Stored run data**: the Valix team reads it through a read-only PostgreSQL
  role rather than the HTTP API. Their skills live in the Valix repository
  under `.github/skills/` (`valix-data-export`, `valix-database-map`, `fetch`,
  `ask`); follow those, with the owner's approval for access.
- **Source**: `Elmnt-Internal/ip.infra.val.valix`. `main` is an empty
  template; the code is on `dev/emmanuel.zakharov`, and the deployed build can
  be newer than anything pushed.

## Related skills

- `sat` — setup inventory and allocations; same token and certificate-pin
  layout under `~/.copilot-private/`.
- `machine-pilot` — direct work on lab machines; its observe/touch/disturb
  classes are the ones used above.

## References

- [API v1](references/api-v1.md) — routes, verified responses, what each
  operation does on the hardware, unverified request-body notes.
- [Internal UI API](references/internal-ui-api.md) — session-only routes,
  which requests touch hardware, RBAC, source map.
