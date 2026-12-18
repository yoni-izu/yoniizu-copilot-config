# Valix Enumeration API v1

"Valix Enumeration API" 1.0.0 (OpenAPI 3.0). Swagger UI is at `/api/docs` and
the document at `/api/openapi.json`; **both need a browser session**. A bearer
token is accepted on the seven routes below and nowhere else.

Sources for this page, in order of trust:

1. **Live** — read-only calls made with a token on 2026-12-17.
2. **Docs** — the Swagger page as saved from a signed-in browser the same day
   (operation list and summaries; request and response schemas were collapsed).
3. **Source** — the UI's internal handlers on branch `dev/emmanuel.zakharov`
   (2026-12-08), which predate the v1 API. v1 most likely wraps the same
   managers, but its request and response shapes are not confirmed.

## Routes

| Method | Path | Summary (docs) |
|--------|------|----------------|
| GET | `/api/v1/enumeration/racks` | List racks and their current tray mapping revisions |
| POST | `/api/v1/racks/{rack}/current-enumeration` | Start an actual read-only rack inspection |
| GET | `/api/v1/racks/{rack}/current-enumeration/{job_id}` | Get inspection progress and results |
| POST | `/api/v1/racks/{rack}/enumeration` | Start standard Run Enumeration |
| GET | `/api/v1/racks/{rack}/enumeration/{job_id}` | Get Run Enumeration progress and results |
| POST | `/api/v1/racks/{rack}/tray-vpd` | Start a last-resort power cycle on one tray |
| GET | `/api/v1/racks/{rack}/tray-vpd/{job_id}` | Poll power-cycle progress and verification |

Schema names in the document: `Error`, `HexId`, `Tray`, `TraySelection`,
`Rack`, `StartRequest`, `RunRequest`, `VpdRequest`, `VpdJob`, `Job`,
`JobResult`, `TrayResult`, `Jbog`, `Endpoint`.

Docs, verbatim: "Check Current Enumeration inspects the rack. Run Enumeration
rescans PCIe and programs switch registers. Tray VPD is a last-resort power
cycle with a separate opt-in rack grant. Run defaults to all racks enabled at
issuance for authorized issuers. Either grant can be limited to specific racks
or disabled. Existing token scopes are unchanged. None of these operations
tests PCIe traffic." And for the inspection: "Executing the POST starts an
actual read-only inspection of the selected rack trays. … Submit only when you
intend to run the inspection."

## Verified responses (live)

`GET /api/v1/enumeration/racks`

```json
{"racks": [{"rack": "pd01", "trays": [0, 1, 2, 3], "mapping_revision": 1}]}
```

One entry per rack; `trays` lists the tray numbers configured for it (a rack
can have fewer than four).

| Request | Response |
|---------|----------|
| Any v1 route, no token or an invalid one | `401 {"error": "Valid enumeration bearer token required."}` with `WWW-Authenticate: Bearer` |
| Any other path with a valid token (`/api/openapi.json`, `/api/docs`, `/api/auth/session`, `/api/pods`, `/api/v1/racks`) | `401 {"error": "Sign in with Microsoft to continue."}` |
| `GET …/current-enumeration/{unknown id}` | `404 {"error": "Inspection not found."}` |
| `GET …/enumeration/{any id}` without the grant | `403 {"error": "Run Enumeration is not authorized for this rack."}` |
| `GET …/tray-vpd/{any id}` without the grant | `403 {"error": "Tray VPD is not authorized for this rack."}` |
| `GET /api/v1/racks/{unknown}/…` | `404 {"error": "Unknown or disabled pod '<rack>'."}` |

The grant is checked before the job lookup, which is what `valix grants`
relies on. Errors are always `{"error": "<message>"}`.

No `POST` has been sent to this API from this skill, and no job result has
been read yet. Update this page when either happens.

## What each operation does (source)

### Check Current Enumeration — `valix/actions/current_enumeration.py`

For each selected tray, in order: take the rack's operation lock, open the
tray's UART console through the rack's console host (requires an idle root
prompt), verify tray identity, record the kernel `boot_id`, then for each of
the four switch controllers run `lspci` and dump the first 64 bytes of every
device's PCI config space. The capture is compared with the reference address
map: upstream and downstream bridge bus links, memory/bus-master enables,
bridge windows, endpoint presence and BAR0 address and type. `boot_id` is read
again at the end; a change invalidates the tray's capture.

Nothing is written to the tray and no BAR sizing probe is done. It still
occupies the tray consoles and the rack's operation lock, so it conflicts with
any other Valix operation on that rack and with anyone using those consoles.

Job shape in the source: `status` goes `queued` → `running` → `completed`
(no errors), `partial` (some errors), `failed`, or `interrupted` (the app
restarted mid-capture). `stage` is a human-readable progress line. `rows` has
one entry per expected port with `match` `Yes`/`No`, `bdf`, `observed_bar`,
`command`, `bridge` and `details`; unexpected endpoints get their own rows.
`errors` lists tray-level problems, `evidence` the captured files with
SHA-256, and `traffic_status` is always `not_tested`.

Caveats the app attaches: BAR size is reference-only; ELS/OAM/die labels are
configured topology attribution, not hardware identity proof; the address
maps originated on pd02 and other racks' placement is not independently
certified.

### Run Enumeration — `valix/actions/enumeration.py`

Runs the vendored P2P runner on the selected trays over the same console
transport: preflight (identity, mounts), optional tool install, PCIe rescan
and switch-register programming, then readback. The internal action has modes
`preflight`, `execute` and `install`; rescan or programming requires explicit
confirmation flags, and programming additionally an acknowledgement that the
address map's provenance is unverified for racks other than pd02.

A command in flight cannot be interrupted with Ctrl-C: an immediate stop
closes the console bridge and leaves the outcome unknown, which latches a
recovery record that blocks further work on the tray until someone inspects
it. A kernel panic is detected from console output and stops all input.
Terminal states: `completed`, `partial`, `failed`, `stopped`,
`needs_attention`. The pass criterion is a count: 256 matched endpoints for a
full rack. It says nothing about traffic.

### Tray VPD — `valix/actions/tray_reboot.py`

Verifies the tray's console, MAC and identity, records `boot_id` and uptime,
then issues two `i2cset` writes (device `0x75` behind the SoC I2C mux) that cut tray power. It
watches the tray's USB console disappear and return, waits passively for a
root prompt (up to six minutes), and accepts the result only if the returned
console shows a new `boot_id` and a fresh uptime. The command is committed
once: no automatic retry, no rollback. A cycle that was attempted but not
verified sets `recovery_required` and quarantines the rack's operation lock
until inspected. It refuses to start while a flashing recovery record exists.

App caveat: "Disruptive, last-resort power loss. Prefer BMC/COAP or a warm
reboot when sufficient. No external workload, flash or reset work may be
active."

## Request bodies — unverified hints (source)

These are the bodies the **internal** UI routes accept. Use them only to
understand an error message or to read the real schema faster; send nothing
built from this section. Validation happens before any hardware contact, and
unknown fields are rejected.

| Internal action | Fields |
|-----------------|--------|
| current-enumeration | `trays` (non-empty list of distinct ints 0..3), `revision` (must equal the rack's current mapping revision), optional `request_id` (32 lowercase hex) |
| enumeration | `trays`, `mode` (`preflight`/`execute`/`install`), `revision` or `mapping_revision`, `tray_execution` (`serial`/`parallel`), optional `steps`, `label`, `request_id`, `expected_bundle_release`; confirmations `confirm_program`, `acknowledge_config_provenance`, `confirm_install` |
| tray-vpd | exactly `trays`, `revision`, `mode`, `request_id`, `confirm_vpd: true`, `last_resort: true` |

In the source `request_id` makes a start idempotent: repeating it with the
same body returns the existing job, and with a different body is rejected. A
`username` field exists internally and is overwritten with the signed-in
identity; how v1 attributes a job to a token is not known.

## Completing this page

Ask the user to open `https://valix.elmnt.local/api/openapi.json` in their
signed-in browser, save it, and attach it. Store it as
`references/openapi.json`, replace the hints above with the real schemas, and
only then consider adding start commands to the client, each with an explicit
rack confirmation.
