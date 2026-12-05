# Repository and release checklist

- [x] Dependencies resolved by the npm lockfile and installed with `npm ci` in automation.
- [x] Type checks, deterministic rules, HTTP integration, browser tests, and a bounded stress run are release checks.
- [x] Compose data uses a named volume. The service runs as a non-root user on a read-only container root, with a loopback port binding.
- [x] The denial and retry tests cover expired versions, role checks, over-capacity watches, duplicate keys, and transaction rollback.
- [x] Build output, database files, environment files, test traces, and Android signing files are ignored.
- [x] Public rehearsal uses fake data and requires zero credentials. Public GitHub Actions use read access unless the Pages publish job requests its deployment permissions.
- [x] API inputs are bounded and validated. Role comes from the server's credential mapping. Live actions require online revision checks.
- [ ] For a real shared installation, provision authentication per user, authorization per rehearsal, TLS, backups and a retention policy. Keep the single-writer limit until load tests justify a new topology.
- [ ] For store delivery, use managed app signing and an Android release build. The local APK is debug-signed.
