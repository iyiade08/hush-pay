# HushPay frontend

The Next.js app for HushPay. It includes the public landing page, payroll
dashboard, CSV payroll flow, Freighter wallet integration, and Stellar
confidential-token interactions.

## Routes

- `/` — HushPay landing page
- `/dashboard` — payroll workspace overview
- `/payroll` — CSV review, wallet preflight, payment execution, and metadata
  history
- `/wallet` — confidential-token account actions
- `/auditor` — decrypt testnet activity with the demo auditor key
- `/verify` — selective-disclosure verification
- `/advanced` and `/admin` — advanced token deployment and administration

## Setup

Follow the repository-root [README](../README.md) for installing dependencies
and starting both the Next.js app and Django API.

The app's browser-side proof generation requires the cross-origin-isolation
headers configured in `packages/app/next.config.mjs`. The `predev` and `prebuild`
scripts vendor the SDK-pinned bb.js browser files into the ignored
`packages/app/public/vendor/` directory.

The auditor requires `NEXT_PUBLIC_AUDITOR_SECRET_HEX` in the local
`packages/app/.env.local` file. Since the auditor decrypts in the browser, that
key is visible to visitors whenever configured. Use only a testnet demo key;
never use a production auditor key.
