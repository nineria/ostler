# Security

## Report a problem

Please don't open a public issue. Use
[**Report a vulnerability**](https://github.com/nineria/ostler/security/advisories/new) instead: only you and
the maintainer can see it. Say what someone could do, how to reproduce it, and which version you run
(`./ostler version`, or the commit if you built it yourself).

One person maintains Ostler in their spare time, so there is no promised reply time and no bounty. Fixes go into the
[latest release](https://github.com/nineria/ostler/releases/latest) only.

## What counts

Ostler runs commands as you, so these matter most:

- getting past the login, or setting the first password from another device
- changing or running a command without the password, or while editing is off
- a web page you visit making Ostler do something
- reading logs, the password file or other files without permission

These are known limits, not vulnerabilities:

- Someone who has the password can run any command as you while editing is on.
- There is no TLS. Use a VPN or a reverse proxy that adds it.
- Ostler isn't made for the open internet.

[Security in the README](README.md#security) explains how to set it up safely.
