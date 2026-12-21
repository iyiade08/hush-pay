import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const METHODS = new Set(["GET", "POST", "PATCH"]);

async function proxyPayrollRequest(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  if (!METHODS.has(request.method)) {
    return NextResponse.json({ error: "Method not allowed." }, { status: 405 });
  }

  const { path } = await context.params;
  if (
    path.length === 0 ||
    path.some((segment) => !/^[a-zA-Z0-9-]+$/.test(segment))
  ) {
    return NextResponse.json({ error: "Invalid payroll API path." }, { status: 400 });
  }

  const origin = process.env.DJANGO_API_URL ?? "http://127.0.0.1:8000";
  const target = new URL(`/api/payroll/${path.join("/")}/`, origin);
  target.search = new URL(request.url).search;

  try {
    const response = await fetch(target, {
      method: request.method,
      headers: {
        Accept: "application/json",
        ...(request.headers.get("content-type")
          ? { "Content-Type": request.headers.get("content-type")! }
          : {}),
      },
      body: request.method === "GET" ? undefined : await request.text(),
      cache: "no-store",
    });

    return new Response(response.body, {
      status: response.status,
      headers: {
        "Content-Type":
          response.headers.get("content-type") ?? "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "Unknown network error.";
    return NextResponse.json(
      { error: `Payroll metadata service is unavailable: ${detail}` },
      { status: 502 },
    );
  }
}

export const GET = proxyPayrollRequest;
export const POST = proxyPayrollRequest;
export const PATCH = proxyPayrollRequest;
