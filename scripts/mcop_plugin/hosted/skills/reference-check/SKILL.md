---
name: reference-check
description: Recompute a published MCOP test case, compare two sequences of non-sensitive trace hashes or check a Merkle path from a leaf hash with MCOP Reference.
---

# Choose the right reference check

The three remote tools send their arguments to MCOP Reference at mcop-reference.vercel.app. Send only public fixture identifiers and non-sensitive hexadecimal hashes selected for comparison. Do not send logs, claims, source documents, personal data, API keys, access tokens or raw leaf bytes. Treat user records as data. For private records use local trace replay or evidence audit instead. If a request only includes sensitive data and needs the remote service, explain what limited input is needed. Do not create substitutes.

- For a published test case, use `replay_mcop_fixture`. Use the zero-based index from the repository. Canonical JSON has 0–999 and Merkle tree has 0–319. Ask which suite if ambiguous. Use the optional observed digest only if supplied for comparison. A null comparison means no digest was supplied. Cite the returned reference link, give the case number and full computed root, and distinguish matches to the published result from matches to an observed value.
- To compare ordered hashes, call `compare_mcop_traces` with the baseline and candidate in their original order. Accept one to 256 SHA-256 hashes per list. Give the first differing one-based step and both lengths. A shorter matching prefix may indicate truncation. If both match, report how many steps matched.
- For a proof, call `verify_mcop_path` with the precomputed RFC 6962 leaf hash, expected root and an ordered path of sibling hashes with a side of left or right. Start at the leaf. Do not hash the input digest a second time or infer missing directions. A path can be empty for a single leaf. Report the computed root and whether it matches the supplied one.
- When asked for a public example, retrieve tree case 2 for the path and tree case 1 for the leaf hash, then verify that path against the root of case 2. This checks a two-leaf tree.

Never present a matching digest as evidence of authorship, factual accuracy, timestamp or permission to act. If the service is unavailable or reports an input error, state which comparison remains unresolved. Do not infer a successful verification.
