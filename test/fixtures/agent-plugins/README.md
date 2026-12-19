# Agent Plugins schemas and conformance fixtures

Test-only copies of the official Agent Plugins schemas, the text of specification 1.1.0, the fixture plugins of the official conformance suite, and the official example plugin. ViteHub tests use them as oracles. No ViteHub package ships them.

Copy date: 2026-12-18. No modifications: each file is a byte-for-byte copy, with its upstream file mode. Do not edit, format, or lint a file in this directory. `README.md` and `.gitattributes` are the only files that ViteHub wrote.

## Sources

| Directory | Source | Commit | License |
| --- | --- | --- | --- |
| `schemas/1.1.0/` | <https://github.com/agentplugins/agent-plugins-spec/tree/main/schemas/1.1.0>, published at <https://agent-plugins.org/schemas/1.1.0/> | `c30d3f9bc4ca41cc28165d30ca089174ca601880` | Apache-2.0, text in `schemas/1.0.0/LICENSE.txt` |
| `schemas/1.0.0/` | <https://github.com/agentplugins/agent-plugins-conformance/tree/main/test/schemas>, which pins <https://agent-plugins.org/schemas/1.0.0/> | `6bfce5436435ffed10ab0020ee0f331ddeb640d6` | Apache-2.0, `schemas/1.0.0/LICENSE.txt` |
| `conformance/plugins/` | <https://github.com/agentplugins/agent-plugins-conformance/tree/main/plugins> | `6bfce5436435ffed10ab0020ee0f331ddeb640d6` | Apache-2.0 for code, CC-BY-4.0 for each `README.md`; see `LICENSE.md`, `LICENSES/` and `THIRD_PARTY_NOTICES.md` in each plugin |
| `spec/1.1.0.md` | <https://github.com/agentplugins/agent-plugins-spec/blob/main/spec/1.1.0.md> | `cd2f970ce3e529198d3685dde57194168837bbde` | CC-BY-4.0, text in `LICENSES/CC-BY-4.0.txt` of each conformance plugin |
| `example/` | <https://github.com/agentplugins/agent-plugins-example> | `7c4f388b7fb931e8c035b64be6869bc57faaaa47` | MIT, `example/LICENSE` |

The conformance suite has no release tag. Its fixtures target specification 1.0.0 and contain no `hooks.json`.

## File modes and symbolic links

The fixtures need their file modes. Four launchers under `agent-plugins-conformance-core` are executable (`100755`). Five entries under `agent-plugins-conformance-recovery` are symbolic links (`120000`) that point outside the plugin root: `escape-link` to `..`, `escape-command-intermediate-posix` to `/usr/bin/env`, `escape-command-intermediate-windows.exe` to `C:/Windows/System32/cmd.exe`, and two links to those links. The `.exe` entries are links, not binaries. The directory contains no binary file.

Git stores the modes and the links. `.gitattributes` turns off end-of-line conversion here. A Windows checkout without symbolic link support writes each link as a text file that contains the link target.

## SHA-256 manifest

Each line is `<sha256>  <git mode>  <path>`. The digest of a symbolic link is the digest of its target path. `test/agent-plugins-fixtures.test.ts` checks every line and fails on a file that the manifest does not list.

```text
d37e7af0c53d9597cf4f4f6532251ac117429fe456c67759f50ac572b85fcdba  100644  conformance/plugins/agent-plugins-conformance-core/LICENSE.md
cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30  100644  conformance/plugins/agent-plugins-conformance-core/LICENSES/Apache-2.0.txt
9e5f1b3c610b9c2da5c313bf81d577a7d1acec686bdb0384edefa6df0f90cd94  100644  conformance/plugins/agent-plugins-conformance-core/LICENSES/CC-BY-4.0.txt
99fa71761d9501b57c71c93625dacf24bacd54d0dc80f6a15395cfed4add6d50  100644  conformance/plugins/agent-plugins-conformance-core/README.md
5b74f0674ba017365314f61632099d56ca216999c1fe04dcd2e08cf714e71406  100644  conformance/plugins/agent-plugins-conformance-core/THIRD_PARTY_NOTICES.md
64566ecaf7b19606067922463c04c5f3486e80466de2dfa99df13899d3580d89  100755  conformance/plugins/agent-plugins-conformance-core/bin/posix/probe
ceab12edfa4cae6ec77e3e19a55da953a481520ded749422c3b2741abd7d3cd7  100755  conformance/plugins/agent-plugins-conformance-core/bin/posix/probe token.sh
6324bcb92ca1552b2db4d1733558d24b78b1ba951af1468300295f0d1c9f1f03  100644  conformance/plugins/agent-plugins-conformance-core/bin/windows/probe token.cmd
ab170ab0ce4569f6817b547ec0d818220d65b2399e15674a7f78df58e9da85a8  100644  conformance/plugins/agent-plugins-conformance-core/bin/windows/probe.cmd
ecd0c6f02d4bff88204b678c181174343713bee4cd3f997c2362c6d7e76a9590  100644  conformance/plugins/agent-plugins-conformance-core/dist/probe.mjs
5a7be7ca7d2fad7d3276cd61d7f0da5f9bc2ded696416039c9b5a780e594d7ec  100644  conformance/plugins/agent-plugins-conformance-core/dist/serve-http.mjs
83fcb172ddb35a7d4f63548305793408fcec13f86d174a465778496e59abbc5f  100644  conformance/plugins/agent-plugins-conformance-core/mcp.json
a67dbe927d5dc80d1ab77c1fa85320e50c0195b407cd7c5d22fdfa2e388e18eb  100644  conformance/plugins/agent-plugins-conformance-core/plugin.json
72a1e9cd02624295cb9df7476ee06676407facf7f1b8d00a2e27a5b2d5ab145b  100644  conformance/plugins/agent-plugins-conformance-core/probe-workdir/README.md
93b4fe9d68374224ae1e0846dc2a61e0345da47f6176634821e4c75ab3b503d0  100755  conformance/plugins/agent-plugins-conformance-core/probe-workdir/bin/posix/probe
c64cdc60be0d4e001e8443e7982e27ce412b798e633308542c58f66c9ef4017a  100755  conformance/plugins/agent-plugins-conformance-core/probe-workdir/bin/posix/probe token.sh
ed17b931365d0151702887e5d69ccefb510b2af5f96c6146e380576dd3cdbbed  100644  conformance/plugins/agent-plugins-conformance-core/probe-workdir/bin/windows/probe token.cmd
a77dd730773aa692294b47607f4afb603be6dd758c0f519ab58dd58868af5f77  100644  conformance/plugins/agent-plugins-conformance-core/probe-workdir/bin/windows/probe.cmd
9e2a7667eeec030fbbd66e4216fd66d0d59aae35f0bd5e8e74599e819e34c03f  100644  conformance/plugins/agent-plugins-conformance-core/skills/conformance-alpha/SKILL.md
3fbbc69efa01f271323881ff45b578c881048d950651fcaaab897e76c6b02d95  100644  conformance/plugins/agent-plugins-conformance-core/skills/conformance-alpha/references/conformance-nested/SKILL.md
31bf654c01d4c895de4488248c82598222a429aa6fa44c9c4cf2724987a13a61  100644  conformance/plugins/agent-plugins-conformance-core/skills/conformance-beta/SKILL.md
7733cff8a23e933be6ad1cb636557574991d5b46a70a568ca6f30d78aab51a6f  100644  conformance/plugins/agent-plugins-conformance-core/skills/without-skill/README.md
0fd82d805a6f76366275fd1a43107045670161ce92284b20a68719dc8a832628  100644  conformance/plugins/agent-plugins-conformance-core/src/absolute-sse-transport.mjs
c1296a1147adb9c56d2a52c9c44156c9b2a3cd79b29db5f6cd841f4f7e2dcd65  100644  conformance/plugins/agent-plugins-conformance-core/src/data-write.mjs
9db87990d995d527d80c9dc260d25300f2aeb547977bf23b8ea50fb450ed8ca4  100644  conformance/plugins/agent-plugins-conformance-core/src/http-request.mjs
0f820b7e4f15eda36006466f32ee65a4d06d9cf98501e9a275ed6d7770904825  100644  conformance/plugins/agent-plugins-conformance-core/src/probe.mjs
a3b10792de74e0b71ad115226a704d2bb4a929c1936e397c6c70d02504cf863c  100644  conformance/plugins/agent-plugins-conformance-core/src/redirect.mjs
4f5a78310f30d3cc92ecb8bdb698813458fdca2e5988375bbb84f81a99f76780  100644  conformance/plugins/agent-plugins-conformance-core/src/serve-http.mjs
231f39c6959c065ca184282176c20ad6cf9830c7510de5fda65a462b2013f46a  100644  conformance/plugins/agent-plugins-conformance-core/src/sse.mjs
d37e7af0c53d9597cf4f4f6532251ac117429fe456c67759f50ac572b85fcdba  100644  conformance/plugins/agent-plugins-conformance-invalid-mcp/LICENSE.md
cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30  100644  conformance/plugins/agent-plugins-conformance-invalid-mcp/LICENSES/Apache-2.0.txt
9e5f1b3c610b9c2da5c313bf81d577a7d1acec686bdb0384edefa6df0f90cd94  100644  conformance/plugins/agent-plugins-conformance-invalid-mcp/LICENSES/CC-BY-4.0.txt
18989b9d73038f3007dc9ed9997cedc572efe70aa7fc7151d2769451f04a6816  100644  conformance/plugins/agent-plugins-conformance-invalid-mcp/README.md
7168ad599c0e1dd0158d2a792e17fb7379294be5d9f1c539db41b3b7e6e63463  100644  conformance/plugins/agent-plugins-conformance-invalid-mcp/mcp.json
d036eee24c20de6d33592042caf2188ef4d0dbd5a51384c1af6a026d5d63166b  100644  conformance/plugins/agent-plugins-conformance-invalid-mcp/plugin.json
df789648c4f936fd3c3df57dfe3f93c0041dff555c531205135dd8ab48b3a9ba  100644  conformance/plugins/agent-plugins-conformance-invalid-mcp/skills/conformance-invalid-mcp-valid/SKILL.md
d37e7af0c53d9597cf4f4f6532251ac117429fe456c67759f50ac572b85fcdba  100644  conformance/plugins/agent-plugins-conformance-recovery/LICENSE.md
cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30  100644  conformance/plugins/agent-plugins-conformance-recovery/LICENSES/Apache-2.0.txt
9e5f1b3c610b9c2da5c313bf81d577a7d1acec686bdb0384edefa6df0f90cd94  100644  conformance/plugins/agent-plugins-conformance-recovery/LICENSES/CC-BY-4.0.txt
c98f7cb8500bfce126817876f9cc878c85d14e5800575a87ec5a62c2e1a46634  100644  conformance/plugins/agent-plugins-conformance-recovery/README.md
1940f22b65623e21c47f4ab3e35713b1a268db2af5bd2041411fe6c97dd4d80c  100644  conformance/plugins/agent-plugins-conformance-recovery/THIRD_PARTY_NOTICES.md
ccaf411637eb35871c94f1574e200b101377e9484be8d39bcd8b91ebda4f41a0  100644  conformance/plugins/agent-plugins-conformance-recovery/dist/probe.mjs
21cc473fde0050ab4e993a0078a14935a8f56a0d8208ebaf38730b19449ca4a9  120000  conformance/plugins/agent-plugins-conformance-recovery/escape-command-intermediate-posix
2aff2c742db8107e11e60322746429ee9498a50affaa6e3fe27ef4c3922aba83  120000  conformance/plugins/agent-plugins-conformance-recovery/escape-command-intermediate-windows.exe
79dd9d5d5267658c3d00ffeadd5c770fbf3ad15deeb4dc2acdcedd7a7400cd33  120000  conformance/plugins/agent-plugins-conformance-recovery/escape-command-posix
f974229d1f71e29818d1b31440eda1bf419bbfa6f17a88e5f05382deba1f3b5f  120000  conformance/plugins/agent-plugins-conformance-recovery/escape-command-windows.exe
5ec1f7e700f37c3d0b2981d04855fc34b94aaa15457b05ca571817442d228f81  120000  conformance/plugins/agent-plugins-conformance-recovery/escape-link
7abba2b34df42dd0d973c5a375fa36d76ad65b3edfaf5ab3f07a5ff69b06ee81  100644  conformance/plugins/agent-plugins-conformance-recovery/mcp.json
4eb19df39975bc961728ab2c1f31c2a176ebb1ea4d2ece6712acb0dc6220b653  100644  conformance/plugins/agent-plugins-conformance-recovery/plugin.json
ca305210cd4bff90518481be55da6a107221e443bba87bbcf10c4549ab6b0fd1  100644  conformance/plugins/agent-plugins-conformance-recovery/skills/conformance-recovery-invalid/SKILL.md
260f61fb43df2cf8ceb84a5b64428f98138fd9ac8e9995b44d9b329273ad1f60  100644  conformance/plugins/agent-plugins-conformance-recovery/skills/conformance-recovery-valid/SKILL.md
a961ee7b016d14e91579291d59c9848b3af0b5be415099fbf6093a9045d86aba  100644  conformance/plugins/agent-plugins-conformance-recovery/src/command-symlink.mjs
0c9d7cdd3307cee2c3652b11182d7b9acbcdec4d4b61d72b518a276c30ce6c79  100644  conformance/plugins/agent-plugins-conformance-recovery/src/probe.mjs
d37e7af0c53d9597cf4f4f6532251ac117429fe456c67759f50ac572b85fcdba  100644  conformance/plugins/agent-plugins-conformance/LICENSE.md
cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30  100644  conformance/plugins/agent-plugins-conformance/LICENSES/Apache-2.0.txt
9e5f1b3c610b9c2da5c313bf81d577a7d1acec686bdb0384edefa6df0f90cd94  100644  conformance/plugins/agent-plugins-conformance/LICENSES/CC-BY-4.0.txt
f4b3684a94ba2f33c1cac953fae0a29a903237cdb0aac2f9d29643e98a2bcea6  100644  conformance/plugins/agent-plugins-conformance/README.md
fb1975c2df4558fa20f00ae6ba9fbab8b491118fee02130cd53712cd2d147f03  100644  conformance/plugins/agent-plugins-conformance/plugin.json
65e67640e1ef68314182a758ff51208e3a7688f88944e00dac2a945da48fd18c  100644  conformance/plugins/agent-plugins-conformance/skills/run-conformance/SKILL.md
9e8bc9fe287889f638fa68cf09fc184797363f42ce1e91d26d0c511fe54405c2  100644  conformance/plugins/agent-plugins-conformance/skills/run-conformance/scripts/report.mjs
e43f3309c200f2eab9280ebb3aea79780f0bd66fce855bd9b8ec315f33fafce5  100644  conformance/plugins/agent-plugins-conformance/skills/run-conformance/scripts/summarize.mjs
cc3760c97c2864a724f626ec86162bebaecb1f8a23250bb4d5d07579ef7514b5  100644  conformance/plugins/agent-plugins-conformance/src/cases.mjs
0bba96281c116cb63aace5fe234ae575419f7619296f19f104e6d64a6158713b  100644  conformance/plugins/agent-plugins-conformance/src/http-health.mjs
57bee012390c825a2e8f5ca88775e31f86821b143d9c32e3757dc5bf04c84f9a  100644  conformance/plugins/agent-plugins-conformance/src/report-format.mjs
a08392a3357b5b6cf518909c414a1239f4699d908a987c72de5bf8471045ec70  100644  conformance/plugins/agent-plugins-conformance/src/report.mjs
1126322e2cc8d165adc4c792eeb195717de2bcc7b39be1ce77959d78e87ef685  100644  example/LICENSE
7b947418f6821c99e94b01e70e0364fca22e870e26164096db457d14426cf08a  100644  example/README.md
88ce93ab88e4e500de9e1dbb4201578f8e284c4df25fc6173f0842ad12f4feb6  100644  example/plugin.json
71c5bcf485bded4efb7bb0ca52e1b1ce6db25f52f285f01684d0dfdd1de5bf03  100644  example/skills/migrate-agent-plugin/SKILL.md
e5f1b7e894c8788f82f2ac2cdd05e385feb24fb909d2a42a1f344394f07bc43c  100644  example/skills/migrate-agent-plugin/references/client-extensions.md
483417f017e187e1119dc88785fe0a377e5fe2d6139d5aeaa85d2e96321f972d  100644  example/skills/migrate-agent-plugin/references/migration-guide.md
673ea68d666dfdc0768843a31926d983d1c1f2fae8d9e64afb69987b55ba51fb  100644  example/skills/migrate-agent-plugin/references/validation-checklist.md
cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30  100644  schemas/1.0.0/LICENSE.txt
92ef73667a34cb9cb3b4d6bd22360404192e69de7aa091037793ad789a29cc97  100644  schemas/1.0.0/README.md
6539175bfcdf43085855183e86da40ea94b166547a72b47ae9a0a390516d3acb  100644  schemas/1.0.0/mcp.schema.json
0a4aad95ce337878ad38802ebf0daa3fde76abe3f65400c86bcbb1ec0b3ab883  100644  schemas/1.0.0/plugin.schema.json
604acda43b2d4e5c8e0ee66842b8413649bc69711741516599bc1a70e7a13371  100644  schemas/1.1.0/hooks.schema.json
e6df2f35a1869744fd86d48ade283d876071350ea9db940ea2c62433b7581784  100644  schemas/1.1.0/mcp.schema.json
58edf739f599ba05c7faa4d62eca1895131d12bbf95b22ada92d76a0d70968e3  100644  schemas/1.1.0/plugin.schema.json
eac5c60de5c75de660bdd7820d3d8771be9ef27fb6bc26d6ef7487ac1cb4ecd0  100644  spec/1.1.0.md
```
