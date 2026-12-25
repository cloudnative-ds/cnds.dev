---
title: Join a Linux machine to the domain
---

The domain is hardened: NTLM is disabled (`ntlm auth = disabled`). A Linux host therefore joins the domain over **Kerberos**, via `realmd`/`SSSD` (or `adcli` alone). The administration account is given as a **UPN** (`administrator@corp.example.org`), never NetBIOS (`CORP\administrator` → NTLM fallback, refused). Once joined, SSSD exposes the domain's users and groups to NSS/PAM: SSH login, `sudo`, `id` — all resolve domain identities.

## Prerequisites

1. **Host DNS → the DC.** The resolver must point at the domain controller (the `LoadBalancer` IP of the DC's DNS service): it publishes the domain's `SRV` records. On a `systemd-resolved` host, the simplest is to pin it:
   ```bash
   systemctl stop systemd-resolved
   rm -f /etc/resolv.conf
   printf 'nameserver 192.168.0.202\nsearch corp.example.org\n' > /etc/resolv.conf   # DC IP
   ```
2. **Clock in sync.** Kerberos rejects a skew > 5 min. The DC serves NTP (`ntpService`); sync the host against it (`chrony`/`systemd-timesyncd`).
3. **Packages.**
   - Debian/Ubuntu: `apt install -y realmd sssd sssd-tools adcli krb5-user samba-common-bin packagekit libnss-sss libpam-sss`
   - RHEL/Fedora: `dnf install -y realmd sssd adcli krb5-workstation samba-common-tools oddjob oddjob-mkhomedir`

## Join (Kerberos)

```bash
realm discover corp.example.org        # must list type: kerberos, server-software: active-directory
echo '<password>' | realm join -U administrator@CORP.EXAMPLE.ORG corp.example.org
```

`realm join` goes through `adcli` in Kerberos (SASL/GSSAPI): no NTLM, consistent with the hardening. It creates the machine account in the directory, drops a keytab (`/etc/krb5.keytab`), and writes the SSSD configuration (`/etc/sssd/sssd.conf`).

To create the home directory automatically on first login, enable `pam_mkhomedir` (Debian: `pam-auth-update --enable mkhomedir`; RHEL: `authselect enable-feature with-mkhomedir` + `systemctl enable --now oddjobd`).

### Verify

```bash
realm list
#   realm-name: CORP.EXAMPLE.ORG
#   configured: kerberos-member            ← joined
#   login-formats: %U@corp.example.org

id administrator@corp.example.org          # AD UID + AD groups (Domain Admins, …) resolved by SSSD
getent passwd e2edir@corp.example.org      # an AD user shows up in NSS
echo '<pw>' | kinit administrator@CORP.EXAMPLE.ORG && klist   # TGT krbtgt/CORP.EXAMPLE.ORG → Kerberos auth OK
```

On the DC, the machine account appears in the directory:
```bash
samba-tool computer list | grep -i "$(hostname)"   # e.g. IP-10-20-1-181$
```

By default SSSD requires the UPN (`%U@realm`) at login. To allow the short name, set `use_fully_qualified_names = False` in `/etc/sssd/sssd.conf`, then `systemctl restart sssd`. Restrict who may log in with `realm permit -g "linux-admins@corp.example.org"` (otherwise `realm permit --all`).

### Troubleshooting

- **`realm discover` finds nothing / join `Couldn't authenticate`**: DNS does not point at the DC, or the `SRV` records don't resolve → check `/etc/resolv.conf` and `host -t SRV _ldap._tcp.corp.example.org`.
- **`Preauthentication failed` / `Clock skew too great`**: clock out of sync → sync against the DC's NTP.
- **The join attempts NTLM and fails**: you presented the account as NetBIOS (`CORP\admin`). Use the **UPN** (`admin@CORP.EXAMPLE.ORG`).
- **`id user` does not resolve**: `sssd` is not running (`systemctl status sssd`) or NSS doesn't include `sss` (`/etc/nsswitch.conf`: `passwd: files sss`).

:::note[The join is a client-side operation, as for Windows]
The operator does not join hosts: it provides the directory. The Linux join is an ops action on the host (`realm join`), exactly like the Windows join. Since CNDS is standard Active Directory (Samba), any AD client — Windows, Linux `realmd`/SSSD, macOS — joins it with nothing CNDS-specific, on the single condition of speaking Kerberos (NTLM-off domain).
:::
