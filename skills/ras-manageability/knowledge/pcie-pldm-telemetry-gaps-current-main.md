# PCIe PLDM telemetry gaps — current A1 firmware and A2 design

- **Recorded:** 2026-12-22
- **Status:** A1 middleware/configuration and A1/A2 RTL/CSR verified; A2 intent verified from Chip Management spec and board configs; deployed images not verified
- **Tags:** pcie, scale-up, pldm, telemetry, link width, ltssm, per-lane counters, equalization, ctle, ffe, a1, a2

## Scope

Check the reported gaps in PCIe EP and Scale-up (SE/C2C) telemetry over PLDM, distinguishing standard middleware attributes, OEM diagnostics, lower-level access, and A2 design intent.

## Findings

### A1 current FW source

- The A1 ASIC MNG board config enables MCTP mailbox, middleware, SU providers, and the OEM LTSSM/equalization commands (`project.iridium.sw.fw.psoc_mng@bea71b2`, `zephyr_apps/mng/boards/el_arm_a1_asic.conf`).
- EP middleware has per-link current/max width, speed/generation, status, and a selected set of RAS-DES and aggregate error counters (`ip.mng.sw.fw@349cf8c`, `subsystems/pcie/pcie_subsystem.c`). Its standard status provider maps the controller's boolean to PLDM Connected/Disconnected (`subsystems/pcie/pcie_providers.c`, `pcie_link_info_to_pldm`).
- SU `SuLinkStatusL0..31` providers exist. They map `status.link_up` to Connected/Disconnected. No `SuLinkWidth*` middleware attribute/provider was found; `SuLinkSpeedCurrentLx` reports bandwidth calculated from the SE API's speed and width. The underlying `el_se_get_port_link_status_flat()` already returns negotiated/max width and raw LTSSM state (`ip.se.sw.fw@1bf07fa`, `drivers/scale_engine/el_se_orch.c`).
- SU middleware exposes a selected per-port counter set (receiver, bad-packet, retry-TLP, framing, outbound-write-TLP, and L0-to-Recovery, plus AER counts). EP middleware similarly exposes selected per-link RAS-DES counters and error classes. Neither standard middleware set is per-lane. The EP generic RAS-DES getter used by middleware hardcodes lane 0, although its lower-level event-counter read accepts a lane. The SE per-port event-counter reader also passes lane 0.
- A1 has a separate PLDM OEM `OemPcieLtssmLogger` path. Its config and callback are eFuse-gated; the read-next response contains a state, reason, timestamp, and more-available flag. This is transition-history logging, not a live LTSSM-state PDR.
- `OemPcieEqualization` is configured, but the current MNG implementation assigns the no-backend stub to both EP and Scale-up. On hardware it returns PLDM unsupported; the native no-hardware test path returns “not attempted”/synthetic success and stores no state. It is not a PHY-parameter telemetry source.
- The PCIe PHY generated register-name header contains CTLE/FFE-related names, but names alone do not prove a supported, semantically decoded read path.

### A1 hardware-level evidence

- Neo's A1 EP CSR review found lane-selected RAS-DES event-counter registers (`ip.pcie.csr@d4a0746d`, `PF0_RAS_DES_CAP.yml`, `EVENT_COUNTER_CONTROL_REG` / `EVENT_COUNTER_DATA_REG`). This establishes raw per-lane EP counter selection, not an existing PLDM API.
- The same EP review found per-lane read-only `CTLE_DLEV` status, a PMD first-bit-error monitor counter, and controller EQ-status fields for adaptation status/EQ results/coefficient information/FOM. It did **not** establish direct live analog CTLE/FFE tap-value readback. The EP PHY mirror also has a lane-indexed vendor-SDK adaptation-read helper, but it is not in the driver's listed build sources and no integration caller was found. These are not supported management APIs.
- SE/C2C CSR review found a lane-selected PRBS loopback test counter, not a general per-lane error total, and no equivalent A1 CTLE/FFE/adaptation readback. A separate A1 FW diagnostic path reads per-lane FEC-correction counters. Neither this diagnostic data nor the PRBS counter is a standard PLDM per-lane error attribute.
- A2 EP and SE have a raw, per-lane eFEC CSR window with 16 read-only `CNT_LANE_ERROR` counters. Their PCIe7 PHY CSR map includes per-lane FFE factor fields, CTLE training/tuning fields, and adaptation status. This confirms lower-level read capability for these mapped fields and lane error counts, but not a complete/live adaptive-coefficient snapshot or a supported FW/PLDM query API.
- These are selected diagnostic/raw interfaces, not proof that every counter can be split by lane or that values are live/coherent snapshots. Keep standard middleware coverage separate from low-level diagnostic capability.

### A2 design and source configuration

- Chip Management spec `hw-a2@4d4d610`, §§16.10–16.11 (Tables 16-10/16-11), describes EP status as high-level LinkUp/LinkDown/Training/Starting and includes EP current/max width. For SU it describes status, current bandwidth, and selected per-port counters, but no separate SU link-width attribute. These are design-intent tables, not proof of an enabled A2 PLDM image or the exact A1 customer contract.
- The same spec's §17.1.3 describes per-lane margin and BER measurements “where supported”; that is a diagnostic margin tool, not evidence that normal PLDM counters are per-lane.
- The A2 generated attribute database contains EP width and SU status/speed names but no `SuLinkWidth*` entry. The A2 MNG board configurations examined disable MCTP/OOB PLDM; some test configurations enable SE while retaining the PLDM disablement. No deployed A2 image was checked.
- A2 raw lane-level PHY/eFEC access is established by the cited Neo RTL/CSR snapshot, but no A2 FW/PLDM implementation was inspected; do not equate CSR availability with telemetry availability.
- Exact A1 Manageability v0.6 and vendor PHY manuals were not verified in the approved Git source catalog. Use the Chip Management spec only as working design intent, not as a substitute for either authority.

## Assessment / Follow-up

1. The “no Scale Engine link status” claim is **not correct for current A1 middleware**; the missing separate SU width field is real. A2 design also has SU status/speed intent but no width field, and the inspected A2 MNG configs do not expose an active PLDM path.
2. “Status is on/off” is **substantially correct for standard A1 telemetry**: it reports Connected/Disconnected, while the separate OEM logger provides transition records. The A2 spec asks for richer high-level states, not necessarily every raw LTSSM encoding.
3. Partial counter coverage and no per-lane PLDM attributes are **confirmed**. Selected per-lane diagnostic counters exist below PLDM: A1 EP RAS-DES/PMD, A1 SE PRBS/FEC diagnostics, and A2 EP/SE eFEC lane counters.
4. No standard CTLE/FFE telemetry is present. A1 EP has limited lane-level status/readback and an unintegrated SDK helper; A2 exposes raw per-lane PHY CSRs for FFE/CTLE-related fields and adaptation status. Neither establishes complete adaptive-value semantics or a supported PLDM API. The configured A1 OEM equalization command has no production backend.

## Sources

- FW: `ip.mng.sw.fw@349cf8c` — `subsystems/pcie/pcie_subsystem.c`, `subsystems/pcie/pcie_providers.c`, `subsystems/su/su_subsystem.c`, `services/el_oob/src/el_oob.c`, `services/el_oob/src/el_oob_oem_hw_ltssm.c`, `services/el_oob/src/el_oob_oem_hw_pcie_eq.c`.
- FW: `ip.se.sw.fw@1bf07fa` — `drivers/scale_engine/el_se_orch.c`; `ip.pcie.sw.fw.ep@6d93233` — `drivers/snps_ep_ctl/dwc_ep_ctl.c`, `drivers/snps_ep_ctl/dwc_ep_ras_des.c`; `ip.pcie.sw.fw.phy@531aaea` — `include/phy_reg_names.h`.
- Config/DTS: `project.iridium.sw.fw.psoc_mng@bea71b2`; `project.iridium.sw.fw.infra@63dad716` — A1/A2 middleware attributes and A1 PLDM state PDRs.
- Spec: `Elmnt-Internal/project.atlantic2.hwarch.specs`, `hw-a2@4d4d610`, `specs/manageability/chip-management/chip-management.md`, §§16.10, 16.11, 17.1.3.
- Neo A1 EP: `ip.pcie.csr@d4a0746dabc60128a37f11ab3fbe01fdd50c49be`, `yml/ppw_macro/EL_PMD_PMD_LANE_0.yml` and `yml/pep_macro/PF0_RAS_DES_CAP.yml`; `ip.pcie.csr@10bb3e2286f7ec8705816f3a29a68638d73f5ee9`, per-lane `CTLE_DLEV` and `CP_PM_FIRST_BIT_ERROR_COUNT`; raw access only, not a FW/PLDM contract.
- Neo A1 SE: `ip.se.csr.iridium@31bfc0c7cf6c113cc1a423d4cb12b735deba0edc`, `PRBS_LOOPBACK_TEST_ERROR_COUNTER_LANEX`; `ip.se.sw.fw@673892f8f717008bf9c2af866586a693177dc21b`, diagnostic per-lane FEC reads.
- Neo A1: EP PHY/RTL evidence from `ip.pcie.rtl@3afb411478d16490c0dcbada41bf040d19d0688f`; driver and shell evidence is not a standard PLDM contract.
- Neo A2: `project.atlantic2.csr@290d8b0eebe26ae301ed78ef11a931c5bf58b72d`, `yml/pcie_phy/EL_REGMAP_PCIE7.yml` and `scripts/headers/el_regmap_pcie7_regs.h`; `ip.pcie.rtl@1949b24824c1695ed7ee918fe437ac6dc600f817`; `project.atlantic2.rtl.eip_pcie@68d432e73d0b70189fbbba7d2d54f49065c0aa40`; `ip.se.rtl@1dec4a82d132c0ef7dcfafa9bd6666429f734dee`; A2 eFEC lane counter map/read windows verified, FW/PLDM mapping not verified.
- Neo A2 snapshot: `2026-12-21T15:53:25Z`. The cited RTL/CSR results establish hardware-facing paths only; live-versus-latched semantics and supported PLDM exposure remain unverified.
