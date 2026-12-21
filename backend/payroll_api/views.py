import json
import re
import uuid

from django.db import transaction
from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_http_methods

from .models import PayrollPayment, PayrollRun

STELLAR_ADDRESS_PATTERN = re.compile(r"G[A-Z2-7]{55}\Z")
TRANSACTION_HASH_PATTERN = re.compile(r"[a-fA-F0-9]{64}\Z")
MAX_PAYMENT_REFERENCES = 500


def _read_json_object(request):
    if request.content_type != "application/json":
        return None
    try:
        payload = json.loads(request.body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None
    return payload if isinstance(payload, dict) else None


def _parse_uuid(value):
    if not isinstance(value, str):
        return None
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


def _is_stellar_address(value):
    return isinstance(value, str) and STELLAR_ADDRESS_PATTERN.fullmatch(value) is not None


def _serialize_payment(payment):
    return {
        "reference": str(payment.reference),
        "status": payment.status,
        "transaction_hash": payment.transaction_hash or None,
        "created_at": payment.created_at.isoformat(),
        "updated_at": payment.updated_at.isoformat(),
    }


def _serialize_run(run):
    return {
        "run_id": str(run.pk),
        "employer_address": run.employer_address,
        "status": run.status,
        "created_at": run.created_at.isoformat(),
        "updated_at": run.updated_at.isoformat(),
        "payments": [_serialize_payment(payment) for payment in run.payments.all()],
    }


def _error(message, status=400):
    return JsonResponse({"error": message}, status=status)


@require_http_methods(["GET", "POST"])
@csrf_exempt
def payroll_runs(request):
    if request.method == "GET":
        employer_address = request.GET.get("employer_address", "")
        if not _is_stellar_address(employer_address):
            return _error("A valid employer_address query parameter is required.")

        runs = (
            PayrollRun.objects.filter(employer_address=employer_address)
            .prefetch_related("payments")[:50]
        )
        return JsonResponse({"runs": [_serialize_run(run) for run in runs]})

    payload = _read_json_object(request)
    required_fields = {"run_id", "employer_address", "payment_references"}
    if payload is None or set(payload) != required_fields:
        return _error(
            "Expected JSON fields: run_id, employer_address, payment_references."
        )

    run_id = _parse_uuid(payload["run_id"])
    if run_id is None:
        return _error("run_id must be a UUID.")

    employer_address = payload["employer_address"]
    if not _is_stellar_address(employer_address):
        return _error("employer_address must be a Stellar public account address.")

    raw_references = payload["payment_references"]
    if (
        not isinstance(raw_references, list)
        or not raw_references
        or len(raw_references) > MAX_PAYMENT_REFERENCES
    ):
        return _error(
            f"payment_references must contain between 1 and {MAX_PAYMENT_REFERENCES} UUIDs."
        )

    references = [_parse_uuid(reference) for reference in raw_references]
    if any(reference is None for reference in references):
        return _error("Every payment reference must be a UUID.")
    if len(set(references)) != len(references):
        return _error("payment_references must be unique within a run.")

    with transaction.atomic():
        run, created = PayrollRun.objects.get_or_create(
            pk=run_id,
            defaults={"employer_address": employer_address},
        )
        if not created:
            if run.employer_address != employer_address:
                return _error("run_id is already assigned to another employer.", 409)
            existing_references = set(
                run.payments.values_list("reference", flat=True)
            )
            if existing_references != set(references):
                return _error(
                    "An existing run cannot be changed to a different payment list.",
                    409,
                )
        else:
            PayrollPayment.objects.bulk_create(
                [PayrollPayment(run=run, reference=reference) for reference in references]
            )

    run = PayrollRun.objects.prefetch_related("payments").get(pk=run_id)
    return JsonResponse(
        {"run": _serialize_run(run)},
        status=201 if created else 200,
    )


@require_http_methods(["GET"])
@csrf_exempt
def payroll_run_detail(request, run_id):
    try:
        run = PayrollRun.objects.prefetch_related("payments").get(pk=run_id)
    except PayrollRun.DoesNotExist:
        return _error("Payroll run not found.", 404)
    return JsonResponse({"run": _serialize_run(run)})


@require_http_methods(["PATCH"])
@csrf_exempt
def payroll_payment_update(request, run_id, reference):
    payload = _read_json_object(request)
    if payload is None or set(payload) != {"status", "transaction_hash"}:
        return _error("Expected JSON fields: status, transaction_hash.")

    status = payload["status"]
    if not isinstance(status, str) or status not in {
        PayrollPayment.Status.SUBMITTING,
        PayrollPayment.Status.SUBMITTED,
        PayrollPayment.Status.NEEDS_REVIEW,
    }:
        return _error("status must be submitting, submitted, or needs_review.")

    transaction_hash = payload["transaction_hash"]
    if transaction_hash is not None and (
        not isinstance(transaction_hash, str)
        or TRANSACTION_HASH_PATTERN.fullmatch(transaction_hash) is None
    ):
        return _error("transaction_hash must be a 64-character hexadecimal hash or null.")
    if status == PayrollPayment.Status.SUBMITTED and transaction_hash is None:
        return _error("A submitted payment requires a transaction_hash.")
    if status == PayrollPayment.Status.SUBMITTING and transaction_hash is not None:
        return _error("A submitting payment cannot have a transaction_hash.")

    try:
        payment = PayrollPayment.objects.select_related("run").get(
            run_id=run_id,
            reference=reference,
        )
    except PayrollPayment.DoesNotExist:
        return _error("Payroll payment not found.", 404)

    if payment.status == PayrollPayment.Status.SUBMITTED:
        if (
            status != PayrollPayment.Status.SUBMITTED
            or transaction_hash != payment.transaction_hash
        ):
            return _error("A submitted payment cannot be changed.", 409)
    elif payment.status == PayrollPayment.Status.NEEDS_REVIEW:
        return _error("A payment needing review cannot be changed.", 409)
    elif payment.status == PayrollPayment.Status.SUBMITTING:
        if status != PayrollPayment.Status.NEEDS_REVIEW and not (
            status == PayrollPayment.Status.SUBMITTED
            and transaction_hash is not None
        ):
            return _error("A submitting payment can only be submitted or marked for review.", 409)
    elif (
        payment.status == status
        and transaction_hash == (payment.transaction_hash or None)
    ):
        return JsonResponse(
            {
                "payment": _serialize_payment(payment),
                "run_status": payment.run.status,
            }
        )

    payment.status = status
    payment.transaction_hash = transaction_hash or ""
    payment.save(update_fields=["status", "transaction_hash", "updated_at"])

    payment_statuses = list(
        payment.run.payments.values_list("status", flat=True)
    )
    if all(value == PayrollPayment.Status.SUBMITTED for value in payment_statuses):
        payment.run.status = PayrollRun.Status.COMPLETED
    elif PayrollPayment.Status.NEEDS_REVIEW in payment_statuses:
        payment.run.status = PayrollRun.Status.NEEDS_REVIEW
    else:
        payment.run.status = PayrollRun.Status.IN_PROGRESS
    payment.run.save(update_fields=["status", "updated_at"])

    return JsonResponse(
        {
            "payment": _serialize_payment(payment),
            "run_status": payment.run.status,
        }
    )
