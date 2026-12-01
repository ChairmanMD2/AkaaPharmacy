# Customer storefront deployment payload

The `.gz` files in this directory are the exact source-file updates for the customer storefront release. Vercel runs `scripts/restore-customer-payloads.mjs` before the Vite build to restore each file to its normal project path.

Keep the payloads and restore script together. When replacing these files with ordinary source commits in a future cleanup, remove the restore step from `vercel.json`.
