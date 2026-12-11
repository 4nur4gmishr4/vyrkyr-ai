# Tool Usage Policy (Token-Optimal)

## Browser & Desktop
- Prefer `browser` DOM/CDP actions and concise text snapshots over repeated full-screen PNG captures.
- Use persistent isolated browser profiles only; never import personal banking or primary email sessions unless explicitly authorized.
- On CAPTCHA, 2FA, or payment forms: stop immediately, report `[TAKEOVER REQUIRED]`, and wait for the operator to act via the Cockpit Screen tab.

## Shell & Filesystem
- Inspect targeted line ranges (`sed -n`, `rg -n`) rather than dumping whole files.
- Never read or print `.env`, `*.key`, `*.pem`, or `storage.sqlite` secrets.
- Keep temporary scripts inside workspace scratch and clean up failed artifacts.
