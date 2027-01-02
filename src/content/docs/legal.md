---
title: "Intellectual property & licenses"
---

*Last updated: 2026-12-12.*

:::caution[This is not legal advice]
This page describes CNDS's intellectual-property and licensing posture. It is **not legal advice**. For production use, have the sensitive points (patents, trademarks, open-source licenses) reviewed by a **lawyer or an industrial-property counsel**.
:::

CNDS is an **open-source** project released under the **Apache 2.0** license. It is **not sold commercially**. The Apache 2.0 license itself carries the **disclaimer of warranty** and **limitation of liability** (provided *AS IS*): it is that license, not this page, that governs your use of CNDS.

## Trademarks

Active Directory, Windows, Windows Server, WSUS and AD CS, as well as the other Microsoft trademarks or product names mentioned, belong to the **Microsoft group of companies**. **Samba** is a trademark of the **Software Freedom Conservancy**; the project is developed by the **Samba Team**. Other trademarks mentioned (Kubernetes, Keycloak, FreeRADIUS…) belong to their respective owners.

CNDS is **not affiliated with, nor sponsored or approved by** Microsoft, the Samba Team or the Software Freedom Conservancy. These names are used only as a **necessary reference** to indicate compatibility. Several CNDS components carry "Samba" in their name (SambaCertEnrollment, SambaGroupPolicy, SambaRadius); the use of the trademark in these names remains an open question, being clarified.

## CNDS license

CNDS's own code (operator, agent, CRDs, image build scripts) is under **Apache 2.0**. The published images **aggregate** this code and third-party components, each under its own license (see *Third-party components* and *Sources and notices*).

## Protocol basis: public specifications

The **code developed by CNDS** implements the publicly documented **Microsoft Open Specifications**. It may reuse the schemas they publish (WSDL, XSD, IDL) — the Open Specifications notice expressly allows this — but contains **no other Microsoft code** and results from **no binary reverse engineering**. *(Third-party components remain governed by their own terms; to our knowledge none proceeds by binary reverse engineering — protocol observation from public specifications, Samba's method, is distinct from it.)*

**Patents.** Each MS-* specification's intellectual-property notice **grants no patent license by itself**. Microsoft publishes, document by document, the applicable program and the patents it deems relevant in its [Patent and Program Map](https://aka.ms/AA9ufj8). Its public patent pledges state that it will not assert patents absent from that map, and that it will not assert the listed patents against developers of non-commercial open-source projects; this second pledge extends **neither to commercial distribution nor to mere use** of the software. **CNDS does not warrant the absence of applicable patents**: consult the Map for the specifications that concern you.

CNDS's **non-commercial** nature therefore has legal weight: Microsoft treats any revenue tied to the software (for example a paid service on which access to updates would depend) as "commercial distribution".

Main MS-* specifications implemented in CNDS (non-exhaustive). The guarantee above ("no other Microsoft code, no binary reverse engineering") covers **only** the "CNDS code" rows:

| Specification | Title | Implemented by | Where in CNDS |
| --- | --- | --- | --- |
| [MS-WUSP](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-wusp/) | Windows Update Services: Client-Server Protocol | CNDS code | `UpdateServer` |
| [MS-WSUSSS](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-wsusss/) | Windows Update Services: Server-Server Protocol | CNDS code | `UpdateMirror` |
| [MS-XCEP](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-xcep/) | X.509 Certificate Enrollment Policy Protocol | go-ces | `SambaCertEnrollment` (CEP) |
| [MS-WSTEP](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-wstep/) | WS-Trust X.509v3 Token Enrollment Extensions | go-ces | `SambaCertEnrollment` (CES) |
| [MS-WCCE](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-wcce/) | Windows Client Certificate Enrollment Protocol | go-ces | certificate enrollment |
| [MS-ICPR](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-icpr/) | ICertPassage Remote Protocol | go-ces | certificate enrollment |
| [MS-SNTP](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-sntp/) | Network Time Protocol (NTP) Authentication Extensions | Samba (ntp_signd) + chrony | signed NTP served by the DC |
| [MS-GPREG](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-gpreg/) | Group Policy: Registry Extension Encoding | CNDS code | `SambaGroupPolicy` |
| [MS-GPOL](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-gpol/) | Group Policy: Core Protocol | CNDS code | `SambaGroupPolicy` |
| [MS-GPPREF](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-gppref/) | Group Policy: Preferences Extension Data Structure | CNDS code | `SambaGroupPolicy` (Preferences / ILT) |
| [MS-ADTS](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-adts/) | Active Directory Technical Specification | Samba | directory, trusts, gMSA |

Other specifications come in via third-party components (e.g. MS-WSMV for WEF event collection, implemented by OpenWEC).

## Samba

CNDS **builds and runs Samba** (**GPL-3.0-or-later**) as the domain-controller (DC) engine. It compiles it from source, with two **upstream-destined fixes**: extended signed NTP (MS-SNTP ExtendedAuthenticator) and the switch to Kerberos for the RODC join. These fixes, minimal and public, are described under [`hack/mssntp-14757/`](#sources-and-notices) (see *Sources and notices* for the URL published with each image). Any image bundling Samba redistributes its code under the GPL.

### Active Directory schema

The **schema** files belong to **Microsoft**. Samba distributes them under a **specific license, distinct from the GPL**, which allows their distribution **only within Samba or an implementation**, never standalone. CNDS distributes them **only within Samba**, unmodified.

## Sources and notices

CNDS images **bundle** copyleft components (Samba, FreeRADIUS, and GPL packages from the base image). In accordance with the GPL:

- The **corresponding source code** of each image — Samba patches and build scripts included — is the [`cloudnative-ds/cnds`](https://github.com/cloudnative-ds/cnds) repository at the tag matching the image (`v0.1.0` for the `:v0.1.0` images). The upstream Samba forks are pinned by commit in the Containerfiles.
- The Samba patches (extended signed NTP **and** RODC Kerberos join) are in that repository, under `hack/mssntp-14757/`.
- A **SBOM** listing the licenses of the dependencies compiled into the binaries (including go-ces) is attached to every image and retrievable with cosign, e.g. `cosign download sbom ghcr.io/cloudnative-ds/cnds/operator:v0.1.0`. Each image also carries SLSA build provenance and a keyless cosign signature.
- CNDS's **Apache 2.0** code (agent, operator) forms, together with these components, an **aggregate** in the GPLv3 sense: separate programs, **no linking** against Samba's libraries, communication via commands and protocols — each part keeps its own license.

## Microsoft licensing

CNDS replaces Active Directory **server-side** components, but **your Windows workstations and servers remain subject to Microsoft licensing**. Obtaining and complying with the **Microsoft licenses** applicable to your estate — Windows systems (client and server), CALs where applicable, volume keys for [activation (ADBA)](/reference/volume-activation/) — is **your responsibility**. CNDS is provided *AS IS*, without warranty; the liability of its contributors is limited under the terms of the Apache 2.0 license.

## Windows update content

CNDS does not redistribute its own copy of Microsoft update content: `UpdateMirror` **fetches** updates from Microsoft's servers into **your storage**, then `UpdateServer` **re-serves** them to your clients. It is your responsibility to verify that your licenses and the **Microsoft Update terms** allow you to download and redistribute that content internally. The protocols themselves are public — Microsoft even publishes a reference C# implementation — which says nothing about the rights attached to the content.

## Third-party components

CNDS **runs** some components (in its images) and **interfaces** with others (that you deploy). Except for **Samba** (patches described above), CNDS does not modify these components. Each keeps **its own license**; check the image's NOTICES/SBOM file and each project for the **version** and exact **terms**.

| Component | Role toward CNDS | License (SPDX) |
| --- | --- | --- |
| [Samba](https://www.samba.org/) | Run — DC/directory engine | GPL-3.0-or-later |
| [FreeRADIUS](https://freeradius.org/) | Run — `SambaRadius` | GPL-2.0-only ¹ |
| [go-ces](https://github.com/Exonical/go-ces) | Library — CEP/CES server | MIT |
| [cert-manager](https://cert-manager.io/) | Prerequisite — TLS certificate issuer | Apache-2.0 |
| [OpenWEC](https://github.com/cea-sec/openwec) | Interfaces (via GPO) — WEF collector | GPL-3.0-only |
| LoadBalancer of your choice ([MetalLB](https://metallb.io/), Cilium L2, kube-vip…) | **Optional** — CNDS only writes the annotations you provide onto the DC Service; **agnostic** | MetalLB: Apache-2.0 (per chosen project) |
| [Keycloak](https://www.keycloak.org/) | Interfaces — federation IdP | Apache-2.0 |

¹ The bundled FreeRADIUS version fixes the exact identifier (GPL-2.0-only vs GPL-2.0-or-later); it is reported in the image SBOM.

## Publisher and host

CNDS is a **non-commercial** open-source project. Under article 1-1, II of the French LCEN, a non-professional site publisher may remain anonymous to the public; their identity is held, for the judicial authority, by the host.

The site is published via **GitHub Pages**. Host: **GitHub, Inc.**, c/o Corporation Service Company, 2710 Gateway Oaks Drive, Suite 150N, Sacramento, CA 95833-3505, USA (a United States company; contact: legal-support@github.com, [support.github.com](https://support.github.com)) — the address GitHub publishes for service of legal process. The `cnds.dev` domain is registered through **OVH** (registrar).

---

*Acronyms: ADBA = Active Directory-Based Activation; CAL = Client Access License; CEP/CES = Certificate Enrollment Policy/Service; CRD = Custom Resource Definition; DC = domain controller; GPO = Group Policy Object; IdP = identity provider; RODC = read-only domain controller; WEF = Windows Event Forwarding; gMSA = group Managed Service Account.*
