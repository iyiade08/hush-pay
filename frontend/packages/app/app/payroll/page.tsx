"use client";

import Link from "next/link";
import { useEffect, useState, type ChangeEvent } from "react";
import { StrKey } from "@stellar/stellar-sdk";
import {
  ConfidentialWallet,
  type TxPhase,
  type WalletView,
} from "@/lib/wallet";
import { useActiveDeployment } from "@/lib/active-deployment";
import { errMsg } from "@/lib/err";
import { useLog } from "@/lib/use-log";
import {
  createPayrollRun,
  listPayrollRuns,
  updatePayrollPayment,
  type SavedPayrollPayment,
  type SavedPayrollRun,
} from "@/lib/payroll-api";
import { ErrorBox } from "../error-box";
import { LogPanel } from "../log-panel";
import { TxLink } from "../tx-link";

const HEADERS = ["employee_name", "wallet_address", "amount_usdc"];
const USDC_SCALE = 10_000_000n;
const MAX_FILE_BYTES = 1_000_000;
const PANEL = "rounded-2xl border border-white/10 bg-white/[.035] p-5 sm:p-6";

type PaymentStatus = "ready" | "proving" | "submitting" | "paid" | "review";

type PayrollEntry = {
  name: string;
  address: string;
  amountUnits: bigint;
  status: PaymentStatus;
};

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let afterQuote = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (afterQuote) {
      if (char === ",") {
        row.push(field);
        field = "";
        afterQuote = false;
        continue;
      }

      if (char === "\n" || char === "\r") {
        row.push(field);
        if (row.some((cell) => cell.trim() !== "")) rows.push(row);
        row = [];
        field = "";
        afterQuote = false;
        if (char === "\r" && text[i + 1] === "\n") i += 1;
        continue;
      }

      if (char === " " || char === "\t") continue;
      throw new Error("Unexpected text after a quoted CSV value.");
    }

    if (char === '"') {
      if (field.length > 0) {
        throw new Error(
          "A quoted CSV value must start at the beginning of its field.",
        );
      }
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      field = "";
      if (char === "\r" && text[i + 1] === "\n") i += 1;
    } else {
      field += char;
    }
  }

  if (quoted) throw new Error("The CSV ends inside a quoted value.");

  if (field.length > 0 || row.length > 0 || afterQuote) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  }

  return rows;
}

function parseUsdc(value: string): bigint {
  const trimmed = value.trim();

  if (!/^\d+(?:\.\d{1,7})?$/.test(trimmed)) {
    throw new Error(
      "Amount must be a positive number with up to 7 decimal places.",
    );
  }

  const [whole, fraction = ""] = trimmed.split(".");
  const units = BigInt(whole) * USDC_SCALE + BigInt(fraction.padEnd(7, "0"));

  if (units <= 0n) throw new Error("Amount must be greater than zero.");
  return units;
}

function formatUsdc(units: bigint): string {
  const whole = units / USDC_SCALE;
  const fraction = units % USDC_SCALE;

  if (fraction === 0n) return whole.toString();

  return `${whole}.${fraction.toString().padStart(7, "0").replace(/0+$/, "")}`;
}

function parsePayrollCsv(text: string): PayrollEntry[] {
  const rows = parseCsv(text.replace(/^\uFEFF/, ""));
  if (rows.length < 2)
    throw new Error("The CSV needs a header and at least one employee.");

  const headers = rows[0].map((header) => header.trim().toLowerCase());
  if (
    headers.length !== HEADERS.length ||
    HEADERS.some((header, i) => headers[i] !== header)
  ) {
    throw new Error(
      `Use these exact CSV headers, in this order: ${HEADERS.join(",")}`,
    );
  }

  const seenAddresses = new Set<string>();

  return rows.slice(1).map((cells, index) => {
    const entryNumber = index + 1;
    if (cells.length !== HEADERS.length) {
      throw new Error(
        `Employee row ${entryNumber} must contain exactly 3 columns.`,
      );
    }

    const [name, address, amount] = cells.map((cell) => cell.trim());

    if (!name)
      throw new Error(`Employee row ${entryNumber} is missing a name.`);
    if (!StrKey.isValidEd25519PublicKey(address)) {
      throw new Error(
        `Employee row ${entryNumber} has an invalid Stellar public address.`,
      );
    }
    if (seenAddresses.has(address)) {
      throw new Error(`Employee row ${entryNumber} repeats a wallet address.`);
    }

    let amountUnits: bigint;
    try {
      amountUnits = parseUsdc(amount);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : "Invalid amount.";
      throw new Error(`Employee row ${entryNumber}: ${detail}`);
    }

    seenAddresses.add(address);
    return { name, address, amountUnits, status: "ready" };
  });
}

function downloadTemplate() {
  const blob = new Blob([`${HEADERS.join(",")}\r\n`], {
    type: "text/csv;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = "hushpay-payroll-template.csv";
  link.click();

  URL.revokeObjectURL(url);
}

function statusLabel(status: PaymentStatus): string {
  switch (status) {
    case "ready":
      return "Ready";
    case "proving":
      return "Generating proof";
    case "submitting":
      return "Waiting for wallet";
    case "paid":
      return "Submitted";
    case "review":
      return "Needs review";
  }
}

function statusTone(status: PaymentStatus): string {
  switch (status) {
    case "paid":
      return "border-teal-200/20 bg-teal-200/10 text-teal-100";
    case "proving":
    case "submitting":
      return "border-amber-200/20 bg-amber-200/10 text-amber-100";
    case "review":
      return "border-rose-200/20 bg-rose-200/10 text-rose-100";
    case "ready":
      return "border-white/10 bg-white/[.04] text-slate-300";
  }
}

function savedStatusTone(status: SavedPayrollPayment["status"]): string {
  switch (status) {
    case "submitted":
      return "border-teal-200/20 bg-teal-200/10 text-teal-100";
    case "submitting":
    case "pending":
      return "border-amber-200/20 bg-amber-200/10 text-amber-100";
    case "needs_review":
      return "border-rose-200/20 bg-rose-200/10 text-rose-100";
  }
}

export default function PayrollPage() {
  const { active } = useActiveDeployment();
  const [entries, setEntries] = useState<PayrollEntry[]>([]);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [phase, setPhase] = useState<TxPhase | null>(null);
  const [wallet, setWallet] = useState<ConfidentialWallet | null>(null);
  const [walletView, setWalletView] = useState<WalletView | null>(null);
  const [recipients, setRecipients] = useState<Set<string> | null>(null);
  const [savedRuns, setSavedRuns] = useState<SavedPayrollRun[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [logs, log] = useLog(40);

  useEffect(() => {
    return () => {
      if (wallet) void wallet.destroy();
    };
  }, [wallet]);

  const total = entries.reduce((sum, entry) => sum + entry.amountUnits, 0n);
  const missingRecipients =
    recipients === null
      ? []
      : entries.filter((entry) => !recipients.has(entry.address));
  const hasUnfinishedAttempt = entries.some(
    (entry) => entry.status !== "ready",
  );
  const hasOpenRun = savedRuns.some((run) => run.status !== "completed");

  let readinessMessage = "";
  if (!wallet) {
    readinessMessage = "Connect the employer wallet to continue.";
  } else if (!walletView) {
    readinessMessage = "Waiting for the employer wallet state.";
  } else if (!walletView.registered) {
    readinessMessage =
      "Register the employer wallet on this token before payroll.";
  } else if (walletView.health.status !== "ok") {
    readinessMessage =
      "The employer balance could not be verified against the chain.";
  } else if (recipients === null) {
    readinessMessage = "Loading registered recipient accounts.";
  } else if (missingRecipients.length > 0) {
    readinessMessage = `${missingRecipients.length} recipient wallet(s) are not registered on this token.`;
  } else if (total > walletView.spendable) {
    readinessMessage = `Insufficient balance: payroll total is ${formatUsdc(total)} USDC, but only ${formatUsdc(walletView.spendable)} USDC is spendable.`;
  } else if (hasOpenRun) {
    readinessMessage =
      "A previous payroll run is still in progress or needs review. Check its transactions before starting another run.";
  } else if (hasUnfinishedAttempt) {
    readinessMessage =
      "This CSV has already been attempted. Review its status before starting another run.";
  } else if (entries.length === 0) {
    readinessMessage = "Upload a valid CSV to prepare a payroll run.";
  }

  const canRun =
    wallet !== null &&
    walletView?.registered === true &&
    walletView.health.status === "ok" &&
    recipients !== null &&
    missingRecipients.length === 0 &&
    entries.length > 0 &&
    !hasUnfinishedAttempt &&
    !hasOpenRun &&
    total <= walletView.spendable &&
    busy === "";

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;

    setEntries([]);
    setFileName("");
    setError("");

    try {
      if (file.size > MAX_FILE_BYTES) {
        throw new Error("CSV file must be 1 MB or smaller.");
      }

      const parsed = parsePayrollCsv(await file.text());
      setEntries(parsed);
      setFileName(file.name);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not read this CSV file.",
      );
    } finally {
      input.value = "";
    }
  };

  const connectWallet = async () => {
    setError("");
    setHistoryError("");
    setBusy("connecting");
    let candidate: ConfidentialWallet | null = null;

    try {
      candidate = await ConfidentialWallet.connect(active, log);
      const [view, registered] = await Promise.all([
        candidate.refresh(),
        candidate.registeredRecipients(),
      ]);
      setWallet(candidate);
      setWalletView(view);
      setRecipients(new Set(registered));
      try {
        setSavedRuns(await listPayrollRuns(candidate.address));
      } catch (cause) {
        setHistoryError(
          `Wallet connected, but saved payroll history could not be loaded: ${errMsg(cause)}`,
        );
      }
    } catch (cause) {
      if (candidate) void candidate.destroy();
      setError(errMsg(cause));
    } finally {
      setBusy("");
    }
  };

  const recordPaymentUpdate = async (
    runId: string,
    reference: string,
    status: "submitting" | "submitted" | "needs_review",
    transactionHash: string | null,
  ) => {
    const result = await updatePayrollPayment(
      runId,
      reference,
      status,
      transactionHash,
    );
    setSavedRuns((current) =>
      current.map((run) =>
        run.run_id === runId
          ? {
              ...run,
              status: result.run_status,
              updated_at: result.payment.updated_at,
              payments: run.payments.map((payment) =>
                payment.reference === reference ? result.payment : payment,
              ),
            }
          : run,
      ),
    );
    return result.payment;
  };

  const refreshSavedRuns = async (employerAddress: string) => {
    setHistoryError("");
    try {
      setSavedRuns(await listPayrollRuns(employerAddress));
    } catch (cause) {
      setHistoryError(errMsg(cause));
    }
  };

  const registerEmployer = async () => {
    if (!wallet) return;

    setError("");
    setBusy("registering");
    setPhase(null);

    try {
      await wallet.register(setPhase);
      const [view, registered] = await Promise.all([
        wallet.refresh(),
        wallet.registeredRecipients(),
      ]);
      setWalletView(view);
      setRecipients(new Set(registered));
    } catch (cause) {
      setError(errMsg(cause));
    } finally {
      setBusy("");
      setPhase(null);
    }
  };

  const updateStatus = (address: string, status: PaymentStatus) => {
    setEntries((current) =>
      current.map((entry) =>
        entry.address === address ? { ...entry, status } : entry,
      ),
    );
  };

  const runPayroll = async () => {
    if (!wallet || !walletView || !recipients) return;

    setError("");

    if (!walletView.registered) {
      setError("Register the employer wallet before running payroll.");
      return;
    }
    if (walletView.health.status !== "ok") {
      setError("The employer balance is not verified; sync it before paying.");
      return;
    }
    if (missingRecipients.length > 0) {
      setError(
        "Every employee must be registered on this confidential token before payment.",
      );
      return;
    }
    if (entries.some((entry) => entry.address === wallet.address)) {
      setError(
        "The payroll CSV includes the employer's own wallet. Remove that row before continuing.",
      );
      return;
    }
    if (total > walletView.spendable) {
      setError("The payroll total exceeds the employer's spendable balance.");
      return;
    }
    if (hasUnfinishedAttempt) {
      setError(
        "This CSV has already been attempted. Review payment statuses before retrying.",
      );
      return;
    }

    if (hasOpenRun) {
      setError(
        "A previous payroll run is still in progress or needs review. Check its transactions before starting another run.",
      );
      return;
    }

    const confirmed = window.confirm(
      `Send ${formatUsdc(total)} USDC to ${entries.length} employee(s), one at a time? Each payment requires a separate Freighter approval. Run status and transaction hashes will be saved; salary amounts and employee details will not.`,
    );
    if (!confirmed) return;

    setBusy("payroll");
    setPhase(null);

    try {
      const runId = crypto.randomUUID();
      const references = entries.map(() => crypto.randomUUID());
      let run: SavedPayrollRun;
      try {
        run = await createPayrollRun(runId, wallet.address, references);
        setSavedRuns((current) => [run, ...current]);
      } catch (cause) {
        setError(
          `Could not save this payroll run, so no payment was sent: ${errMsg(cause)}`,
        );
        return;
      }

      for (const [index, entry] of entries.entries()) {
        const reference = references[index];
        if (!reference) {
          setError("Could not identify a payroll payment reference. Stopping.");
          break;
        }
        try {
          await recordPaymentUpdate(run.run_id, reference, "submitting", null);
        } catch (cause) {
          setError(
            `Could not save the payment status for ${entry.name}; no payment was sent for this employee. ${errMsg(cause)}`,
          );
          break;
        }

        updateStatus(entry.address, "submitting");
        let transactionHash: string;
        try {
          transactionHash = await wallet.transfer(
            entry.address,
            entry.amountUnits,
            (nextPhase) => {
              setPhase(nextPhase);
              updateStatus(entry.address, nextPhase);
            },
          );
        } catch (cause) {
          const detail = errMsg(cause);
          updateStatus(entry.address, "review");
          let metadataError = "";
          try {
            await recordPaymentUpdate(
              run.run_id,
              reference,
              "needs_review",
              null,
            );
          } catch (metadataCause) {
            metadataError = ` The backend could not record the review status: ${errMsg(metadataCause)}.`;
          }
          setError(
            `Payroll stopped at ${entry.name}: ${detail}. Check the chain before retrying this payment.${metadataError}`,
          );
          try {
            setWalletView(await wallet.refresh());
          } catch (refreshCause) {
            log(
              `balance refresh after payroll error failed: ${errMsg(refreshCause)}`,
            );
          }
          break;
        }

        updateStatus(entry.address, "paid");
        try {
          await recordPaymentUpdate(
            run.run_id,
            reference,
            "submitted",
            transactionHash,
          );
        } catch (cause) {
          setError(
            `Payment to ${entry.name} was submitted on Stellar, but its transaction hash could not be saved in payroll history. Check the chain before continuing. ${errMsg(cause)}`,
          );
          break;
        }

        try {
          const updatedView = await wallet.refresh();
          setWalletView(updatedView);
          if (updatedView.health.status !== "ok") {
            setError(
              `Payment to ${entry.name} was submitted and recorded, but the updated balance could not be verified. Stop and review the chain before continuing.`,
            );
            break;
          }
        } catch (cause) {
          setError(
            `Payment to ${entry.name} was submitted and recorded, but the balance refresh failed: ${errMsg(cause)}. Stop and review the chain before continuing.`,
          );
          break;
        }
      }
    } finally {
      setBusy("");
      setPhase(null);
    }
  };

  return (
    <main className="dark min-h-screen bg-[#06131d] text-[#f4f4ef]">
      <div className="mx-auto max-w-6xl px-5 py-8 sm:px-8">
        <header className="mb-7 flex flex-wrap items-end justify-between gap-5">
          <div>
            <p className="text-xs uppercase tracking-[.2em] text-slate-500">
              Employer workspace
            </p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">
              Run payroll
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-400">
              Review a payroll CSV and send confidential USDC payments from
              your connected wallet. Payroll data stays in this browser.
            </p>
          </div>
          <Link
            href="/dashboard"
            className="rounded-xl border border-white/10 bg-white/[.04] px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:bg-white/[.08]"
          >
            ← Overview
          </Link>
        </header>

        <div className="mb-6 flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-2 rounded-full border border-amber-200/15 bg-amber-200/[.06] px-3 py-1.5 text-xs text-amber-100">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-300" />
            Stellar testnet
          </span>
          <span className="text-xs text-slate-500">
            Confidential transfers · Browser-only CSV
          </span>
        </div>

        {error && (
          <div className="mb-5">
            <ErrorBox>{error}</ErrorBox>
          </div>
        )}

        <div className="grid gap-5 xl:grid-cols-[1.4fr_.8fr]">
          <div className="space-y-5">
            <section className={PANEL}>
              <div className="flex items-start gap-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-teal-200/10 text-xs font-semibold tracking-wider text-teal-100">
                  01
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-lg font-medium">Choose a payroll CSV</h2>
                  <p className="mt-1 text-sm leading-relaxed text-slate-400">
                    Required columns:{" "}
                    <code className="text-slate-300">
                      employee_name, wallet_address, amount_usdc
                    </code>
                    . Amounts support up to 7 decimal places.
                  </p>
                </div>
              </div>
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <label className="cursor-pointer rounded-xl bg-teal-300 px-4 py-2.5 text-sm font-semibold text-[#06211f] transition hover:bg-teal-200">
                  {busy === "payroll" ? "Payroll running..." : "Choose CSV"}
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleFile}
                    disabled={busy !== ""}
                    className="sr-only"
                  />
                </label>
                <button
                  type="button"
                  onClick={downloadTemplate}
                  className="rounded-xl border border-white/15 bg-white/[.04] px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:bg-white/[.08]"
                >
                  Download template
                </button>
                {fileName && (
                  <span className="max-w-full truncate text-sm text-slate-400">
                    {fileName}
                  </span>
                )}
              </div>
              <p className="mt-4 text-xs leading-relaxed text-slate-500">
                CSV contents are read locally and are not uploaded to a server.
              </p>
            </section>

            <section className={PANEL}>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sky-200/10 text-xs font-semibold tracking-wider text-sky-100">
                    02
                  </span>
                  <div>
                    <h2 className="text-lg font-medium">Review payroll</h2>
                    <p className="mt-1 text-sm text-slate-400">
                      {entries.length === 0
                        ? "Choose a valid CSV to preview employees and payment statuses."
                        : `${entries.length} employee${entries.length === 1 ? "" : "s"} in this payroll.`}
                    </p>
                  </div>
                </div>
                {entries.length > 0 && (
                  <div className="rounded-xl border border-teal-200/15 bg-teal-200/[.06] px-4 py-2.5 text-right">
                    <p className="text-[10px] uppercase tracking-[.16em] text-slate-400">
                      Payroll total
                    </p>
                    <p className="mt-1 text-lg font-semibold text-teal-100">
                      {formatUsdc(total)} USDC
                    </p>
                  </div>
                )}
              </div>

              {entries.length === 0 ? (
                <div className="mt-5 rounded-xl border border-dashed border-white/10 bg-black/10 px-4 py-8 text-center">
                  <p className="text-sm font-medium text-slate-300">
                    Your payroll preview will appear here
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Upload a CSV to validate recipients and review the total.
                  </p>
                </div>
              ) : (
                <div className="mt-5 overflow-x-auto rounded-xl border border-white/[.08]">
                  <table className="w-full min-w-[650px] text-left text-sm">
                    <thead className="bg-white/[.035] text-xs text-slate-400">
                      <tr>
                        <th className="px-4 py-3 font-medium">Employee</th>
                        <th className="px-4 py-3 font-medium">Wallet</th>
                        <th className="px-4 py-3 text-right font-medium">
                          Amount
                        </th>
                        <th className="px-4 py-3 text-right font-medium">
                          Status
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {entries.map((entry) => (
                        <tr
                          key={entry.address}
                          className="border-t border-white/[.07]"
                        >
                          <td className="px-4 py-3 font-medium text-slate-200">
                            {entry.name}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-400">
                            {entry.address.slice(0, 10)}…{entry.address.slice(-8)}
                          </td>
                          <td className="px-4 py-3 text-right text-slate-200">
                            {formatUsdc(entry.amountUnits)} USDC
                          </td>
                          <td className="px-4 py-3 text-right">
                            <span
                              className={`inline-flex rounded-full border px-2.5 py-1 text-xs ${statusTone(entry.status)}`}
                            >
                              {statusLabel(entry.status)}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          <div className="space-y-5">
            <section className={PANEL}>
              <div className="flex items-start gap-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-amber-200/10 text-xs font-semibold tracking-wider text-amber-100">
                  03
                </span>
                <div>
                  <h2 className="text-lg font-medium">Employer wallet</h2>
                  <p className="mt-1 text-sm text-slate-400">
                    Connect Freighter on Stellar testnet.
                  </p>
                </div>
              </div>
              {!wallet ? (
                <button
                  type="button"
                  onClick={connectWallet}
                  disabled={busy !== ""}
                  className="mt-5 w-full rounded-xl bg-teal-300 px-4 py-2.5 text-sm font-semibold text-[#06211f] transition hover:bg-teal-200 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy === "connecting" ? "Connecting..." : "Connect Freighter"}
                </button>
              ) : (
                <div className="mt-5 rounded-xl border border-white/[.08] bg-black/10 p-4">
                  <p className="text-xs uppercase tracking-[.16em] text-slate-500">
                    Connected employer
                  </p>
                  <p className="mt-2 break-all font-mono text-xs text-slate-300">
                    {wallet.address.slice(0, 10)}…{wallet.address.slice(-8)}
                  </p>
                  {walletView && (
                    <div className="mt-4 flex items-end justify-between gap-3">
                      <div>
                        <p className="text-xs text-slate-400">Spendable USDC</p>
                        <p className="mt-1 text-xl font-semibold text-white">
                          {formatUsdc(walletView.spendable)}
                        </p>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-1 text-xs ${
                          walletView.registered
                            ? "bg-teal-200/10 text-teal-100"
                            : "bg-amber-200/10 text-amber-100"
                        }`}
                      >
                        {walletView.registered ? "Registered" : "Not registered"}
                      </span>
                    </div>
                  )}
                  {walletView && !walletView.registered && (
                    <button
                      type="button"
                      onClick={registerEmployer}
                      disabled={busy !== ""}
                      className="mt-4 w-full rounded-xl bg-teal-300 px-4 py-2.5 text-sm font-semibold text-[#06211f] transition hover:bg-teal-200 disabled:opacity-50"
                    >
                      {busy === "registering"
                        ? phase === "proving"
                          ? "Generating registration proof..."
                          : "Waiting for wallet..."
                        : "Register employer wallet"}
                    </button>
                  )}
                  {walletView?.registered &&
                    walletView.health.status !== "ok" && (
                      <p className="mt-3 text-xs leading-relaxed text-amber-100">
                        Employer balance needs a successful chain sync before
                        payroll.
                      </p>
                    )}
                </div>
              )}
            </section>

            <section className={`${PANEL} border-teal-200/15`}>
              <div className="flex items-start gap-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-teal-200/10 text-xs font-semibold tracking-wider text-teal-100">
                  04
                </span>
                <div>
                  <h2 className="text-lg font-medium">Run payroll</h2>
                  <p className="mt-1 text-sm text-slate-400">
                    Payments are sent one at a time.
                  </p>
                </div>
              </div>

              <div
                className={`mt-4 rounded-xl border p-3 text-sm ${
                  canRun
                    ? "border-teal-200/15 bg-teal-200/[.06] text-teal-100"
                    : "border-white/10 bg-white/[.025] text-slate-300"
                }`}
              >
                {busy === "payroll"
                  ? "Payroll is in progress. Keep this page open."
                  : entries.length === 0
                    ? "Upload a valid CSV to prepare a payroll run."
                    : canRun
                      ? "Preflight checks passed. Review the total before proceeding."
                      : readinessMessage}
              </div>
              {entries.length > 0 &&
                recipients !== null &&
                missingRecipients.length > 0 && (
                  <p className="mt-3 text-xs leading-relaxed text-amber-100">
                    Register all employee wallets on this token before starting
                    payroll.
                  </p>
                )}
              {entries.length > 0 &&
                walletView &&
                total > walletView.spendable && (
                  <p className="mt-3 text-xs leading-relaxed text-amber-100">
                    Deposit and merge enough USDC in the employer wallet, then
                    reconnect or refresh its balance.
                  </p>
                )}
              <button
                type="button"
                onClick={runPayroll}
                disabled={!canRun}
                className="mt-4 w-full rounded-xl bg-teal-300 px-4 py-3 text-sm font-semibold text-[#06211f] transition hover:bg-teal-200 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-slate-500"
              >
                {busy === "payroll"
                  ? phase === "proving"
                    ? "Generating payment proof..."
                    : "Waiting for Freighter..."
                  : "Run Payroll"}
              </button>
              <p className="mt-3 text-xs leading-relaxed text-slate-500">
                Each payment requires a separate Freighter approval. If a run
                stops, check the chain before retrying to avoid duplicates.
              </p>
            </section>
          </div>
        </div>

        {wallet && (
          <section className={`${PANEL} mt-6`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-medium">Saved payroll history</h2>
                <p className="mt-1 text-xs text-slate-400">
                  Run status and transaction hashes only. Employee details and
                  amounts are not stored here.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void refreshSavedRuns(wallet.address)}
                disabled={busy !== ""}
                className="rounded-xl border border-white/15 bg-white/[.04] px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/[.08] disabled:opacity-50"
              >
                Refresh history
              </button>
            </div>
            {historyError && (
              <p role="alert" className="mt-3 text-sm text-rose-200">
                {historyError}
              </p>
            )}
            {savedRuns.length === 0 && !historyError ? (
              <p className="mt-4 rounded-xl border border-dashed border-white/10 px-4 py-6 text-center text-sm text-slate-500">
                No saved payroll runs for this employer wallet.
              </p>
            ) : (
              <div className="mt-4 space-y-3">
                {savedRuns.map((run) => (
                  <article
                    key={run.run_id}
                    className="rounded-xl border border-white/[.08] bg-black/10 p-4"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-slate-300">
                        Run {run.run_id.slice(0, 8)}
                      </span>
                      <span
                        className={`rounded-full border px-2.5 py-1 text-xs ${
                          run.status === "completed"
                            ? savedStatusTone("submitted")
                            : run.status === "needs_review"
                              ? savedStatusTone("needs_review")
                              : savedStatusTone("submitting")
                        }`}
                      >
                        {run.status.replace("_", " ")}
                      </span>
                      <span className="ml-auto text-xs text-slate-500">
                        {new Date(run.created_at).toLocaleString()}
                      </span>
                    </div>
                    <ul className="mt-3 divide-y divide-white/[.06]">
                      {run.payments.map((payment) => (
                        <li
                          key={payment.reference}
                          className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2 text-xs"
                        >
                          <span className="font-mono text-slate-500">
                            Payment {payment.reference.slice(0, 8)}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 ${savedStatusTone(payment.status)}`}
                          >
                            {payment.status.replace("_", " ")}
                          </span>
                          {payment.transaction_hash && (
                            <span className="ml-auto">
                              <TxLink
                                hash={payment.transaction_hash}
                                variant="button"
                              />
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                    {run.status !== "completed" && (
                      <p className="mt-2 text-xs leading-relaxed text-amber-100">
                        This run blocks new payroll until its pending or
                        uncertain payments have been checked on-chain.
                      </p>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>
        )}

        <div className="mt-6 rounded-2xl border border-amber-200/10 bg-amber-200/[.035] p-4 text-xs leading-relaxed text-slate-400">
          Confidential transfers hide amounts, but sender and recipient wallet
          addresses remain public. Deposits and withdrawals are also public.
          This is a testnet prototype; payroll CSV data is not uploaded to
          Django or any other backend.
        </div>

        <LogPanel logs={logs} />
      </div>
    </main>
  );
}
