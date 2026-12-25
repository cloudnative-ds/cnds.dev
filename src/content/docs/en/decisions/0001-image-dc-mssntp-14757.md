---
title: "0001 — DC image: in-house Samba build for signed NTP (MS-SNTP Extended, bug #14757)"
---

**Problem.** An AD domain controller serves time to its members, **signed** (MS-SNTP) so they can verify its authenticity. The trigger for the **ExtendedAuthenticator** form (120-byte request, AES derivation) is **not the client OS but the DC's functional level**: the [MS-SNTP spec](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-sntp/478bf16b-78a9-4aa0-92c6-f798174dd119) sets `ExtendedAuthenticatorSupported = true` **whenever the DC is at FL ≥ 2012** — so **every Windows client** (WS2022, Win10/11, WS2025…) sends it in an FL2012+ domain. A **released Samba's `ntp_signd` cannot sign it**: Samba bug [#14757](https://bugzilla.samba.org/show_bug.cgi?id=14757), still **NEW** (no merge as of 2026-12-15). Consequently, **in an FL2012+ domain (including FL2016, the common default), a stock Samba DC is not a reliable time source** for its `NT5DS` members (they get "no time data") → drift → **Kerberos (skew > 5 min) and autoenrollment break**. At **FL ≤ 2008R2** the client sends the **classic** (68-byte) request, which stock Samba signs.

**Decision.** The "ahead-of-release" DC image is an **in-house build** of a Samba pre-release (Marcel Ritter's `mssntp-ext` branch) plus a patched chrony, **solely** to sign the Extended authenticator. We **own** this fork, **document** its origin, **rebase it on Samba security releases**, and set a **return criterion** back to a released Samba. We never present it as "standard Samba".

**Image choice = the domain functional level** (the DC's FL triggers the Extended form, not the client OS):

| Domain FL | DC image | Signed time |
|---|---|---|
| **≤ 2008R2** | **standard** (stock Samba) | classic (68-byte), served by stock |
| **≥ 2012** (incl. **2016**, the usual default) | **2025** (fork #14757) | Extended (120-byte), requires the fork |

## Why it is required from FL2012+ (not a niche "WS2025" case)

CNDS operates an Active-Directory-compatible directory built on **Samba**, cloud-natively on Kubernetes: **Samba** is the open-source alternative to AD, CNDS is its orchestration layer. Because the trigger is the **domain's FL**, as soon as you target a modern FL (**2016** is the usual default), **all** Windows clients request the Extended form — and without the fork, signed time is unusable, so Kerberos drifts. The ahead-of-release image is therefore **not** a marginal "WS2025" opt-in: it is required for **signed time in any FL2012+ domain**.

## What works WITHOUT the fork

- **Plain NTP** (chrony `:123`, unsigned): any FL, stock Samba.
- **Classic signed MS-SNTP** (68-byte): a released Samba's `ntp_signd` serves it — but **only at FL ≤ 2008R2** (below that, the client does not enable the Extended form).
- **Extended signed MS-SNTP** (120-byte): required **from FL2012+**, whatever the client → **requires the fork**.

⟹ The **standard** image (stock Samba) serves signed time **only at FL ≤ 2008R2**; for an **FL2012+** domain, the **ahead-of-release** image is needed (or clients force legacy auth via the `SignatureAuthAllowed=0` GPO, or use an external NTP source). *Proven live 2026-12-16: a WS2022 client in an FL2016 domain on the standard image gets "no time data"; the same case with WS2025 on the ahead-of-release image synchronizes (Source = the DC); and a WS2022 in an FL2008R2 domain on the standard image synchronizes with **classic** signing (Source = DC, sc_verify `NERR_Success`).*

:::caution[One-way — temporary, for as long as the version gap lasts]
While the ahead-of-release image carries a **Samba pre-release** (4.26.0pre1) newer than the standard image (4.24.x), a domain provisioned on it **cannot move back to the standard image**: that would be a **downgrade of the directory database**, which Samba refuses (and the agent's version guard blocks). The choice is therefore made **when the domain is created**. **This restriction is transient**: it disappears as soon as the version gap closes — when [#14757](https://bugzilla.samba.org/show_bug.cgi?id=14757) is **merged into a release** (the standard image can then carry it) or when the **standard image's Samba reaches 4.26**. So choose the image **by the target FL**: FL2012+ (including FL2016) ⇒ ahead-of-release image for signed time; FL ≤ 2008R2 ⇒ standard image.
:::

## Owning the fork, properly

The real risk of a DC (a **Tier 0** asset) is not the binary's "non-standardness" but the **security-patch cadence**. So:

- **Documented provenance**: branch, author, changes, rationale (this ADR + the build recipe).
- **Rebase on Samba security releases**: a Samba CVE fix must reach the image without delay.
- **No publishing** of the image as "standard Samba": the origin is explicit.

## Return criterion to a released version

Drop the fork and build on a **released Samba** as soon as **both** of the following fixes are in a **release**:

1. MS-SNTP Extended support ([#14757](https://bugzilla.samba.org/show_bug.cgi?id=14757));
2. the restore-DNS fix (see `hack/samba-restore-dns-bugzilla.md`).

**Status as of 2026-12-15:** [#14757] still **NEW**, no merge → the fork is still needed. To be re-checked at each Samba release cycle.

## Links

- [Samba bug #14757 — MS-SNTP extended authenticator in ntp_signd](https://bugzilla.samba.org/show_bug.cgi?id=14757)
- [MS-SNTP — Authentication Response Behavior](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-sntp/368e442b-9507-4f1e-8ca5-9758d6e36dc8)
