# MCOP plugin privacy

This notice covers the MCOP trace replay and evidence audit skills distributed by KullAILABS. Both scripts run in the environment provided by your host application. That environment may be a cloud workspace or your own computer.

## Data and purpose

You choose which event IDs, context, decisions, receipts, claims, source labels and weights to provide. These may include personal information if you put it in the input. The scripts use these fields to compute trace and etch hashes, compare receipts, identify repeated inputs and assess the supplied evidence. Use anonymous IDs and remove secrets and personal details before sharing.

## Processing and retention

The scripts read JSON from standard input and return results through standard output or errors through standard error. They make no network requests, use no account tokens and send no information to KullAILABS or third parties. They keep input in process memory for the duration of the run, with no plugin database, usage logs or telemetry. KullAILABS receives and retains no run data through the plugin.

Your host handles prompts, uploads, execution, outputs and any files you ask it to create. Its retention, access and deletion settings apply. Use those controls to manage the conversation and remove saved files. People with access to those materials may see your data. Treat hashes as potentially sensitive because someone could test guesses against them.

## Support

For privacy questions, contact [KullAILABS](mailto:kevin@kullailabs.com). Support messages are separate from plugin runs. [GitHub issues](https://github.com/Kuonirad/MCOP-Framework-2.0/issues) are public. Use synthetic examples there and never post private traces or credentials.
