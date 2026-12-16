# DWC EP Port Logic: wire writes vs. DBI

## Scope / Question

What does the DWC documentation say about write protection, and what can be concluded for the shipped Iridium A1 endpoint?

## Findings

- The vendor-derived CSR documentation defines `PORT_LOGIC_WR_DISABLE` as a wire-side write gate; it does not disable internal DBI writes. `DBI_RO_WR_EN` is a separate control for DBI writes to ordinarily read-only registers.
- The related `ERR_INJ_WR_DISABLE` gate covers the error-injection enables, not the entire RAS DES capability.
- The 6.42a-lca01 EP databook settles the routing. Port Logic "Misc" registers are part of each function's 4 KB configuration space (0x700 up to about 0xD00) and are reachable by an ordinary wire CFG request whenever the build parameter `DISABLE_CFG_MAP_PL_REG` is 0, which is its default. With the parameter set to 1 they move out of the configuration space and a CFG request cannot reach them. iATU, HDMA and shadow (DBI2) registers are never reachable by CFG request.
- The same register has three views: Wire, Dbi and Dbi2. The wire view follows the documented per-field wire attributes; DBI is the local back door. Wire and DBI requests both go through the LBC to the same CDM registers.
- `CONFIG_LIMIT_REG` is a DWORD address. Its default 0x3FF is 0xFFF bytes, so the controller consumes every CFG transaction by default; nothing is redirected to ELBI or TRGT1 unless the limit is lowered.
- In endpoint (USP) mode, `PORT_LOGIC_WR_DISABLE` and `ERR_INJ_WR_DISABLE` are read-only and sticky from the wire, and read/write sticky from DBI. Their reset values come from the build parameters `CX_PL_WIRE_WR_DISABLE` and `CX_ERR_INJ_WIRE_WR_DISABLE`, both default false, so a default build leaves wire writes enabled until firmware sets the bits.
- RAS DES error injection is a vendor-specific extended capability in the PCIe extended configuration space, so it is host-visible independently of the Port Logic mapping.
- A1 build value: not read from a coreConsultant report. The firmware reaches `MISC_CONTROL_1_OFF` through the CDM view of the AXI DBI, and the databook allows that addressing only when `DISABLE_CFG_MAP_PL_REG` is 0. So A1 is inferred to map Port Logic into the configuration space.
- Reset retention: the lock bits are sticky. The controller's reset table asserts the sticky resets on cold reset and on warm reset (PERST#), and not on hot reset or link-down. So PERST# clears the lock and firmware must set it again on every bring-up; hot reset and FLR keep it. On A1 the wrapper routes PERST# to the controller's PERST input (Neo, wrapper RTL); the core's internal handling is not in Neo's mirrors.
- The wire lock does not cover the ELBI sideband. On A1 a host config request can be turned into an ELBI request that the PIW can route to the controller's DBI interface, which is the DBI view and is not gated by the lock bits. The path is structural; it is gated by the ELBI range registers, the PIW DBI address steering and the DS_TERM ELBI termination, and whether production configuration permits it is not established. Host builds of the firmware reach DBI registers this way.
- Earlier Neo result (before the manuals were read): it could not match the CSR map revision to the deployed A1 core or inspect the core's configuration routing. The manuals above close the routing and limit-units questions; only the direct build-report confirmation is still open.

## Sources

- Synopsys PCI Express EP Controller Databook, Version 6.42a-lca01 (July 2025): §3.6.1 and Figures 3-30/3-31 (configuration space layout), Tables 3-10 and 3-11 (register views, USP wire access), §3.6.3.2 with Table 3-12 and its footnotes b and c (CFG request routing, `CONFIG_LIMIT_REG` units), pages 203–204 (DBI address encoding for Port Logic), Appendix E.6, §29.3.2 (error injection VSEC).
- Synopsys PCI Express Controller Reference Manual, Version 6.42a-lca01 (July 2025): Table 1-7 parameters `DISABLE_CFG_MAP_PL_REG`, `ENABLE_MEM_MAP_PL_REG`, `CX_PL_WIRE_WR_DISABLE`, `CX_ERR_INJ_WIRE_WR_DISABLE`; §3.5 `DWC_PCIE_USP` `MISC_CONTROL_1_OFF` field table.
- Same databook: §2.4.1, Table 2-9 with footnotes a and b (reset signals per reset event; PERST# asserts every reset except the power reset).
- Neo A1, mirror snapshot 2026-12-16: `ip.pcie.rtl@3afb411478d1` (branch `iridium`), `pep_macro/rtl/pep_cic_handler.v`, `pep_wrap.v`, `pcie_iip_device_wrap.v`, `piw_macro/rtl/piw_main.v`, `piw_lbw_mng.v`; `ip.pcie.csr@10bb3e2286f7`, `yml/pep_macro/PEP_CTRL_AUX.yml`, `PF0_PORT_LOGIC.yml`. Core internals unverified.
- Firmware: `include/el_pcie.h` (`el_pcie_safe_write32` over the indirect method), `drivers/snps_ep_ctl/tests/host_tests_sv.c` (host write to `MISC_CONTROL_1`).
- Firmware: `drivers/snps_ep_ctl/dwc_ep_ctl.c` (`dbi_type_bases`, `el_pcie_dbi_rmw32`) in `ip.pcie.sw.fw.ep`.

- Neo A1, mirror snapshot 2026-11-17: `ip.pcie.csr@46b50f6`, `yml/pep_macro/PF0_PORT_LOGIC.yml` (`PORT_LOGIC_WR_DISABLE`, `ERR_INJ_WR_DISABLE`, `DBI_RO_WR_EN`); `yml/pep_macro/DWC_PCIE_USP.yml` (`PF0_PORT_LOGIC` placement).
- Neo A1: `ip.pcie.rtl@d5be1ef`, `pep_macro/misc/ELEMENT_LABS_EP_SUBSYS_WRAP_Micro_Architecture.md` (application-side DBI interface). Wrapper evidence does not establish Synopsys core decode.
