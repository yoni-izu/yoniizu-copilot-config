# A1 C2C NPA/DPA translation and cross-rail (cross-tray, cross-index) routing

Status: RTL-verified via Neo (A1 pins) + A1 NoC spec + FW 0.9.1 + live pd02 read. Recorded 2026-12-16.

## Hardware (A1 / Iridium)

- **Transmit (DPA to NPA), per C2C port.** Six `BIT_n` fields each pick one of AXI addr[46:36]
  to form a 6-bit index into the 64-entry table. NPA[63:41] = entry[25:3];
  NPA[40:38] = entry[2:0] **OR** three "rail" bits; NPA[37:0] pass through. Each rail bit is a
  2-bit mux over {addr[38], addr[39], addr[40], 0}; selector 3 = constant 0 (reset value).
  An entry bit cannot be cleared by a selector.
- **Receive (NPA to DPA).** DPA[63:41] = `NPA_TO_DPA_CFG.BASE[25:3]` (replaces what arrived);
  DPA[40:38] = rail bits **OR** `BASE[2:0]`; DPA[37:0] pass through. No table, no ID compare.
- **Egress decision (requester FIU address decode).** Layout: die [37:36], device [40:38],
  tray [44:41], rack [46:45]. Tray/rack mismatch = scale-up hit (single scale-up C2C
  destination, not indexed by chip) and it **wins** over the OAM hit. Same tray, different
  device = OAM hit, table indexed by {target device, local die} gives the intra-tray port.
- **Ingress.** After NPA-to-DPA the request enters the NoC through the C2C macro's own FIU,
  which runs the same decode. So an inbound request whose rewritten address names another
  device of the same tray is forwarded out an intra-tray port. Forwarding is supported.
- **Two-hop cross-tray route:** sender goes straight out the switch port; the *receiving*
  chip does the intra-tray hop. Needs on the receiver: OAM enabled + table + IDs,
  BASE[25:3] = local tray/rack, ingress selectors passing the target device bits, and
  BASE[2:0] not adding bits the target lacks.
- Misrouted-but-local request: no dedicated error. No matching local range + terminate
  enabled = FIU answers with response code 3 and captures address/ID/user.

Neo citations (paraphrase only): `ip.se.rtl@9cb3d7d` `c2c_macro/rtl`
`c2c_axi_master_pipe_dpa_2_npa_map`, `c2c_axi_slave_pipe_npa_2_dpa_map`, `c2c_macro` (FIU
instance); `ip.infra.rtl.shared.iridium@a0d7d3d` `fiu/rtl` `noc_addr_decode`,
`fiu_eng_ch_mst`; `ip.se.csr.iridium@31bfc0c` `yml/c2c_macro/C2C.yml`. Unverified in RTL:
which port the scale-up destination maps to, FIU `cfg_*` values, local target.

## Specification

A1 NoC spec Rev 1.0 (`project.atlantic2.hwarch.specs@5e4361b83e`,
`specs/iridium-noc-specification/iridium-noc-specification.md`):
- 4.4 NPA: same OR formulas; eight-rail = index by addr[43:41], addr[40:38] select the rail.
- 7.1 examples 5-6 and 7.3: cross-rail traffic goes through the source's rail switch to the
  destination tray, then inner-tray scale-up to the destination chip (max two hops). Each
  chip's switch BAR must include the address space of the chips reached through it
  (two-rail: 2 x 256 GB).
- 19.1.3: a transaction to another tray uses the die's own C2C[7].

## Deployed usage: `same_index`, cross-tray only to the same index (decision 2026-12-16)

**Policy (team lead decision, PH-030):** the product runs the `same_index` topology. Across
trays, only hops that target the same device index are allowed. Reaching another index in
another tray is the software's job, not the hardware's: tray X OAM A -> tray X OAM B
(intra-tray), then tray X OAM B -> tray Y OAM B (port 7). A test that addresses
(other tray, other index) directly is a **test issue**.

- This is two software transactions. The hardware egress is tray-first, so one transaction
  addressed to another tray always leaves on the issuing chip's port 7; it is never relayed
  through a tray-mate.
- What happens if the rule is broken (source index A, target index B), port 7 in firmware
  0.9.1 and on main:
  1. egress table entry carries A, so the wire index is A OR B;
  2. port-7 BAR is 256 GB at tray<<41 | A<<38;
  3. `NPA_TO_DPA_CFG` carries the receiver's own index, so the resolved index is
     incoming OR own.
  The same-index chip of the target tray answers locally (wrong data on reads, false pass on
  writes); if A OR B names a chip that is not on the sender's switch, the request gets no
  response. No error is raised for the misdelivery.
- pd02 (scheme `o`): four switches, two OAMs per switch; requester IDs group the OAMs as
  {0,6} {1,7} {2,4} {3,5}; all four dies of an OAM share one ID. Scheme O ReqID tables are
  per wiring group (`c2c_reqid_table_o_chip06/17/24/35`).
- Spec context only, not deployed: NoC 4.4 gives BAR 512 GB for 2 rails, 1024 GB for the
  two 4-rail layouts ({0,1}{2,3}{4,5}{6,7} and {0,4}{1,5}{2,6}{3,7}), 2048 GB for 8 rails,
  with receiver-side intra-tray forwarding.

**Where the firmware documents the rule:** binding `ip/se/dts/bindings/el,c2c-topology.yaml`
("device i connects only to device i of every peer tray"); the `c2c_topo_same_index`
comment in `proj_infra/soc/dts/a1/a1_hsi.dtsi`; commits `2f03709b`, `bf2c8869` (proj_infra)
and `4b3cb66` (ip/se). **Gaps:** `ip/se/README.md` and `ip/se/docs/*` do not state it, nothing
says the software must do the two-step path, nothing describes the silent misdelivery, and
`set c2c traffic_gen start ... tray <T> chip <C>` does not reject a different index on a
scale-up port (read through `el_se_get_port_peer_target` slot lookup).

## Where the rail topology is specified (added 2026-12-16)

- A1 NoC spec (`specs/iridium-noc-specification/iridium-noc-specification.md`): 4.1 (256 GB per
  device, 4 x 64 GB dies), 4.4 (nLUT, rail options, OR formulas, BAR-size table: 1 rail 256 GB,
  2 rails 512 GB, 4 rails 1024 GB, 8 rails 2048 GB), 7.1-7.4 (routing principles, switch
  redundancy, rail connectivity), 19.1.3 (egress port per die). Cover says Rev 1.0 but the
  revision history runs past 1.2.0. The 8-rail table row lists the selectors as disabled,
  which disagrees with the 4.4 formula.
- Iridium PRM Rev 0.2 (`specs/iridium-prm/iridium-prm.md`), chapter 13 C2C: 13.2 scale-up
  port configuration, 13.3.1 DPA-to-NPA LUT (two-rail PoR register values), 13.3.2 ReqID
  LUT, 13.3.3/13.3.4 single- and two-rail examples. 13.3.1 gives `NPA_TO_DPA_CFG` as
  {DPA[63:39], 1'b0}: the bit supplied by the ingress selector is left zero in the base.
- pd02 observation: all four dies of a chip report the same port-7 BAR and requester ID,
  consistent with one switch address space per die index.
