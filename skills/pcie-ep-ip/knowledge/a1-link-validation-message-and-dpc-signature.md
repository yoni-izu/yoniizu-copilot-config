# A1 EP "link training FAILED" validator and the host-side DPC containment signature

- **Recorded:** 2026-12-16
- **Status:** Verified from FW source + lab logs (sled case); desktop (dsk76) case still open
- **Tags:** a1, link validation, link training failed, ltssm, polling.compliance, disabled, dpc, containment, switch downstream port, acs violation, drs, cold reset, d3cold

## Scope / Question

What does `dwc_ep_ctl: PCIe link training FAILED: smlh_link_up=0 rdlh_link_up=0 ltssm=0x.. ...`
mean on A1 lab silicon, and why does the link stay down after an OAM cold reset
(PIVSY-1676, PRJIRDMSW-14543)?

## Findings

### Validator semantics (FW)

- One-shot deferred check: armed after LTSSM enable, fires once after
  `CONFIG_DWC_EP_CTL_LINK_VALIDATION_TIMEOUT_MS` (default 100; only override found is 2000 on
  the A2 Palladium single-die MNG board). It never re-samples and logs nothing if the link
  comes up later.
- On A1 ASIC, FLA.RT runs the link-up (PHY FW stage, LTSSM enable). MNG's EP bring-up calls
  the link-up routine again, which returns early when the link is already in L0. So the
  message appears in MNG only when FLA.RT's link-up had not reached L0 by MNG start (about 4 s
  after LTSSM enable), and MNG's retry also missed L0 100 ms later.
- `speed=Gen1 width=x1` in the failure line come from the Link Status register before a link
  exists; treat them as not meaningful (assumption, not verified against the vendor manual).

### Reading the LTSSM value in the message (observed on lab silicon)

| `ltssm` | State | What it meant in the logs |
|---|---|---|
| `0x00` | Detect.Quiet | Link partner absent (host off or in POST). Benign: the same boot linked up when the host came up (dsk76, 2026-12-15 17:56Z boot, probe OK 17:59Z). |
| `0x02` | Polling.Active | Sampled mid-training. |
| `0x03` | Polling.Compliance | Partner terminations present but partner silent. Seen on every cold reset of an OAM whose switch downstream port was left in DPC containment. |
| `0x19` | Disabled | Partner is actively directing Disable Link. |
| `0x1e` | Hot Reset entry | Partner is issuing a hot reset. |

The PCIe rule behind `0x03` (24 ms in Polling.Active without exit from electrical idle on a
detected lane) is from general spec knowledge, not checked against the Synopsys manuals.

### DPC containment signature (sled, srv24 OAM6, FW 0.9.1.0 / 1.791.0)

- Host: `pcieport <root port>: AER: Correctable error message received from <switch DSP>`
  with no AER detail lines, then `atl ...: FW unresponsive ... PCI link is broken`.
- EP LTSSM logger (from `diag pcie_ep` on the UART, before the cold reset):
  `L0 -> Recovery.RcvrLock -> Recovery.RcvrCfg -> Recovery.Idle -> Disabled.Entry ->
  Disabled.Idle -> Disabled`; live state `Disabled (0x19)`. The link was stable in L0 before.
- Switch DSP DPC Control is `0x0032` in normal operation (validation framework writes at the
  DSP's DPC capability: `0x3010c0` to disarm, `0x3210c0` to re-arm). That is Trigger Enable =
  non-fatal or fatal, plus DPC ERR_COR enable, which explains the bare correctable message.
- The kernel DPC service is bound to root ports only on that host; nothing clears Trigger
  Status on the switch DSP.
- The validation framework's cold-reset recovery (`ParentPortReset`) exits DPC containment
  only for ports it prepared; in the failing iteration the affected port (`65:00.0`) was absent
  from its port list, so it was neither released nor rescanned. Each later cold reset then
  shows `ltssm=0x03` on that OAM (6 times on srv24 OAM6; same pattern on srv05 OAM3).
- Not yet known: which uncorrectable error triggered DPC during stress (needs AER UE status
  and header log of the DSP). Known related mechanism: the EP sends a DRS message before
  capturing its bus number, which a parent port with ACS Source Validation logs as a non-fatal
  ACS Violation (documented by validation on dsk48).

### "D3cold ... device inaccessible" does not prove the link is down (dsk50, 2026-12-14/16)

The kernel line only says config space is unreadable. On dsk50 (BMC `bmc-sa-eab64-csr`) the
link was reported healthy and the cause was firmware not booting:

- MNG logs a truncated `os: ***** BUS FAULT` and the PSoC resets within the same line.
  Preceded either by `MUC: PTUC START failed: -116` + `el_wdt_mon: Remote CPU heartbeat
  missed, not feeding WDT` (2026-12-14 12:54Z and 15:40Z, FW 1.790) or by a `reset plat` shell
  command (2026-12-16 08:35Z, FW 1.791).
- The ROM then prints its usual 98 `[DEBUG] rd b<n> o<n>` lines and stops. A healthy boot
  prints `PCIE: Link is up` (or `Link is not up`) immediately after those lines; that print
  is a single read of `PEP_CTRL_CORE.DBG_SIG` in `fla_rom_fiu_term_timeout_cfg`, made before
  the PCIe FIU termination timeout is programmed. Inference (not proven): that first PEP CSR
  read never returns. Later host FLRs restart the ROM and it stops at the same point.
- Host: `FW unresponsive ... PCI link is healthy`, `Firmware boot timed-out. Component ready
  state 0x0`, then `not ready 65535ms after FLR; giving up`, then D3cold on the next probe.
  No retrain or Data Link Layer lines, so there is no evidence the link itself dropped.
- Plain watchdog resets on the same board recover (`last reset cause: wdt`, ROM prints
  `PCIE: Link is up`), so the stall is tied to the bus-fault reset, not to WDT resets as such.
- Caveat: ROM source was read in the review workspace (`baremetal/fla_rom`), which may differ
  from the ROM image in the part.

### Open

- dsk76 (single ASIC on an Intel root port): link dropped under load after a root-port RxErr,
  host retrain / FLR / secondary bus reset failed, FW console silent afterwards. No DPC
  kernel lines on that host and no bus-fault/ROM-stall lines on its console. Root-port and EP
  state were not captured; mechanism unproven.
- dsk50: which reset the bus fault coincides with, and why the PEP CSR read would hang after
  it (Neo unavailable: its RTL query was denied on the VM side, 2026-12-16).

## Sources

- FW: `ip.pcie.sw.fw.ep` -> `drivers/snps_ep_ctl/dwc_ep_ctl.c` (`dwc_ep_ctl_validate_link_work`,
  `dwc_ep_ctl_log_link_state_error`), `drivers/snps_ep_ctl/Kconfig`
  (`DWC_EP_CTL_LINK_VALIDATION_TIMEOUT_MS`), `drivers/el_pcie_ep/el_pcie_ep_link.c`
  (`el_pcie_ep_do_linkup`), `include/dwc_ep_ctl.h` (`ltssm_state_t`). Read on PR branch
  `dev/mmichalak/IPPCIESW-987`, not the failing release images.
- FW: `zephyr_apps/fla_runtime/src/pcie.c` (`fla_rt_pcie_linkup`); board configs
  `zephyr_apps/{fla_runtime,primeboot,mng}/boards/el_arm_a1_asic.conf`.
- Validation: `Elmnt-Internal/ip.infra.val.hw_system_tests` ->
  `common/test_utils/pcie_parent_port.py` (`ParentPortReset`);
  `Elmnt-Internal/project.iridium.val.system_test` -> `common/pcie/pcie_reset_helpers.py`
  (DRS-induced ACS Violation note).
- Logs (VictoriaLogs, about one week retention): srv24 run 49644493035 iterations 25/26
  (2026-12-16 00:07Z-00:28Z), dsk76 2026-12-15 12:20Z-13:10Z and 17:38Z-18:00Z.
- Jira: PIVSY-1676, PRJIRDMSW-14543.
