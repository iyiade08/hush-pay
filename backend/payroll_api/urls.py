from django.urls import path

from . import views

urlpatterns = [
    path("runs/", views.payroll_runs, name="payroll-runs"),
    path("runs/<uuid:run_id>/", views.payroll_run_detail, name="payroll-run-detail"),
    path(
        "runs/<uuid:run_id>/payments/<uuid:reference>/",
        views.payroll_payment_update,
        name="payroll-payment-update",
    ),
]
