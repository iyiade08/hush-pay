# HushPay

HushPay is a Stellar Testnet prototype for confidential USDC payroll. An
employer uploads a CSV in the browser, reviews the recipients and total, then
approves confidential-token payments individually in Freighter. Employee names,
recipient addresses, CSV contents, and salary amounts are not sent to Django.

The public landing page and payroll dashboard are built with Next.js. Django
stores a minimal payroll history: run ID, employer public address, random
payment references, payment status, timestamps, and Stellar transaction hashes.
It does not independently verify transaction hashes on-chain.

## Testnet-only warning

This project is a demonstration, not production payroll software. Use only
Stellar Testnet accounts and funds. The confidential-token contracts, circuits,
and proof-verification path have not been independently audited for this app.

Confidential token transfers hide transfer amounts and confidential balances.
They do **not** hide sender or recipient wallet addresses. Deposit and withdrawal
amounts are public, and an auditor can decrypt the transfer amounts. The demo
auditor secret is embedded in the public frontend bundle so the auditor page
works; anyone who accesses the bundle can recover it. Do not use real funds,
personal payroll data, or sensitive auditor keys with this deployment.

The Django API has no wallet authentication, access control, or on-chain
transaction verification. The Next.js app proxies API requests to it. Keep
Django bound to `127.0.0.1` and do not expose the API or this setup as a
production service.

## Prerequisites

- Node.js 20 or newer
- pnpm 10.33.0 (the version declared in `frontend/package.json`)
- Python 3.14 and pip
- Freighter browser wallet configured for Stellar Testnet

The frontend installs the confidential-token SDK from GitHub during `pnpm
install`, so GitHub access is required.

## Run locally on Windows

From the repository root, start Django in one PowerShell terminal:

```powershell
Set-Location .\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python manage.py migrate
python manage.py runserver 127.0.0.1:8000
```

In a second PowerShell terminal, from the repository root, start Next.js:

```powershell
Set-Location .\frontend
pnpm install
$env:PORT = "3001"
pnpm dev
```

Open [http://localhost:3001](http://localhost:3001). The Next.js API proxy uses
`http://127.0.0.1:8000` by default. To use a different backend origin, set
`DJANGO_API_URL` in the environment where the Next.js server runs.

For the local auditor demo, copy `frontend\packages\app\.env.example` to
`frontend\packages\app\.env.local` and set `NEXT_PUBLIC_AUDITOR_SECRET_HEX` to
the testnet demo key. That key is delivered to the browser so it can decrypt
activity; it is not private from visitors. Never put a production auditor key
there. The repository intentionally does not include the local env file.

For frontend-only work, Django is not required to browse the landing page and
dashboard. Payroll history and payment runs require both servers.

## Test the payroll flow

1. Install Freighter and select **Testnet**. Create or import test accounts for
   the employer and recipient.
2. Fund the employer with Testnet USDC and Stellar Testnet XLM for transaction
   fees. Obtain test USDC from the [Circle faucet](https://faucet.circle.com/).
3. Open `/payroll`, download the CSV template, and add one or more employees
   using their Stellar public addresses and USDC amounts.
4. Upload the CSV and review every address and the total. Connect the employer
   Freighter account and ensure the recipients are registered and the balance
   checks pass.
5. Click **Run Payroll** and confirm the total. Approve each expected Testnet
   transaction in Freighter.
6. Confirm the submitted statuses and transaction links appear in **Saved
   payroll history**. The recipient connects their account at `/wallet` and
   merges incoming funds into spendable funds. The `/auditor` page can decrypt
   the demo transfers.

Never retry a payment marked **Needs review** until its transaction has been
checked on Stellar; an interrupted run may have partially succeeded.

## Backend API

See [backend/README.md](backend/README.md) for API routes, local setup, and the
metadata fields stored. Run the Django checks and tests with:

```powershell
Set-Location .\backend
python manage.py check
python manage.py test
```

## Project structure

- `frontend/packages/app/` — Next.js application and browser-side Stellar
  confidential-token flow
- `backend/` — Django payroll metadata API

The default Testnet deployment and token configuration are in
[deployment.ts](frontend/packages/app/lib/deployment.ts). For implementation
details about browser proving and cross-origin isolation, see
[the frontend package notes](frontend/packages/app/README.md).