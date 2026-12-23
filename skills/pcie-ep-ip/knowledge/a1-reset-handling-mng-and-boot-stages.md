# A1 PCIe EP reset handling — mission mode (mng), boot after a PSoC reset, consecutive resets

- **Recorded:** 2026-12-22
- **Status:** Verified from FW source (main, 2026-12-22) + board confs/DTS; RTL points paraphrased from Neo (A1 mirror snapshot 2026-12-16); items marked *(inferred)* are not directly verified; one item is an owner statement
- **Tags:** a1, iridium, el_arm_a1_asic, reset, warm reset, perstn, hot reset, flr, wdt, platform reset, psoc reboot, el_reset, el_pcie_ep_reset, fla_runtime, primeboot, mng, mission mode, consecutive resets, back-to-back resets, config retry, crs, pf_done, flr watchdog, phy fw stage, phy fw deploy, piw staging sram, link_dn_ctrl, reset epoch, relink_on_perstn, suppress_psoc_warm_rst, early cleanup, cm7 halt

## Scope / Question

How does the PCIe EP driver behave on resets on A1 ASIC (`el_arm_a1_asic`): (a) while the
MANAGEMENT app runs ("mission mode"), (b) during the boot chain FLA.ROM → FLA.RT → PRIMEBOOT →
MNG after a reset that rebooted the PSoC, (c) on two consecutive resets.

## Findings

### 1. Design in one sentence

On A1 ASIC every reset the PCIe side cares about (WARM/PERSTn, HOT, FLR, also WDT and PLATFORM)
reboots the PSoC/MuC through the ROM. The EP driver does no in-place recovery in mng; FLA.RT
redoes the PCIe work on the next boot, branching on the HW-latched last reset cause.

### 2. Reset component masks (DT, `el_arm.dts` l.471-549)

| Type | Controller + PPW (comp 16) | PIW (comp 18) | PSOC (comp 24) |
|------|----------------------------|---------------|----------------|
| WARM (PERSTn) | reset | reset | reset |
| HOT, FLR, PLATFORM | kept | kept | reset |
| WDT | kept | reset | reset |
| HARD | — | — | kept |

SEs are never reset. `RST_TYPE_CFG` and `UNIT_RST_EN` are POR-only registers: programmed once
after power-up, they hold until the next power cycle. Out of POR, HOT/FLR/DEBUG are HW-masked;
PrimeBoot is the first stage that unmasks them on all dies (FLA.RT has
`EL_RESET_ENABLE_AT_INIT=n`). The ROM re-arms warm reset (PSOC bit, RE_BOOT, unmask) on die 0 on
every boot (`fla_rom/src/common.c` l.701-737).

### 3. Mission mode (mng)

- Init (PRE_KERNEL_1): register the el_reset callback (WARM, FLR), arm the PERSTn-rise IRQ, run
  bring-up. The link is already up from FLA.RT, so link init is skipped; PHY deploy is compiled
  out (`EL_PCIE_EP_PHY_FW_DEPLOY=n`). BAR map, drain cfg and SEI unmask are programmed. Config
  retry is held during bring-up unless this is an FLR boot, and released at APPLICATION level
  (`el_pcie_ep_flr_ready_init`).
- Any reset event: el_reset ISR → breadcrumb, DSM notify, PRE callbacks, halt engines, CM7 parked
  in WFI with IRQs locked (`EL_RESET_EARLY_CLEANUP=y`). No POST callback, no wait. HW then resets
  per the mask and the ROM boots.
- EP PRE callback: WARM → epoch++ and clear state bits (moot, CPU reboots); FLR → hold config
  retry (`set_config_ready(false)`), PF_DONE is left to FLA.RT; other types ignored.
- The runtime PERSTn path (deferred workqueue, epoch, IN_PROGRESS, coalescing) is built but
  dormant: `EL_PCIE_EP_RESET_SUPPRESS_PSOC_WARM_RST=n` on A1 ASIC.
- Hot reset: FW writes `LINK_DN_CTRL` at link-up with both delay-link bits cleared (no DT sets the
  props), so the LTSSM enable is not cleared and HW retrains by itself *(inferred from the CSR
  write + Neo's description of the clear conditions)*. The SPI handler
  (`handle_post_hot_reset`) is not delivered on ARM A1 ASIC mng: no DTS names `intr_pcie_spi` and
  `EL_IRQ_MON` is only set on `el_host_*` boards.
- WDT reset resets the PIW but not the controller: link stays up, FLA.RT does nothing for PCIe,
  mng reprograms the PIW in its bring-up *(inferred from masks + code paths)*.

### 4. Boot after a PSoC reset — FLA.RT by last reset cause (`fla_runtime/src/pcie.c`, `main.c`)

| Cause | FLR ack | Wait PERSTn | Stage PHY FW | Start EP (deploy + LTSSM) |
|-------|---------|-------------|--------------|---------------------------|
| POR | — | yes | yes | yes |
| WARM | — | yes | yes (redundant, see below) | yes |
| HOT | — | yes | no | yes; deploy self-skips (PHY CCMs loaded, CPU running) |
| FLR | arm callback → PF_DONE → release retry | yes | no | no |
| WDT / PLATFORM / other | — | yes | no | no |

- FLR completion runs right after device init, before the image loader, to beat the FLR watchdog
  (HW default ≈ 99.6 ms). Non-fatal on failure: the watchdog completes the FLR.
- PERSTn wait: 1 ms busy-wait poll, 50 s timeout on A1 ASIC. Timeout → `-ETIMEDOUT` → recovery
  with `PCIE_LINK_FAIL`; the PCIe recovery interface is disabled there and the PERSTn IRQ is not
  armed, so no link until the next reset *(last part inferred)*.
- FLA.RT is single-threaded: bring-up runs inline / in interrupt context, link validation is a
  stub, and the "LINK_UP_DONE" progress bit means LTSSM enable was issued, not L0.
- Handoff call (`el_pcie_ep_reset_prepare_handoff`) is a no-op re-write on A1 ASIC.
- PrimeBoot: no EP/PIW/DWC driver (only the L0 watch), no EP reset callback. It runs el_reset
  with unmasking on all dies.
- mng: see section 3. On non-FLR boots the host sees a config-retry window during mng init.

**PIW staging SRAM (owner statement, 2026-12-22):** the staging SRAM survives a warm reset; the
re-stage FLA.RT does on WARM is unnecessary and FW has an action item to optimize it. The driver
comments (`el_pcie_ep_phy.c` l.288-305, `el_pcie_ep_internal.h` l.84-87) agree; the FLA.RT comment
at `pcie.c` l.281-285 is the outlier. SRAM retention is not verifiable from RTL via Neo.

### 5. Two consecutive resets

1. Second reset while the first ISR runs or the CM7 is parked: FW never sees it. All reset IRQs
   and the PERSTn IRQ are NVIC priority 0 (no preemption), el_reset has no re-entrancy state. The
   HW reset manager keeps one request state per type and runs accepted resets in order (Neo). The
   next boot branches on the last latched cause only. Example: FLR followed by HOT or WDT → FLA.RT
   does not signal PF_DONE, the FLR watchdog completes it, mng logs "FLR cause latched at boot".
2. Second PERSTn/warm during FLA.RT, PrimeBoot or mng: all three have the el_reset warm ISR →
   reboot again, full idempotent restart. No repeat counter or limit.
3. PERSTn held low longer than 50 s: recovery path as in section 4.
4. Uncovered windows: (a) POR → PrimeBoot, HOT/FLR HW-masked, an FLR completes via watchdog only;
   (b) PrimeBoot and WDT/PLATFORM-cause FLA.RT boots have no EP callback, an FLR there is not held
   in config retry and relies on the next boot's PF_DONE or the watchdog; (c) `irq_lock` across the
   FLA.RT → PrimeBoot jump until PrimeBoot's el_reset init — HW behaviour for a reset there not
   determined.
5. HW PHY-FW copy engine (Neo): single pending latch on PERST deassertion; a second assertion
   mid-copy aborts and the next deassertion re-pends; several deassertions coalesce; very short
   pulses can be missed; a PIW reset clears latch and FSM. On A1 warm resets the PIW, so the FW
   redeploy is what counts.
6. Runtime path (boards with `SUPPRESS_PSOC_WARM_RST=y`: A1 Palladium; A2 Palladium/Protium with
   `RELINK_ON_PERSTN=y`): epoch + IN_PROGRESS + re-loop + work coalescing handle back-to-back
   PERSTn. But since ip/psoc `28de852` (2026-10-19) el_reset never delivers WARM POST on a HW warm
   reset, so `PIW_DEASSERTED` is only re-set through `RELINK_ON_PERSTN`; without it the runtime
   bring-up cannot complete *(inferred consequence)*.

### 6. RTL points (Neo, paraphrased)

- Host PERSTn enters the PSOC manager as the warm-reset input; the PERST forwarded to PCIe
  defaults to a reset-unit output, not the raw pad.
- `link_req_rst_not` drives the PSOC hot-reset indication; FLR mode 0 sends an indication to PSOC.
- Controller + PPW share one reset-manager output, PIW has its own.
- PEP_CTRL core/aux CSR banks reset from the PEP power-up reset, not from the controller PERST.
- RTL does not show the PIW held in reset merely because the physical PERSTn is low; that depends
  on reset-manager programming (the FLA.RT comment claims it is held).
- Not established from RTL: SRAM retention, DWC sticky internals, PHY CCM survival, MSI-X GW
  reset, eFuse PRST mask.

### 7. Stale comments found

`fla_runtime/src/common.c` l.339-344, fla_runtime A1 overlay l.121-123, primeboot conf l.79-82 and
l.89-92, `el_reset_api.c` l.410-418, early-cleanup Kconfig help, `el_reset.c` l.377-382 (says hot
reset resets the PCIe domain; the hot mask keeps PCIE and PCIE_IF).

## Sources

- FW root `projects/iridium/main/ref_01/fw` (main, 2026-12-22). HEADs: `ip/pcie/ep` 038dc01,
  `ip/psoc` 8f71488, `zephyr_apps/fla_runtime` 119904e, `zephyr_apps/primeboot` 364440c,
  `zephyr_apps/mng` 5744d1d, `baremetal/fla_rom` f9f78aa.
- `ip/pcie/ep/drivers/el_pcie_ep/el_pcie_ep_reset.c` (callback l.223-251, post-reset l.64-115,
  try l.149-172, init l.286-309, perstn l.335-357, FLR arm/release l.359-406, handoff l.408-427).
- `el_pcie_ep.c` (bring-up l.635-709, post cfg l.737-755, flr_ready_init l.757-770, start_dev
  l.897-956); `el_pcie_ep_link.c` l.150-204; `el_pcie_ep_phy.c` l.32-45, l.126-235, l.288-305.
- `snps_ep_ctl/dwc_ep_ctl.c` (LINK_DN_CTRL write l.1994-2012, DT props l.3200-3201, SPI IRQ
  connect l.3135-3157, FLR done l.1174-1212, FLR init l.1214-1242).
- `el_piw/el_piw_spi_tree.c` l.287-288, l.371-388.
- `zephyr_apps/fla_runtime/src/pcie.c` (wait l.160-193, FLR complete l.233-267, linkup l.269-348),
  `src/main.c` l.73-150, `src/common.c` l.339-379; `zephyr_apps/primeboot/src/common.c` l.225-243.
- `ip/psoc/drivers/el_reset/el_reset_isr.c`, `el_reset.c` l.177-273, Kconfig l.55-72.
- `proj_infra/boards/arm/a1/el_arm.dts` l.471-549; `el_arm_a1_asic_defconfig:16`; app board confs
  for `el_arm_a1_asic` (fla_runtime, primeboot, mng).
- Commits: ip/psoc `28de852` (2026-10-19); fla_runtime `5e12c07`, `b316b76` (IPPCIESW-672),
  `adf865c`, `77f86ae`, `72de8cc` (IPPSOCSW-1425).
- Neo (`neo-ask --chip a1`, mirror snapshot 2026-12-16): `ip.pcie.rtl@3afb4114`
  (`pep_macro/rtl/pep_hot_rst_handler.v`, `pep_flr_handler.v`, `pcie_iip_device_wrap.v`,
  `piw_macro/rtl/fw_sram_copy_handler.v`), `ip.psoc.rtl@a7db9ccc` (`psoc_boot/rtl/boot_pkg.v`,
  `psoc_boot_rst_in_stg.v`, `psoc_boot_rst_ctrl.v`, `slow_io/rtl/psoc_slow_ios_wrap.v`),
  `project.iridium.rtl@d1462076` (`fullchip/rtl/a1_chip.v`).
- Owner statement (FW lead, 2026-12-22): PIW re-staging on warm reset is unnecessary; FW action
  item to optimize.
