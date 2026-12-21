import json
import uuid

from django.test import TestCase
from django.urls import reverse

from .models import PayrollPayment, PayrollRun


class PayrollMetadataAPITests(TestCase):
    employer_address = "G" + "A" * 55
    run_id = uuid.UUID("11111111-1111-4111-8111-111111111111")
    payment_one = uuid.UUID("22222222-2222-4222-8222-222222222222")
    payment_two = uuid.UUID("33333333-3333-4333-8333-333333333333")

    def post_json(self, url, payload):
        return self.client.post(
            url,
            data=json.dumps(payload),
            content_type="application/json",
        )

    def create_run(self, references=None):
        return self.post_json(
            reverse("payroll-runs"),
            {
                "run_id": str(self.run_id),
                "employer_address": self.employer_address,
                "payment_references": [
                    str(reference)
                    for reference in (references or [self.payment_one])
                ],
            },
        )

    def test_create_run_persists_metadata_without_payroll_details(self):
        response = self.create_run([self.payment_one, self.payment_two])

        self.assertEqual(response.status_code, 201)
        body = response.json()["run"]
        self.assertEqual(body["run_id"], str(self.run_id))
        self.assertEqual(body["status"], PayrollRun.Status.IN_PROGRESS)
        self.assertEqual(len(body["payments"]), 2)
        self.assertNotIn("amount", body)
        self.assertNotIn("employee_name", body)
        self.assertNotIn("recipient_address", body)
        self.assertEqual(PayrollRun.objects.count(), 1)
        self.assertEqual(PayrollPayment.objects.count(), 2)

    def test_create_is_idempotent_and_rejects_a_changed_payment_list(self):
        self.assertEqual(self.create_run().status_code, 201)
        replay = self.create_run()
        changed = self.create_run([self.payment_two])

        self.assertEqual(replay.status_code, 200)
        self.assertEqual(changed.status_code, 409)
        self.assertEqual(PayrollPayment.objects.count(), 1)

    def test_sensitive_or_unknown_fields_are_rejected(self):
        response = self.post_json(
            reverse("payroll-runs"),
            {
                "run_id": str(self.run_id),
                "employer_address": self.employer_address,
                "payment_references": [str(self.payment_one)],
                "amount_usdc": "0.25",
            },
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(PayrollRun.objects.count(), 0)

    def test_submitted_payment_requires_hash_and_completes_run(self):
        self.create_run()
        url = reverse(
            "payroll-payment-update",
            args=[self.run_id, self.payment_one],
        )

        invalid = self.client.patch(
            url,
            data=json.dumps(
                {"status": "submitted", "transaction_hash": "not-a-hash"}
            ),
            content_type="application/json",
        )
        self.assertEqual(invalid.status_code, 400)

        response = self.client.patch(
            url,
            data=json.dumps(
                {"status": "submitted", "transaction_hash": "a" * 64}
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["run_status"], PayrollRun.Status.COMPLETED)
        payment = PayrollPayment.objects.get(run_id=self.run_id)
        self.assertEqual(payment.status, PayrollPayment.Status.SUBMITTED)
        self.assertEqual(payment.transaction_hash, "a" * 64)

    def test_invalid_hash_does_not_change_payment_state(self):
        self.create_run()
        response = self.client.patch(
            reverse(
                "payroll-payment-update",
                args=[self.run_id, self.payment_one],
            ),
            data=json.dumps(
                {"status": "submitted", "transaction_hash": "invalid"}
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        payment = PayrollPayment.objects.get(run_id=self.run_id)
        self.assertEqual(payment.status, PayrollPayment.Status.PENDING)

    def test_submitting_payment_cannot_be_submitted_again_without_hash(self):
        self.create_run()
        url = reverse(
            "payroll-payment-update",
            args=[self.run_id, self.payment_one],
        )
        submitting = self.client.patch(
            url,
            data=json.dumps(
                {"status": "submitting", "transaction_hash": None}
            ),
            content_type="application/json",
        )
        duplicate_start = self.client.patch(
            url,
            data=json.dumps(
                {"status": "submitting", "transaction_hash": None}
            ),
            content_type="application/json",
        )

        self.assertEqual(submitting.status_code, 200)
        self.assertEqual(duplicate_start.status_code, 409)
        self.assertEqual(
            PayrollPayment.objects.get(run_id=self.run_id).status,
            PayrollPayment.Status.SUBMITTING,
        )

    def test_needs_review_payment_cannot_be_retried(self):
        self.create_run()
        url = reverse(
            "payroll-payment-update",
            args=[self.run_id, self.payment_one],
        )
        review = self.client.patch(
            url,
            data=json.dumps(
                {"status": "needs_review", "transaction_hash": None}
            ),
            content_type="application/json",
        )
        retry = self.client.patch(
            url,
            data=json.dumps(
                {"status": "submitting", "transaction_hash": None}
            ),
            content_type="application/json",
        )

        self.assertEqual(review.status_code, 200)
        self.assertEqual(retry.status_code, 409)

    def test_run_list_is_scoped_to_the_requested_employer(self):
        self.create_run()
        response = self.client.get(
            reverse("payroll-runs"),
            {"employer_address": self.employer_address},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["runs"]), 1)

    def test_run_list_requires_an_employer_address(self):
        response = self.client.get(reverse("payroll-runs"))
        self.assertEqual(response.status_code, 400)
