"""Backward-compatible re-export wrapper for safety_validator."""

from app.services.safety_validator import (
    UNTAG_GROUNDING,
    UNTAG_PRESCRIPTION,
    UNTAG_USER_QUERY,
    AdversarialCategory,
    build_safe_refusal,
    detect_adversarial_intent,
    enforce_risk_citations_and_banner,
    is_injected_drug_name,
    redact_secrets,
    sanitize_plain_text,
    strip_markdown,
    validate_clinical_output,
    wrap_untrusted_text,
)

__all__ = [
    "AdversarialCategory",
    "UNTAG_GROUNDING",
    "UNTAG_PRESCRIPTION",
    "UNTAG_USER_QUERY",
    "build_safe_refusal",
    "detect_adversarial_intent",
    "enforce_risk_citations_and_banner",
    "is_injected_drug_name",
    "redact_secrets",
    "sanitize_plain_text",
    "strip_markdown",
    "validate_clinical_output",
    "wrap_untrusted_text",
]
