---
title: "Volume activation (ADBA)"
---

**Active Directory-Based Activation** (ADBA) activates volume-licensed Windows machines **through the directory** — no KMS host (no service on port 1688) and no emulator. An activation object is stored once in the forest's **configuration** partition; domain-joined machines activate **automatically** by reading it.

CNDS **hosts** this object in its directory: the `msSPP-ActivationObject` class and the `CN=Activation Objects,CN=Microsoft SPP,CN=Services,CN=Configuration` container are present in the Samba schema. **CNDS never handles your license key**: the object is created by Windows tooling with your key, then validated by the Microsoft activation service.

:::note[Microsoft-equivalent component]
ADBA builds on publicly documented Microsoft mechanisms and tools. `Active Directory`, `Windows` and `Windows Server` are trademarks of Microsoft. See the [IP & licenses](/en/legal/).
:::

:::note[Your key stays with you]
By design, **CNDS never holds a CSVLK**. The activation object is created with **your** volume-contract key, from **your** Windows tooling, and validated by Microsoft; CNDS provides and **serves the directory** that hosts it (schema and containers present). End-to-end activation is **validated in your environment**, with your key and a Windows machine — as with any ADBA integration.
:::

## Prerequisites

- **Schema**: the forest must be at the **Windows Server 2012 (or later)** schema. A CNDS domain provisioned at the right functional level provides it.
- **CSVLK** (*KMS host key*): your **volume license key**, issued by Microsoft. **CNDS provides none and stores none** — see [Obtaining the CSVLK](#obtaining-the-csvlk) below.
- **Rights**: an account in the **"Licensing Security Group"**, or with **read/write access** to the `CN=Activation Objects,…` container. Enterprise Admins membership is required **only** to create that group the first time (Microsoft's *Appendix A* script, which creates the `MS SPP Licensing Administrators` group and grants it `GenericAll` on the container).

## Obtaining the CSVLK

You do **not generate** the CSVLK: Microsoft issues it once you have a **volume licensing agreement** (EA, Open Value, MPSA, CSP…). To retrieve it:

1. **Microsoft 365 admin center** → **Billing → Your products → Volume licensing → Downloads & keys**.
2. Hover the target product → **View keys**.
3. Take the **KMS**-type key for the **product AND edition** you want to activate (Windows 11 Enterprise, Windows Server 2022, Office…). That KMS key **is** the CSVLK.

*Fallback*: the legacy **VLSC** (Volume Licensing Service Center), **Product Keys** section.

:::tip[If the key is missing]
For a very recent product (e.g. Windows Server 2025) the KMS key may **not be published yet** in the portal. Contact **Volume Licensing Support** then. You also need an **entitlement** for that product **and** edition.
:::

## From which machine

From **any domain-joined computer** running **Windows Server 2012 / Windows 8 or later** — **not only a server**. Two routes:

- **Command line** `slmgr.vbs` (server **or** client machine).
- **Volume Activation Tools wizard** (*Volume Activation Services* role, Windows Server only) → *CSVLK Installation wizard* → *Activate AD*.

Local administrator access is not required; only access to the container is.

## Create the activation object

### Online

```bat
slmgr.vbs /ad-activation-online <CSVLK> ["Activation Object name"]
```

Collects Active Directory data and activates the forest online (the object name is optional).

### Offline (phone)

When internet access is not available:

```bat
rem 1) get the Installation ID (IID)
slmgr.vbs /ad-activation-get-IID <CSVLK>

rem 2) call the Microsoft activation service with the IID -> it returns a Confirmation ID (CID)

rem 3) apply the CID
slmgr.vbs /ad-activation-apply-cid <CSVLK> <Confirmation ID> ["Activation Object name"]
```

The Volume Activation Tools wizard also offers entering the CID (phone activation).

## Verify

- List the visible activation objects: `slmgr.vbs /ao-list`.
- Inspect the object (partial key, KMS product ID, supported editions, date) via **ADSI Edit** on `CN=Activation Objects,CN=Microsoft SPP,CN=Services,CN=Configuration`, or via Volume Activation Services. The object **cannot be edited**; to remove it: `slmgr.vbs /del-ao <DN|RDN>`.
- **Client side**: a volume-licensed Windows Server 2012 / Windows 8+ machine, when it joins the domain, **activates automatically** and stays activated as long as it remains joined and in contact with the domain. To force ADBA only: `slmgr.vbs /act-type 1`.

## CNDS's role

CNDS **serves** the object from its directory (the same hosting mechanism as the NTAuth anchor), without ever seeing your CSVLK. A `SambaVolumeActivation` resource to **observe** object state (SKU, product ID, never the key) and ensure the container is **planned**; meanwhile, creation and management use the Windows tooling above.

## Upstream references

- [Deploy Active Directory-Based Activation](https://learn.microsoft.com/en-us/previous-versions/windows/it-pro/windows-server-2012-r2-and-2012/dn502534(v=ws.11))
- [Slmgr.vbs options for volume activation (IID/CID, `/ad-activation-*`)](https://learn.microsoft.com/en-us/previous-versions/windows/it-pro/windows-server-2012-r2-and-2012/dn502540(v=ws.11))
- [MS-ADSC — `msSPP-ActivationObject` class](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-adsc/0e118a4b-fc2a-48c5-ae7d-55ce9f6f9ea8)
