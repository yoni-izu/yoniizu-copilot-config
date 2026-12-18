# PHY FW versions in use — PCIe EP, SU (C2C) and D2D (snapshot)

**Status:** Verified from manifest + FW sources (`project: iridium`, manifest revision
`main`, manifests commit `dd2c7b69d9`; remote `main` re-checked the same day via `gh api`).
Vendor blobs themselves were **not** opened (S3 returned 403 from the workstation role, no
extracted drop on disk), so the PCIe version word is taken from an FW constant, not the blob.
**Recorded:** 2026-12-18 — this is a **dated snapshot**; re-read the manifest before quoting it.

## Answer (2026-12-18, `main` and `iridium_release_0.9.1`)

| IP | Vendor FW | Drop id (manifest) | Exact version |
|---|---|---|---|
| PCIe EP PHY (A1) | Synopsys PCIe6 PHY FW | `7.0.127_Elemental_Labs` | **7.0.127**; ICCM trailer word `0x07007F00` = `7.0.127.00` |
| SU / C2C PHY (A1) | same image as EP | — (no SU artifact) | same: **7.0.127** / `0x07007F00` |
| D2D PHY (A1 silicon, asic/onix) | Alphawave AresCore MCU FW | `eland_regression_OOB_1102_b5b1129` | build fingerprint **`0x0B5B1129`** |
| D2D A1 palladium | — | `1p0p5` | — |
| D2D A2 palladium | — | `a2_pld_1110_98874963` | — |

No A2 PCIe7 PHY FW artifact exists in the manifest (only the A2 D2D palladium drop).

## Where each number lives

- **Manifest** `ip.infra.sw.manifests` → `projects/iridium/<branch>/psoc-fw-ci.xml`, artifacts
  `external_phy_pcie_fw`, `external_phy_d2d_fw`, `external_phy_d2d_fw_a1_asic`,
  `external_phy_d2d_fw_a1_palladium`, `external_phy_d2d_fw_a2_palladium`. Mechanics of a bump:
  [phy-fw-artifact-bump.md](phy-fw-artifact-bump.md).
- **PCIe version word format**: `0xMMmmPPBB`, printed `M.m.PP.BB` — second-to-last ICCM word
  (8 bytes from the end), ahead of the build-date word. `ip/pcie/phy/include/dwc_pcie6_phy.h`
  (`DWC_PCIE6_PHY_FW_VER_FMT`), `ip/se/drivers/scale_engine/el_se_internal.h`
  (`EL_SE_PHYFW_VER_FMT`, `SE_PHYFW_VERSION_FROM_END`).
- **`0x07007F00` for 7.0.127**: `SE_PHYFW_OVERRIDE_FW_VER` in `el_se_internal.h` (the fw_cfg
  workaround is keyed to that trailer word).
- **SU shares the EP image**: `ip/se/drivers/scale_engine/el_se_phyfw.c` header comment and
  `zephyr_apps/mng/boards/el_arm_a1_asic.overlay` — `phyfw-iccm-src` / `phyfw-dccm-src` point at
  die 0's PIW PHY ICCM/DCCM staging copy. SE reads the version from the same ICCM trailer.
- **D2D**: `CONFIG_EL_D2D_MCU_FW_FINGERPRINT` default `0x0B5B1129`
  (`ip/d2d/drivers/fw/Kconfig.el_d2d_manager`); `ip/d2d/include/aw_d2d_cfg_data.h` names the drop;
  embedded asic blob label `eland_regr_OOB_1102_b5b1129-6193575a` (`d2d_mcu_fw_asic.c`; suffix =
  sha256 prefix of the image), palladium blob `palladium-4d5e56d8`.

## History (main manifest)

- 2026-11-03 `fcc058fdb3` — PCIe PHY FW → `7.0.127_Elemental_Labs` (was `2.63a_cust4_patch0d`).
- 2026-11-09 `89db597292` — D2D PHY FW → `eland_regression_OOB_1102_b5b1129` (IPD2DSW-242).
- 2026-11-10 `f758efefc5` — per-project D2D artifacts added (MODINFRASW-476).

## Are these vendor-official numbers?

- **PCIe: Synopsys uses two separate numbering schemes — both are vendor-official.**
  - *PHY release package* (IP + SDK + FW binaries): `2.63a_cust4_patch0c` — readme in the vendored
    SDK says "PCIe6 X4 PHY G2 NS for TSMC 5FF 1.2V, Release 2.63a_cust4_patch0c, May 14, 2026,
    Patch release - EL".
  - *Firmware build* inside it: `.fw` header `// FW = 4.6.04.00`; ICCM trailer word `0x04060400`,
    date word `0x080507EA`, tag string `FW-4-6-04-00-20260508-112056-CL13705292-RELEASE`
    (`sdk/.../2.63a_cust4_patch0c/pmd/include/dwc_pcie6_x4_ns_PCIE6V2_v.fw`). This confirms the
    `M.m.PP.BB` trailer format from a real vendor blob.
  - `7.0.127` is a number of the second kind (delivery archive `FW7.0.127_Elemental_Labs.tar`).
    Which `2.63a_…` PHY release it belongs to, if any, is **not recorded** in the tree or manifest.
    Its `.00` build byte / `0x07007F00` comes from an Element constant, not from the blob.
  - **Package ↔ FW build map (2026-12-18):** `2.63a_cust4_patch0c` → FW `4.6.04.00` (blob-verified);
    `2.63a_cust4_patch0d` → FW `6.0.164` (secondhand: `ip.infra.val.sve#135` says the 6.0.164
    maps are the "patchd IP-XACT maps"; blob not opened); current `7.0.127_Elemental_Labs` → FW
    `7.0.127`, **no release-package number recorded anywhere** (manifest, tree, PRs
    `ip.infra.sw.manifests#57896`/`#57521`, `ip.se.sw.fw#280`, `ip.pcie.sw.fw.ep#465`). It looks
    like a FW-only Synopsys delivery (`FW7.0.127_Elemental_Labs.tar`, with `iccm.xml`/`dccm.xml`),
    not a `2.63a_…` PHY release — inference from naming. The in-tree SDK stays at patch0c.
- **D2D: no vendor release number.** `eland_regression_OOB_1102_b5b1129` is an Alphawave build
  id (fingerprint = `build.fingerprint` in the vendor's `*_struct_info.json`); earlier drops were
  SDK-numbered (`eland-88ce7-sdk-1.1.1`). Element shortened the unpacked dir to
  `eland_regr_OOB_1102_b5b1129` to fit the 31-byte version string (manifest commit `89db597292`).
  No version string is embedded in the vendored blob.

## Caveats

- `7.0.127` is the **PHY firmware** version. `2.63a_cust4_patch0c` (vendored SDK dir) is the
  PHY **IP/SDK** release and does not move with the FW drop.
- 7.0.127 is unstable at Gen6 on the A1 EP → Gen5 cap (IPPCIESW-689), see
  [ep-link-speed-config.md](ep-link-speed-config.md).
- Runtime check: PHY diag shell prints packaged / artifact / running versions; D2D shell prints
  the LDATA fingerprint against the expected one.
