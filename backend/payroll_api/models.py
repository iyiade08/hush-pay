import uuid

from django.core.validators import RegexValidator
from django.db import models


stellar_public_key_validator = RegexValidator(
    regex=r"\AG[A-Z2-7]{55}\Z",
    message="Enter a Stellar public account address.",
)
transaction_hash_validator = RegexValidator(
    regex=r"\A[a-fA-F0-9]{64}\Z",
    message="Enter a 64-character hexadecimal transaction hash.",
)


class PayrollRun(models.Model):
    class Status(models.TextChoices):
        IN_PROGRESS = "in_progress", "In progress"
        COMPLETED = "completed", "Completed"
        NEEDS_REVIEW = "needs_review", "Needs review"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    employer_address = models.CharField(
        max_length=56,
        validators=[stellar_public_key_validator],
    )
    status = models.CharField(
        max_length=16,
        choices=Status.choices,
        default=Status.IN_PROGRESS,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]


class PayrollPayment(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        SUBMITTING = "submitting", "Submitting"
        SUBMITTED = "submitted", "Submitted"
        NEEDS_REVIEW = "needs_review", "Needs review"

    run = models.ForeignKey(
        PayrollRun,
        on_delete=models.CASCADE,
        related_name="payments",
    )
    reference = models.UUIDField()
    status = models.CharField(
        max_length=16,
        choices=Status.choices,
        default=Status.PENDING,
    )
    transaction_hash = models.CharField(
        max_length=64,
        blank=True,
        validators=[transaction_hash_validator],
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["run", "reference"],
                name="unique_payment_reference_per_run",
            ),
        ]
