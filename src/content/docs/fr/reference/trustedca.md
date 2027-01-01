---
title: "SambaTrustedCA"
---

`SambaTrustedCA` (nom court `stca`) publie le certificat d'une **CA externe** dans les magasins de confiance PKI du domaine, pour que les certificats émis par cette CA soient reconnus — ouverture de session par certificat (PKINIT), EAP-TLS. Domaine **Managed** seulement.

La CA reste externe (OpenBao/Vault, ou toute CA pilotée par cert-manager). CNDS publie seulement son certificat : il n'émet rien et ne détient pas la clé de la CA.

## Exemple

```yaml
# Secret portant le certificat de la CA (ici produit par cert-manager : clé ca.crt).
apiVersion: cnds.dev/v1alpha1
kind: SambaTrustedCA
metadata:
  name: entreprise
  namespace: ad
spec:
  domainRef:
    name: corp
  caSecretRef:  # Secret avec une clé ca.crt (PEM)
    name: ca-entreprise
  # ntAuth: true        # publie dans NTAuthCertificates (confiance pour le logon par cert)
  # rootStore: true     # publie dans « Certification Authorities » (racines de confiance)
```

## Champs

| Champ | Description |
| --- | --- |
| `domainRef` | Le `SambaDomain` (Managed) cible. |
| `caSecretRef` | Secret portant le ou les certificats de la CA en PEM. Un Secret CA de cert-manager convient (clé `ca.crt`). Chaque bloc `CERTIFICATE` est publié. |
| `key` | Clé du Secret (défaut `ca.crt`). |
| `ntAuth` | Publier dans `CN=NTAuthCertificates` (défaut vrai) : autorise les certificats de cette CA pour l'ouverture de session par certificat. |
| `rootStore` | Publier dans `CN=Certification Authorities` (défaut vrai) : point de distribution des racines de confiance du domaine. |
| `deletionPolicy` | `Delete` (défaut) retire les objets publiés ; `Orphan` les laisse. |

## Statut

| Champ | Description |
| --- | --- |
| `publishedSerials` | Numéros de série (hex) des certificats publiés. |
| `ntAuthDN` | Objet NTAuthCertificates quand `ntAuth` est actif. |
| `rootStoreDNs` | Objets créés sous « Certification Authorities ». |
| `conditions` | `Ready`. |

:::caution[Prise en compte : redémarrez le pod du DC]
Les ancres de confiance du KDC sont construites au démarrage du DC. Après avoir publié une nouvelle `SambaTrustedCA` ou retiré une existante, le KDC ne la prend en compte qu'après un redémarrage du pod du DC (un à la fois). Sinon, le KDC « ne voit pas » la nouvelle CA alors que la `SambaTrustedCA` est `Ready` et que `publishedSerials` est renseigné ; l'opérateur signale l'écart via la condition `PKIAnchorsPending` sur le `SambaDomain`.
:::

Publier la CA rend le domaine confiant envers elle. L'ouverture de session par certificat se complète avec le certificat KDC et la configuration PKINIT, activés par [`SambaDomain.spec.pkinit`](/fr/reference/pkinit/). L'enrôlement et l'autoenrollment des certificats clients sont fournis par [`SambaCertEnrollment`](/fr/reference/cert-enrollment/), qui peut d'ailleurs publier sa CA via une `SambaTrustedCA` managée (`publishCA`).
