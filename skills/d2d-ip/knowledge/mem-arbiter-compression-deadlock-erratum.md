# MEM arbiter deadlock with compression enabled (WGT_LONGX2 workaround)

- **Recorded:** 2026-12-21
- **Status:** Verified from RTL via Neo (static analysis; no simulation or silicon evidence)
- **Tags:** d2d, erratum, compression, mem arbiter, axi_arb_ch, wgt_longx2, rd_comp_cr0, wr_comp_cr0, deadlock, a1, a2, prjirdmsw-14706, prjiridh-439

## Scope / Question
Erratum PRJIRIDH-439 (FW workaround PRJIRDMSW-14706): with MEM compression enabled the D2D
MEM arbiter can deadlock. What does the workaround "clear AXI_ARB_CH.WGT_LONGX2 before
enabling compression" do, when is it sound, and does it apply to A2?

## Findings
- **Registers (same on A1 and A2):** `D2D_AXI_ARB_CH` at block offset 0xEC, reset
  0x0112412F; `WGT_LONGX2` is [15:12], reset 4. `RD_COMP_CR0.DISABLE[0]` at 0x38 and
  `WR_COMP_CR0.DISABLE[0]` at 0x40, both reset 1 (compression disabled).
- **Mechanism:** `WGT_LONGX2` is the weight of the arbitration candidate that packs two
  long-header requests (MEM read responses / write data). A stalled winner stays locked
  while the live eligibility mask keeps applying, and the lock is released only on a
  valid accepted grant, so a locked candidate that becomes masked is never released.
- **Workaround:** weight 0 excludes the candidate, combinationally and immediately. It
  does **not** release an arbiter that is already locked, so it must be applied before
  compression is enabled (from reset, compressors disabled and drained).
- **Inert with compression off:** two uncompressed long requests never fit one packet
  (35/33 words against a 42-word limit), so the weight has no effect until compression
  is enabled.
- **Per end:** the weight is a local TX arbitration choice; each link end has its own
  arbiter and needs the workaround.
- **What still serves traffic:** the nominal short x3 candidate is permanently masked;
  the mixed long/short candidate (`WGT_LONG_SHOT`, reset 2) remains the service path.
- **A2:** RTL main keeps the same weakness with the same CSR layout; no fix found.
- **Enable-order quirk (separate from the erratum):** the TX read-path bypass follows
  the WR disable while the read compressor core follows the RD disable; the receiver's
  decompression bypass follows its local disable bits. Neo's recommended order is RD on
  both ends, then WR on both ends, with MEM traffic quiesced. FW today enables per
  wrapper (RD then WR) without cross-end coordination.
- **Unverified:** no liveness/no-starvation proof for the remaining candidates, no
  reproduced deadlock trace, no figure for the packing/throughput cost of weight 0.
- **FW:** `ip.d2d.sw.fw` PR #219: `el_d2d_mngr_compression_set()` clears the weight on
  every wrapper (`el_d2d_wrapper_clear_axi_arb_longx2`), then enables compression;
  nothing is enabled if a clear fails. Only when DT `enable-compression` is set.

## Sources
- Neo (`neo-ask --chip a1`, 2026-12-20/21, mirror snapshot 2026-12-16):
  `ip.d2d.rtl@8753d31ca9febe7befd951bbaf5fd8640d9b6760`,
  `ip.infra.rtl@bf266378aa569b198e8548ea7b7d547126f5a46a`,
  `ip.infra.rtl.shared.iridium@a0d7d3df15d4a88654b877053846440da7590284`.
- Neo (`neo-ask --chip a2`, same snapshot): `ip.d2d.rtl` → `d2d/rtl/d2d_arb.v`
  (`long_arb`, `rr`) at `dabda9c9`; `ip.infra.rtl` → `cdl/rtl/el_arb_wrr.v`
  (`cfg_bucket_empty`).
- CSR: generated `el_d2d_regs.h` (A1 and A2 headers).
- Jira: PRJIRDMSW-14706, PRJIRIDH-439.
