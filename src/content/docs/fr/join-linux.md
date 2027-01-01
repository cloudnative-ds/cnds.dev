---
title: "Rejoindre un poste Linux au domaine"
---

Le domaine est durci : NTLM est désactivé (`ntlm auth = disabled`). Un hôte Linux rejoint donc le domaine en **Kerberos**, via `realmd`/`SSSD` (ou `adcli` seul). Le compte d'administration se présente sous forme **UPN** (`administrateur@corp.example.org`), jamais NetBIOS (`CORP\administrateur` → repli NTLM, refusé). Une fois joint, SSSD fournit les comptes et groupes AD à NSS/PAM : connexion SSH, `sudo`, `id`, tout résout les identités du domaine.

## Prérequis

1. **DNS de l'hôte → le DC.** Le résolveur doit pointer le contrôleur de domaine (l'IP `LoadBalancer` du service DNS du DC) : c'est lui qui publie les `SRV` du domaine. Sur un hôte `systemd-resolved`, le plus simple est de le figer :
   ```bash
   systemctl stop systemd-resolved
   rm -f /etc/resolv.conf
   printf 'nameserver 192.168.0.202\nsearch corp.example.org\n' > /etc/resolv.conf   # IP du DC
   ```
2. **Horloge synchronisée.** Kerberos refuse un décalage > 5 min. Le DC sert le NTP (`ntpService`) ; synchronisez l'hôte dessus (`chrony`/`systemd-timesyncd`).
3. **Paquets.**
   - Debian/Ubuntu : `apt install -y realmd sssd sssd-tools adcli krb5-user samba-common-bin packagekit libnss-sss libpam-sss`
   - RHEL/Fedora : `dnf install -y realmd sssd adcli krb5-workstation samba-common-tools oddjob oddjob-mkhomedir`

## Join (Kerberos)

```bash
realm discover corp.example.org        # doit lister type: kerberos, server-software: active-directory
echo '<mot-de-passe>' | realm join -U administrateur@CORP.EXAMPLE.ORG corp.example.org
```

`realm join` passe par `adcli` en Kerberos (SASL/GSSAPI) : aucun NTLM, cohérent avec le durcissement. Il crée le compte machine dans l'annuaire, dépose un keytab (`/etc/krb5.keytab`) et écrit la configuration SSSD (`/etc/sssd/sssd.conf`).

Pour créer automatiquement le répertoire personnel à la première connexion : activez `pam_mkhomedir` (Debian : `pam-auth-update --enable mkhomedir` ; RHEL : `authselect enable-feature with-mkhomedir` + `systemctl enable --now oddjobd`).

### Vérifier

```bash
realm list
#   realm-name: CORP.EXAMPLE.ORG
#   configured: kerberos-member            ← joint
#   login-formats: %U@corp.example.org

id administrateur@corp.example.org          # UID AD + groupes AD (Domain Admins, …) résolus par SSSD
getent passwd e2edir@corp.example.org       # un user AD apparaît dans NSS
echo '<pw>' | kinit administrateur@CORP.EXAMPLE.ORG && klist   # TGT krbtgt/CORP.EXAMPLE.ORG → auth Kerberos OK
```

Côté DC, le compte machine apparaît dans l'annuaire :
```bash
samba-tool computer list | grep -i "$(hostname)"   # p.ex. IP-10-20-1-181$
```

Par défaut SSSD exige l'UPN (`%U@realm`) à la connexion. Pour autoriser le nom court, posez `use_fully_qualified_names = False` dans `/etc/sssd/sssd.conf` puis `systemctl restart sssd`. Restreignez qui peut se connecter avec `realm permit -g "linux-admins@corp.example.org"` (sinon `realm permit --all`).

### Dépannage

- **`realm discover` ne trouve rien / join `Couldn't authenticate`** : DNS ne pointe pas le DC, ou les `SRV` ne résolvent pas → vérifiez `/etc/resolv.conf` et `host -t SRV _ldap._tcp.corp.example.org`.
- **`Preauthentication failed` / `Clock skew too great`** : horloge désynchronisée → synchronisez sur le NTP du DC.
- **Le join tente du NTLM et échoue** : vous avez présenté le compte en NetBIOS (`CORP\admin`). Utilisez l'**UPN** (`admin@CORP.EXAMPLE.ORG`).
- **`id user` ne résout pas** : `sssd` n'est pas actif (`systemctl status sssd`) ou NSS n'inclut pas `sss` (`/etc/nsswitch.conf` : `passwd: files sss`).

:::note[Join = opération côté client, comme pour Windows]
L'opérateur ne joint pas les hôtes : il fournit l'annuaire. Le join Linux est un geste d'ops sur le poste (`realm join`), au même titre que le join Windows. CNDS étant de l'Active Directory standard (Samba), tout client AD — Windows, Linux `realmd`/SSSD, macOS — s'y joint sans rien de spécifique à CNDS, à la seule condition de parler Kerberos (domaine NTLM-off).
:::
