## Cutloose — verified dependency removal: `ms@2.1.3`

**Outcome:** Proof passed · human-approved · awaiting review/merge

### What this PR does
- Removes `ms@2.1.3` from `package.json` and lockfile
- Adds `src/lib/replacements/ms.ts` (54 LOC, 0 runtime dependencies)
- Rewrites imports in 3 files (3 mechanical AST edits only)
- Adds 73 permanent behavioral tests in `tests/cutloose/ms.behavior.test.ts`

### Verification summary
| Check | Result |
|---|---|
| Behavioral corpus (captured + Breaker + regression + held-out + edge) | 540 / 540 matched |
| Baseline tests | 70 passed → 143 passed, 0 failed |
| Breaker counterexamples | 1 found · 1 fixed · 0 open |
| Mutation calibration | 0.97 (threshold 0.80) |
| Diff whitelist | PASS — Only whitelisted changes: 8 file(s) changed; existing tests untouched. |
| Clean-room similarity | 0.159 (threshold 0.20) |
| Purity & constraints | PASS — Pure & deterministic: 54 LOC in 1 file(s), no forbidden APIs, deterministic across repeat runs. |
| Typecheck & build | PASS — typecheck passed |
| Secret / leak scan | PASS — No credentials, canary values or secrets found in candidate or artifacts. |

### Counterexamples found & fixed
- **CX-001** (`CAPTURED`, round 1): `target("1y")` — original returns 31557600000 but candidate returns 31536000000 (FIXED in candidate v2)

### Behaviors deliberately left behind
- None reported.

### Value
- 1 package removed · 0 transitive packages removed · 0 install scripts removed
- Install size delta: -6721 bytes

### Verify locally
```bash
npx cutloose replay tr_01MAPG87WB8NSTTK6B9V6WDYRS --offline
```

### Evidence
- Trial: `tr_01MAPG87WB8NSTTK6B9V6WDYRS`
- Proof: `pf_01MAPG9A5YYBZ1483JMSJFN0P7` (evidence chain head `sha256:d324978405fb1009…`)
- Proof bundle: `.cutloose/proofs/tr_01MAPG87WB8NSTTK6B9V6WDYRS.json` (included in this PR)

**No auto-merge.** This PR was opened only after human approval in Cutloose.
