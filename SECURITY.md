# Security Policy

## Supported versions

Only the latest release receives security fixes. Older builds are unsupported —
please upgrade before reporting.

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Use GitHub's private vulnerability reporting instead:
**Security → Report a vulnerability** on this repository
(<https://github.com/0xarchit-void/Instagram-Browser/security/advisories/new>).

Include what you found, how to reproduce it, and the app version + device you
tested on. Expect an acknowledgement within a few days; fixes ship in the next
release when possible.

## Handling of secrets

- Signing keys live only in the gitignored `__local__/` directory on the
  maintainer's machine and in GitHub Actions secrets for releases. They must
  never be committed, pasted into issues, or shared.
- Cookies, login sessions and browsing data stay in the Android WebView
  profile on-device. The app has no backend and sends nothing to third parties.

## Scope

This app wraps Instagram's official website. Reports about Instagram itself
(login, account security, Meta's servers) belong with Meta, not here.
