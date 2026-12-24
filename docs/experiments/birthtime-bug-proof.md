Proof at 3485fc9, 5 runs each, 2026-12-24.

| Bug | What users saw | Fixed code passes | Bug put back, test fails | Verdict | Evidence |
| --- | --- | --- | --- | --- | --- |
| 3485fc9 | 修改时间早于创建时间时，同步把修改时间拉到创建时间；原始 APFS 时间不能保留 | 5/5 | 5/5 | VERIFIED | [{"ctime":1500000000000,"mtime":1200000000000,"folder":false}] (seed -253460906) |

1 of 1 verified. 7 fix commits excluded.
