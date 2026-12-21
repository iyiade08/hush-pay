# HushPay backend

This Django API stores payroll-run metadata only. It does not accept or store
employee names, recipient addresses, payroll amounts, CSV contents, proofs, or
wallet secrets. A transaction hash is public on Stellar and can be correlated
with public chain activity.

## Local setup (PowerShell)

From the repository root:

```powershell
Set-Location .\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python manage.py migrate
python manage.py test
python manage.py runserver 127.0.0.1:8000
```

The server binds to loopback. The API currently has no wallet authentication
and does not verify transaction hashes against Stellar. Keep it local; do not
expose it to the internet. Add authenticated, verified writes before deployment.

## API

- `POST /api/payroll/runs/` creates an idempotent run. Send a client-generated
  run UUID, the employer's public Stellar address, and a list of random payment
  reference UUIDs. The API rejects any additional fields.
- `GET /api/payroll/runs/?employer_address=...` lists up to 50 runs for an
  employer address.
- `GET /api/payroll/runs/<run-uuid>/` returns run metadata and payment statuses.
- `PATCH /api/payroll/runs/<run-uuid>/payments/<reference-uuid>/` records a
  payment as `submitting` before wallet approval, `submitted` with a
  64-character transaction hash, or `needs_review` when its outcome is uncertain.

The Next.js app proxies browser requests to Django at
`http://127.0.0.1:8000` by default. Set `DJANGO_API_URL` in the Next.js server
environment to change that origin. Keep the Django server bound to loopback
while using this unauthenticated prototype.

Only run IDs, the employer public address, random payment references, statuses,
timestamps, and transaction hashes are stored. No transfer amount or employee
identity is stored.

For a non-debug deployment, set `DJANGO_DEBUG=false`, `DJANGO_SECRET_KEY`, and
`DJANGO_ALLOWED_HOSTS`. This alone does not make the API production-ready; the
authentication and on-chain transaction verification limitations above must
also be addressed.
