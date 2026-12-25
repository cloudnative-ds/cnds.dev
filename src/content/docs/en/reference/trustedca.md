---
title: "SambaTrustedCA"
---

`SambaTrustedCA` (short name `stca`) publishes an **external CA**'s certificate into the domain's PKI trust stores, so that certificates issued by that CA are recognized — certificate logon (PKINIT), EAP-TLS. **Managed** domain only.

The CA stays external (OpenBao/Vault, or any CA driven by cert-manager). CNDS only publishes its certificate: it issues nothing and holds no CA key.

## Example

```yaml
# Secret holding the CA certificate (here produced by cert-manager: ca.crt key).
apiVersion: cnds.dev/v1alpha1
kind: SambaTrustedCA
metadata:
  name: entreprise
  namespace: ad
spec:
  domainRef:
    name: corp
  caSecretRef:  # Secret with a ca.crt key (PEM)
    name: ca-entreprise
  # ntAuth: true        # publishes into NTAuthCertificates (trust for certificate logon)
  # rootStore: true     # publishes into "Certification Authorities" (trusted roots)
```

## Fields

| Field | Description |
| --- | --- |
| `domainRef` | The target `SambaDomain` (Managed). |
| `caSecretRef` | Secret holding the CA's certificate(s) in PEM. A cert-manager CA Secret works (`ca.crt` key). Each `CERTIFICATE` block is published. |
| `key` | Key of the Secret (defaults to `ca.crt`). |
| `ntAuth` | Publish into `CN=NTAuthCertificates` (defaults to true): authorizes this CA's certificates for certificate logon. |
| `rootStore` | Publish into `CN=Certification Authorities` (defaults to true): the domain's trusted-roots distribution point. |
| `deletionPolicy` | `Delete` (default) removes the published objects; `Orphan` leaves them. |

## Status

| Field | Description |
| --- | --- |
| `publishedSerials` | Serial numbers (hex) of the published certificates. |
| `ntAuthDN` | NTAuthCertificates object when `ntAuth` is active. |
| `rootStoreDNs` | Objects created under "Certification Authorities". |
| `conditions` | `Ready`. |

:::caution[Taking effect: restart the DC pod]
The KDC's trust anchors are built at DC startup. After publishing a new `SambaTrustedCA` or removing an existing one, the KDC only takes it into account after a restart of the DC pod (one at a time). Otherwise, the KDC "does not see" the new CA even though the `SambaTrustedCA` is `Ready` and `publishedSerials` is populated; the operator signals the discrepancy through the `PKIAnchorsPending` condition on the `SambaDomain`.
:::

Publishing the CA makes the domain trust it. Certificate logon is completed with the KDC certificate and the PKINIT configuration, enabled by [`SambaDomain.spec.pkinit`](/en/reference/pkinit/). Enrollment and autoenrollment of client certificates are provided by [`SambaCertEnrollment`](/en/reference/cert-enrollment/), which can in fact publish its CA through a managed `SambaTrustedCA` (`publishCA`).
