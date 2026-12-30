"""Pytest entry point: rules_requirements' traceability-enabled runner.

Writes JUnit XML to $XML_OUTPUT_FILE, one case per test, so the traceability
report can claim this suite per case (see docs/requirements-driven-development.md).
"""

from rules_requirements.hooks.pytest_runner import main

if __name__ == "__main__":
    raise SystemExit(main(__file__))
