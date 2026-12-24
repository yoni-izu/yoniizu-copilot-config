# A2 C2C external port topology

- **Recorded:** 2026-12-23
- **Status:** Verified from the A2 scale-up architecture write-up; C2C mode behavior cross-checked against the current Git C2C Markdown.
- **Tags:** a2, atlantic2, c2c, scale-up, topology, intra-sled, inter-sled, port, rail, tp8, tp16

## Scope / Question

How A2 C2C ports connect peer dies within a compute sled and reach other sleds.

## Findings (A2)

- Each chip has four dies. Within a sled, each die index forms its own full mesh across the chips: Die[i] connects directly to the same-index dies on the other chips. This yields four separate intra-sled fabrics.
- TP16: each die has 15 intra-sled Gen7 x2 peer links; TP8: each die has 7 intra-sled peer links, described as x4 in the port-utilization subsection.
- Each die also has a dedicated inter-sled port to a scale-up switch. TP16 is Gen7 x2; TP8 is specified as Gen7 "2x2". Each rail is one switch; rail-to-device mapping is platform-defined, with an example mapping matching Chip ID and Die ID across sleds and separate die indices to separate rails.
- Exact C2C port numbers are not specified in this architecture write-up.
- **TP8 width wording is inconsistent:** the overview and mesh summary describe a "2x2" C2C connection, but the per-die intra-sled port-utilization text says seven x4 links. Do not silently normalize these descriptions.
- C2C operating-mode text says inter-sled communication supports only PCIe-Compliant mode; intra-sled may use Optimized (P2P) or Compliant (switch) mode.
- The C2C Markdown is located under `specs/pcie-c2c-Rev2.2.0/`, but its cover identifies it as Revision 2.1.1. Treat the cover revision as the stated document revision; the path/revision discrepancy remains unresolved.

## Sources

- `project.atlantic2.hwarch.specs`, commit `2711de94c74c84ebe13d7c52e2ff8257463b2a97`, `writeups/a2-scale-up-domain-enhancements/a2-scale-up-domain-enhancements.md`, §§4.1–4.3: [overview and intra-sled mesh](https://github.com/Elmnt-Internal/project.atlantic2.hwarch.specs/blob/2711de94c74c84ebe13d7c52e2ff8257463b2a97/writeups/a2-scale-up-domain-enhancements/a2-scale-up-domain-enhancements.md#L298), [port counts and rail mapping](https://github.com/Elmnt-Internal/project.atlantic2.hwarch.specs/blob/2711de94c74c84ebe13d7c52e2ff8257463b2a97/writeups/a2-scale-up-domain-enhancements/a2-scale-up-domain-enhancements.md#L324).
- Same repository commit, `specs/pcie-c2c-Rev2.2.0/pcie-c2c.md`: [cover revision](https://github.com/Elmnt-Internal/project.atlantic2.hwarch.specs/blob/2711de94c74c84ebe13d7c52e2ff8257463b2a97/specs/pcie-c2c-Rev2.2.0/pcie-c2c.md#L3), [operating modes](https://github.com/Elmnt-Internal/project.atlantic2.hwarch.specs/blob/2711de94c74c84ebe13d7c52e2ff8257463b2a97/specs/pcie-c2c-Rev2.2.0/pcie-c2c.md#L650).
