# MCOP Reference

KullAILABS provides public MCOP reference checks and two local audit workflows.

Try “Replay MCOP tree case 2 and check its inclusion path using the leaf hash from tree case 1.” The public endpoint accepts only public test case selections, SHA-256 hashes and proof directions. Compare the resulting root to the [MCOP test corpus](https://github.com/Kuonirad/MCOP-Framework-2.0/tree/main/tests/parity).

Use the bundled trace replay and evidence audit scripts for private records in a host with Python 3.10 or later. These scripts never call the remote endpoint. The trace skill includes the [rfc8785.py 0.1.4 runtime](https://github.com/trailofbits/rfc8785.py/tree/4d9b161f6054301d98d0566e813d020fb019ee10) under its [Apache 2.0 license](skills/trace-replay/scripts/rfc8785/LICENSE). See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md) for MCOP attribution.

The [local replay workflow](skills/trace-replay/SKILL.md) writes `mcop-trace-v2` receipts. It records a skipped write as `SKIPPED_ETCh` with its score, signed delta, floor and reason. A matching skipped entry confirms the skip. Only `ETCHED` entries carry an Etch digest. Keep the original logs and roots to verify valid v1 receipts.

[Privacy](https://mcop-reference.vercel.app/privacy.html) · [Terms](https://mcop-reference.vercel.app/terms.html) · [Support](https://mcop-reference.vercel.app/support.html)
