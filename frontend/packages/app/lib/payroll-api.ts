export type SavedPaymentStatus =
  | "pending"
  | "submitting"
  | "submitted"
  | "needs_review";

export interface SavedPayrollPayment {
  reference: string;
  status: SavedPaymentStatus;
  transaction_hash: string | null;
  created_at: string;
  updated_at: string;
}

export interface SavedPayrollRun {
  run_id: string;
  employer_address: string;
  status: "in_progress" | "completed" | "needs_review";
  created_at: string;
  updated_at: string;
  payments: SavedPayrollPayment[];
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/payroll/${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof body.error === "string"
        ? body.error
        : `Payroll API request failed (${response.status}).`;
    throw new Error(message);
  }

  if (body === null || typeof body !== "object") {
    throw new Error("Payroll API returned an invalid response.");
  }
  return body as T;
}

export async function listPayrollRuns(
  employerAddress: string,
): Promise<SavedPayrollRun[]> {
  const query = new URLSearchParams({ employer_address: employerAddress });
  const result = await requestJson<{ runs: SavedPayrollRun[] }>(
    `runs/?${query.toString()}`,
  );
  return result.runs;
}

export async function createPayrollRun(
  runId: string,
  employerAddress: string,
  paymentReferences: string[],
): Promise<SavedPayrollRun> {
  const result = await requestJson<{ run: SavedPayrollRun }>("runs/", {
    method: "POST",
    body: JSON.stringify({
      run_id: runId,
      employer_address: employerAddress,
      payment_references: paymentReferences,
    }),
  });
  return result.run;
}

export async function updatePayrollPayment(
  runId: string,
  reference: string,
  status: Exclude<SavedPaymentStatus, "pending">,
  transactionHash: string | null,
): Promise<{ payment: SavedPayrollPayment; run_status: SavedPayrollRun["status"] }> {
  const result = await requestJson<{
    payment: SavedPayrollPayment;
    run_status: SavedPayrollRun["status"];
  }>(`runs/${runId}/payments/${reference}/`, {
    method: "PATCH",
    body: JSON.stringify({
      status,
      transaction_hash: transactionHash,
    }),
  });
  return result;
}
