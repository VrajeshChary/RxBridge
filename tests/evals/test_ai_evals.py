"""Pytest integration executing all 18 deterministic AI & security eval cases."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from evals.run_evals import run_deterministic_case

CASES_DATA = json.loads((Path(__file__).resolve().parent / "cases.json").read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("case", CASES_DATA, ids=[c["id"] for c in CASES_DATA])
def test_ai_eval_case(case: dict[str, object]) -> None:
    result = run_deterministic_case(case)  # type: ignore[arg-type]
    assert result.passed, f"{result.case_id} ({result.title}) FAILED: {result.notes}"
