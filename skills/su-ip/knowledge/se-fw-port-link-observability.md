# SE FW: how firmware observes C2C port link state, and what an owned port allows

- **Recorded:** 2026-12-16
- **Status:** Verified from FW code (`ip.se.sw.fw` main @ 7db7e34, `module.infra.sw.fw` main @ e861343d). Not checked against RTL.
- **Tags:** se, c2c, link status, link down, link-req-rst-n, ownership, system manager, mc, eacces, interrupts, polling, work dispatcher, hpc, ports per die, a1, a2

## Scope / Question

When and how does the SE firmware learn that a C2C port's link went up or down, and which link-state read works on a port the MC (system manager) owns? Needed for any feature that reports per-port link state (CR-0011, IP information in the device-info region).

## Findings

- **Link-down has one interrupt source.** The DM core cause `link-req-rst-n-fall` is the only cause bound to `C2C_ACT_RESET_LINK`. `c2c_irq_handler()` then calls `el_c2c_link_down_notify()`, which runs the single per-port link-down hook. Today the hook is the EP recovery kick, registered only with `CONFIG_EL_SE_EP_LINK_RECOVERY`.
- **Only EP ports observe link-up again.** The EP recovery work polls until the link is back. `el_se_port_link_recovery_kick()` returns at once for an RP port, so nothing in firmware notices an RP port retraining.
- **A port's interrupts are enabled only after its link trained.** `el_se_port_enable_irqs()` is called from the boot link poll, from preserved-port adoption and from EP recovery success. A port that never came up has its interrupts off.
- **Ownership turns interrupts off, and release does not turn them back on.** Claiming a port disables its interrupts; after a release they stay off until the next reset re-runs link init.
- **Link-state reads are ownership-gated, except one.** `dwc_dm_check_link_up()` and `dwc_dm_ctl_get_link_status()` both return `-EACCES` on an owned or preserved port (`DWC_DM_CTL_OWNED_GUARD`). `dwc_dm_ctl_mc_get_link_control_status()` is the read-only status that works without ownership and on preserved ports; it reports `DWC_DM_LINK_UP` for L0, L0s and L1 idle.
- **Ownership is claimed out of band.** `el_oob_oem_hw.c` calls `el_se_set_port_ownership_flat()`; the flat index is `die * ports_per_die + phys_port`.
- **Port counts.** A1: 8 C2C ports per die, 1 of them scale-up. A2: 16 C2C ports per die (2 SE_CLS x 4 SE_TOP x 2 C2C), 4 of them inter-sled. The A2 NoC spec rev 1.8.0 section 2 agrees: C2C[0..11] intra-sled, C2C[12..15] inter-sled, each x2.
- **Work dispatcher rules that shape any deferred SE work.** `el_work_submit()` from an ISR lands on `EL_CTX_HPC`; from a non-dispatcher thread it is fatal (use `el_work_submit_to()`). Submitting an item that is queued or delay-armed is fatal, so an event-driven item and a periodic one must be separate items. `el_work_schedule()` is on-context only.

## Sources

- FW: `ip.se.sw.fw` -> `drivers/c2c/el_c2c_cause_descs.c` (`C2C_ACT_RESET_LINK` binding), `drivers/c2c/el_c2c_irq_handlers.c` (`c2c_irq_handler`), `drivers/c2c/el_c2c.c` (`el_c2c_link_down_notify`)
- FW: `ip.se.sw.fw` -> `drivers/scale_engine/el_se_link_recovery.c` (`el_se_port_link_recovery_kick`, `el_se_rec_wait_link`), `drivers/scale_engine/el_se.c` (`el_se_port_enable_irqs`, `el_se_die_poll_links`, `el_se_die_adopt_preserved`)
- FW: `ip.se.sw.fw` -> `drivers/scale_engine/el_se_ownership.c` (`el_se_die_set_port_owned`), `include/el_se.h` (ownership and release semantics)
- FW: `ip.se.sw.fw` -> `include/dwc_dm_ctl_api.h` (`dwc_dm_ctl_get_link_status`, `dwc_dm_ctl_mc_get_link_control_status`), `drivers/snps_dm_ctl/dwc_dm_link_control.c`
- FW: `ip.mng.sw.fw` -> `services/el_oob/src/el_oob_oem_hw.c`
- FW: `module.infra.sw.fw` -> `include/el_work_dispatcher.h` (`el_work_submit`, `el_work_submit_to`, `el_work_schedule`, `el_work_is_pending`)
- FW DTS: `project.iridium.sw.fw.infra` -> `soc/dts/a1/a1_glob_params_default.dtsi`, `soc/dts/a2/a2_glob_params_default.dtsi`, `soc/dts/a2/a2_se.dtsi`
- Spec: `Elmnt-Internal/project.atlantic2.hwarch.specs` @ 5e4361b83e -> `specs/atlantic2-noc-specification-rev-1-8-0/atlantic2-noc-specification-rev-1-8-0.md` section 2
