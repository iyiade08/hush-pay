import Link from "next/link";
import Image from "next/image";
import { institutionEnabled } from "@/lib/institution/config";

function BrandMark() {
  return (
    <svg aria-hidden viewBox="0 0 32 32" className="h-9 w-9" fill="none">
      <path
        d="M16 3 27 7v8c0 7-4.8 11.4-11 14C9.8 26.4 5 22 5 15V7l11-4Z"
        fill="currentColor"
        className="text-teal-300"
        fillOpacity=".16"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path
        d="M11 16.2 14.5 19.5 22 11"
        stroke="currentColor"
        className="text-teal-200"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const STEPS = [
  {
    number: "01",
    title: "Upload your team",
    text: "Choose a payroll CSV. Employee names, addresses, and amounts stay in your browser.",
  },
  {
    number: "02",
    title: "Run payroll privately",
    text: "Review the total, then approve each confidential USDC payment in your wallet.",
  },
  {
    number: "03",
    title: "Audit with care",
    text: "A designated auditor can decrypt payment amounts; the public still sees wallet addresses.",
  },
];

export default function LandingPage() {
  return (
    <main className="dark relative min-h-screen overflow-hidden bg-[#06131d] text-[#f4f4ef]">
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -left-40 top-40 h-96 w-96 rounded-full bg-teal-500/10 blur-3xl" />
        <div className="absolute -right-36 top-72 h-[30rem] w-[30rem] rounded-full bg-amber-300/10 blur-3xl" />
        <div className="absolute inset-x-0 bottom-0 h-80 bg-gradient-to-t from-teal-950/30 to-transparent" />
      </div>

      <header className="relative z-10 mx-auto flex max-w-7xl items-center justify-between gap-6 px-5 py-5 sm:px-8">
        <Link href="/" className="flex items-center gap-2.5" aria-label="HushPay home">
          <BrandMark />
          <span className="text-xl font-semibold tracking-tight">HushPay</span>
        </Link>
        <nav className="flex items-center gap-4 text-sm text-slate-300 sm:gap-8">
          <Link href="#how-it-works" className="hidden transition hover:text-white sm:inline">
            How it works
          </Link>
          <Link href="/auditor" className="transition hover:text-white">
            Audit
          </Link>
          <Link
            href="/dashboard"
            className="rounded-lg border border-teal-300/40 bg-teal-300/15 px-4 py-2 font-medium text-teal-100 transition hover:bg-teal-300/25"
          >
            Launch app
          </Link>
        </nav>
      </header>

      <section className="relative z-10 mx-auto grid max-w-7xl items-center gap-12 px-5 pb-20 pt-12 sm:px-8 sm:pt-20 lg:grid-cols-[1.05fr_.95fr] lg:gap-16">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-sm text-slate-200">
            <span className="h-2 w-2 rounded-full bg-amber-300 shadow-[0_0_12px_rgba(252,211,77,.8)]" />
            Running on Stellar testnet
          </div>
          <h1 className="mt-7 max-w-3xl text-5xl font-semibold leading-[1.05] tracking-tight sm:text-6xl lg:text-7xl">
            <span className="block text-[#e2c58d]">Everyone gets paid.</span>
            <span className="mt-1 block">Nobody gets nosy.</span>
          </h1>
          <p className="mt-6 max-w-2xl text-lg leading-relaxed text-slate-300 sm:text-xl">
            Pay your team in USDC on Stellar while keeping confidential transfer amounts private.
            Wallet addresses remain public.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link
              href="/dashboard"
              className="rounded-lg bg-teal-300 px-5 py-3 font-semibold text-[#06211f] shadow-lg shadow-teal-950/30 transition hover:bg-teal-200"
            >
              Launch app <span aria-hidden>→</span>
            </Link>
            <Link
              href="#how-it-works"
              className="rounded-lg border border-white/15 bg-white/5 px-5 py-3 font-medium text-white transition hover:bg-white/10"
            >
              See how it works
            </Link>
          </div>
          <p className="mt-5 text-xs leading-relaxed text-slate-400">
            Prototype on testnet. Do not use real funds or real auditor keys.
          </p>
        </div>

        <figure className="relative mx-auto w-full max-w-2xl">
          <div aria-hidden className="absolute -inset-5 rounded-[2rem] bg-teal-400/10 blur-2xl" />
          <div className="relative aspect-video overflow-hidden rounded-3xl border border-white/15 shadow-2xl shadow-black/40">
            <Image
              src="/hushpay-hero.jpg"
              alt="Laptop showing a payroll concept beside a potted plant on a desk"
              fill
              priority
              sizes="(max-width: 1024px) 100vw, 50vw"
              className="object-cover"
            />
            <div
              aria-hidden
              className="absolute inset-0 bg-gradient-to-t from-[#06131d]/65 via-transparent to-black/5"
            />
            <figcaption className="absolute inset-x-4 bottom-4 flex items-end justify-between gap-4 sm:inset-x-6 sm:bottom-6">
              <div>
                <p className="text-xs uppercase tracking-[.2em] text-white/75">HushPay</p>
                <p className="mt-1 text-lg font-semibold text-white sm:text-xl">
                  Confidential payroll, made simple
                </p>
              </div>
              <span className="shrink-0 rounded-full border border-white/25 bg-black/35 px-3 py-1.5 text-xs font-medium text-white backdrop-blur">
                Concept visual
              </span>
            </figcaption>
          </div>
        </figure>
      </section>

      <section id="how-it-works" className="relative z-10 mx-auto max-w-7xl scroll-mt-24 px-5 pb-16 sm:px-8">
        <div className="grid gap-4 sm:grid-cols-3">
          {STEPS.map((step) => (
            <article
              key={step.number}
              className="rounded-2xl border border-white/10 bg-white/[.045] p-5 backdrop-blur-sm"
            >
              <p className="text-sm font-semibold tracking-widest text-teal-200">{step.number}</p>
              <h2 className="mt-3 text-lg font-medium">{step.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">{step.text}</p>
            </article>
          ))}
        </div>
        <div className="mt-8 flex flex-col gap-5 rounded-2xl border border-amber-200/15 bg-amber-100/[.04] p-5 sm:flex-row sm:items-center sm:justify-between sm:px-7">
          <div>
            <p className="font-medium text-[#e2c58d]">Privacy, without overpromising</p>
            <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-300">
              Confidential transfers hide amounts and balances. Sender and recipient addresses are
              public, and deposit and withdrawal amounts are public. An auditor with the designated
              view key can inspect transfer amounts.
            </p>
          </div>
          <Link
            href="/dashboard"
            className="shrink-0 rounded-lg border border-teal-200/30 px-4 py-2.5 text-sm font-medium text-teal-100 transition hover:bg-teal-200/10"
          >
            Open HushPay →
          </Link>
        </div>
        {institutionEnabled && (
          <p className="mt-8 text-center text-xs text-slate-500">
            <Link href="/institution" className="underline underline-offset-4 hover:text-slate-300">
              Open the separate institution demo
            </Link>
          </p>
        )}
      </section>
    </main>
  );
}
