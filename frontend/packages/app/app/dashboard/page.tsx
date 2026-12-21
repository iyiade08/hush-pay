import Link from "next/link";

const WORKSPACE_LINKS = [
  { href: "/dashboard", label: "Overview", mark: "01", active: true },
  { href: "/payroll", label: "Run payroll", mark: "02" },
  { href: "/wallet", label: "Wallet", mark: "03" },
  { href: "/auditor", label: "Audit", mark: "04" },
] as const;

function WorkspaceLink({
  href,
  label,
  mark,
  active = false,
}: {
  href: string;
  label: string;
  mark: string;
  active?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`flex shrink-0 items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition ${
        active
          ? "border border-teal-200/15 bg-teal-200/10 text-teal-100"
          : "border border-transparent text-slate-400 hover:bg-white/5 hover:text-white"
      }`}
    >
      <span className="grid h-7 w-7 place-items-center rounded-lg bg-white/[.06] text-[10px] font-semibold tracking-wider">
        {mark}
      </span>
      {label}
    </Link>
  );
}

export default function DashboardPage() {
  return (
    <main className="dark min-h-screen bg-[#06131d] text-[#f4f4ef]">
      <div className="mx-auto flex min-h-screen max-w-[1600px] flex-col lg:flex-row">
        <aside className="border-b border-white/10 bg-[#081923] p-4 lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-b-0 lg:border-r lg:p-6">
          <Link href="/" className="flex items-center gap-3" aria-label="HushPay home">
            <span className="grid h-10 w-10 place-items-center rounded-xl border border-teal-200/20 bg-teal-200/10 text-xl text-teal-200">
              ◈
            </span>
            <span>
              <span className="block text-lg font-semibold tracking-tight">HushPay</span>
              <span className="block text-[10px] uppercase tracking-[.2em] text-slate-500">
                Private payroll
              </span>
            </span>
          </Link>

          <p className="mb-2 mt-8 hidden px-3 text-[10px] font-medium uppercase tracking-[.2em] text-slate-500 lg:block">
            Workspace
          </p>
          <nav aria-label="Workspace" className="mt-5 flex gap-2 overflow-x-auto lg:mt-0 lg:flex-col">
            {WORKSPACE_LINKS.map((item) => (
              <WorkspaceLink key={item.href} {...item} />
            ))}
          </nav>

          <div className="mt-6 hidden rounded-2xl border border-teal-200/10 bg-teal-200/[.04] p-4 lg:mt-auto lg:block">
            <span className="inline-flex items-center gap-2 rounded-full bg-amber-200/10 px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-amber-100">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-300" />
              Stellar testnet
            </span>
            <p className="mt-3 text-xs leading-relaxed text-slate-400">
              Prototype only. Use testnet accounts and funds.
            </p>
          </div>
        </aside>

        <section className="min-w-0 flex-1 px-5 py-7 sm:px-8 lg:px-10 lg:py-9">
          <header className="flex flex-col gap-5 border-b border-white/10 pb-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-xs uppercase tracking-[.2em] text-slate-500">Payroll workspace</p>
              <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">Overview</h1>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="rounded-full border border-amber-200/15 bg-amber-200/[.06] px-3 py-1.5 text-xs text-amber-100">
                Stellar testnet
              </span>
              <Link
                href="/payroll"
                className="rounded-xl bg-teal-300 px-4 py-2.5 text-sm font-semibold text-[#06211f] transition hover:bg-teal-200"
              >
                Run payroll <span aria-hidden>→</span>
              </Link>
            </div>
          </header>

          <div className="mt-7">
            <h2 className="text-xl font-medium sm:text-2xl">Welcome to HushPay</h2>
            <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-400">
              Prepare and send confidential USDC payroll on Stellar. Your employee CSV stays in
              this browser; every payment is reviewed and approved in your wallet.
            </p>
          </div>

          <section aria-label="Payroll overview" className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <article className="rounded-2xl border border-white/10 bg-gradient-to-br from-teal-300/[.12] to-white/[.025] p-5">
              <p className="text-sm text-slate-400">Network</p>
              <p className="mt-3 text-2xl font-semibold">Stellar</p>
              <p className="mt-1 text-sm text-teal-100">Testnet prototype</p>
            </article>
            <article className="rounded-2xl border border-white/10 bg-gradient-to-br from-sky-300/[.10] to-white/[.025] p-5">
              <p className="text-sm text-slate-400">Payroll asset</p>
              <p className="mt-3 text-2xl font-semibold">USDC</p>
              <p className="mt-1 text-sm text-slate-300">Confidential token transfers</p>
            </article>
            <article className="rounded-2xl border border-white/10 bg-gradient-to-br from-amber-200/[.10] to-white/[.025] p-5 sm:col-span-2 xl:col-span-1">
              <p className="text-sm text-slate-400">Privacy model</p>
              <p className="mt-3 text-2xl font-semibold">Amounts hidden</p>
              <p className="mt-1 text-sm text-slate-300">Wallet addresses remain public</p>
            </article>
          </section>

          <section className="mt-6 grid gap-5 xl:grid-cols-[1.4fr_.9fr]">
            <article className="relative overflow-hidden rounded-2xl border border-teal-200/15 bg-[#0b202b] p-6 sm:p-8">
              <div aria-hidden className="absolute -right-12 -top-20 h-56 w-56 rounded-full bg-teal-300/10 blur-3xl" />
              <div className="relative">
                <p className="text-xs font-medium uppercase tracking-[.2em] text-teal-200">Payday, privately</p>
                <h2 className="mt-3 max-w-xl text-2xl font-semibold leading-tight sm:text-3xl">
                  Ready to prepare your next payroll?
                </h2>
                <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-300">
                  Upload a CSV, review every recipient and total, then approve payments one at a
                  time with Freighter. The app checks token registration and spendable balance
                  before sending.
                </p>
                <Link
                  href="/payroll"
                  className="mt-6 inline-flex items-center gap-2 rounded-xl bg-teal-300 px-4 py-2.5 text-sm font-semibold text-[#06211f] transition hover:bg-teal-200"
                >
                  Upload payroll CSV <span aria-hidden>→</span>
                </Link>
                <p className="mt-3 text-xs text-slate-500">
                  Names, addresses, and salary amounts are processed in your browser.
                </p>
              </div>
            </article>

            <article className="rounded-2xl border border-white/10 bg-white/[.035] p-6">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs uppercase tracking-[.18em] text-slate-500">Privacy at a glance</p>
                  <h2 className="mt-2 text-lg font-medium">Know what is visible</h2>
                </div>
                <span className="grid h-10 w-10 place-items-center rounded-xl bg-amber-200/10 text-lg text-amber-100">
                  ◉
                </span>
              </div>
              <dl className="mt-5 space-y-4 text-sm">
                <div className="flex items-start justify-between gap-4 border-b border-white/[.07] pb-3">
                  <dt className="text-slate-400">Confidential transfers</dt>
                  <dd className="text-right font-medium text-teal-100">Amounts hidden</dd>
                </div>
                <div className="flex items-start justify-between gap-4 border-b border-white/[.07] pb-3">
                  <dt className="text-slate-400">Sender and recipient</dt>
                  <dd className="text-right font-medium text-slate-200">Public</dd>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <dt className="text-slate-400">Deposits and withdrawals</dt>
                  <dd className="text-right font-medium text-slate-200">Amounts public</dd>
                </div>
              </dl>
              <Link
                href="/auditor"
                className="mt-5 inline-flex text-sm font-medium text-teal-200 transition hover:text-teal-100"
              >
                Open auditor view <span aria-hidden className="ml-1">→</span>
              </Link>
            </article>
          </section>

          <section className="mt-6 rounded-2xl border border-white/10 bg-white/[.025] p-5 sm:p-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="text-xs uppercase tracking-[.18em] text-slate-500">How a payroll run works</p>
                <h2 className="mt-2 text-lg font-medium">Three deliberate steps</h2>
              </div>
              <p className="text-xs text-slate-500">No payroll is sent until you approve it.</p>
            </div>
            <div className="mt-5 grid gap-3 md:grid-cols-3">
              {[
                ["01", "Upload CSV", "Select the employee list from your device."],
                ["02", "Review", "Check addresses, registration, and the total."],
                ["03", "Approve", "Confirm each confidential payment in Freighter."],
              ].map(([number, title, description]) => (
                <div key={number} className="rounded-xl border border-white/[.08] bg-black/10 p-4">
                  <span className="text-xs font-semibold tracking-widest text-[#e2c58d]">{number}</span>
                  <h3 className="mt-2 text-sm font-medium">{title}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">{description}</p>
                </div>
              ))}
            </div>
          </section>

          <p className="mt-6 text-center text-xs leading-relaxed text-slate-500">
            HushPay is a testnet prototype, not production payroll software. Do not use real funds
            or real auditor keys.
          </p>
        </section>
      </div>
    </main>
  );
}
