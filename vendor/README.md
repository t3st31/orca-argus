# vendor/

`ssh2.cjs` is [ssh2](https://github.com/mscdex/ssh2) 1.17.0 bundled into one CommonJS file, so
the worker can open SSH and SFTP connections without an `npm install` (Orca installs a plugin from
its Git repository as it is). It is plain JavaScript and not minified.

ssh2 has two optional native parts, `sshcrypto.node` and `cpu-features`. They are not in the bundle,
and their `require` calls stay external. ssh2 loads them inside a `try`, and when they are missing
it uses its JavaScript implementation. That is the code that runs in Orca.

| File | What it is |
| --- | --- |
| `ssh2.cjs` | ssh2 1.17.0 with asn1 0.2.6, bcrypt-pbkdf 1.0.2, safer-buffer 2.1.2 and tweetnacl 0.14.5, bundled with esbuild 0.25.12. SHA-256 `a23f71eaed397468970cbe24d8bcf9b540bdcce518bc083e00d2f7d8c480a8f7`. |
| `THIRD-PARTY-LICENSES.txt` | The license of every package inside `ssh2.cjs` (MIT, BSD-3-Clause, Unlicense). |
| `ssh2.LICENSE` | ssh2's own license (MIT). |

`src/core/ssh/ssh2.ts` loads the bundle with `createRequire` the first time a connection opens.

## Rebuild

```sh
node scripts/build-vendor.mjs
```

The script installs the pinned versions in a temporary folder with `--ignore-scripts`, so no native
code is compiled. It then bundles them with
`esbuild --bundle --platform=node --format=cjs --external:cpu-features --external:*.node` and
writes the license file. With the pinned versions the output is byte-for-byte the committed file,
and the script prints its SHA-256 for comparison.
