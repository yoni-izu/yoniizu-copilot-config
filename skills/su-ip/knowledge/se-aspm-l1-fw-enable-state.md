# SE FW: ASPM L1 is not enabled on C2C links in production firmware

- **Recorded:** 2026-12-20
- **Status:** Verified from FW source (`ip/se` main `1bf07fa`, 2026-12-16); hardware reset values and a live readback not checked
- **Tags:** aspm, l1, l0s, link control, aspm control, ack_f_aspm_ctrl, app_req_enter_l1, app_xfer_pending, pm_aspm_l1_enter_ready, el_se_sv, sv shell, power management, a1

## Scope / Question

Does firmware enable ASPM L1 on SE (C2C) links?

## Findings

- **No.** Production SE code never writes the ASPM Control field of Link Control (DBI 0x80 bits [1:0]), `ACK_F_ASPM_CTRL_OFF` (DBI 0x70c), `APP_REQ_ENTER_L1`, `APP_REQ_EXIT_L1` or `APP_XFER_PENDING`. The field stays at its reset value (PCIe default 00b = disabled).
- The only production writers of Link Control are read-modify-write of other fields, so they preserve ASPM Control: Retrain Link (`dwc_dm_ctl.c` ~1338–1352, keeps bits [15:0]) and Link Disable (`dwc_dm_link_control.c:234`). Flit-mode-disable is the other field touched (`el_se_internal.h:44–46`).
- No DTS property, Kconfig or board conf selects ASPM for SE.
- All ASPM L1 code is silicon-validation only, compiled under `CONFIG_EL_SE_SV` (no default, so off): `el_se_sv.c` (`el_se_sv_aspm_*`), `el_se_shell_sv.c` (`el_se_sv aspm_status|aspm_enable|aspm_disable|aspm_unmask|aspm_clear|aspm_poll_l1|aspm_app_enter_l1|aspm_app_exit_l1|aspm_xfer_pending`), and the ztest `test_se_aspm_l1_entry_exit_sweep` (`tests/host_tests_sv.c:1172`).
- `CONFIG_EL_SE_SV=y` is set only in the SVE `soc_cli` app (`el_host_a1_asic.conf`, archived Palladium single-die conf) and `ip/se/samples/build_sanity`. `zephyr_apps/mng` does not set it.
- The SV path enables L1 only (value 0x2, no L0s) on the EP port and its local RP peer, because both ends must agree. Entry is EP-initiated via `app_req_enter_l1`; RP-role ports are skipped. The sweep test restores Link Control, SPI mask and APP_CTRL afterwards.
- `pm-aspm-l1-enter-ready` appears in the production SPI cause descriptor table (`el_c2c_cause_descs.c:453`) and the A2 irq monitor DTS as a name only; the SV `aspm_unmask` command exists because these PM SPI causes are otherwise masked.

## Not verified

- Hardware reset values of ASPM Support (Link Capabilities) and `ACK_F_ASPM_CTRL` (`ENTER_ASPM`, L1 entrance latency): the generated `el_ral.h` is not in the checkout. Use `csr-bot`.
- Whether an external enumerator could set ASPM Control on the switch-facing EP port (port 7) through a config write.
- A2: the DM build has L1SS off ([se-a2-dm-controller-delta.md](se-a2-dm-controller-delta.md)); ASPM L1 capability itself on A2 was not checked.
- No live readback on a sled.

## Sources

- FW: `ip.se.sw.fw` main `1bf07fa` → `drivers/scale_engine/el_se_sv.c` (523–882), `el_se_shell_sv.c` (1318–1951, 4540–4580), `Kconfig.sv` (11–13, 136–143), `CMakeLists.txt` (46), `tests/host_tests_sv.c` (1137–1325), `include/el_se_sv.h` (27–74), `drivers/snps_dm_ctl/dwc_dm_ctl.c` (1338–1352), `dwc_dm_link_control.c` (138–235)
- FW: `zephyr_apps/sve/basedon_app/soc_cli/boards/el_host_a1_asic.conf:84`
