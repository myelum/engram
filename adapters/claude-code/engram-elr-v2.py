#!/usr/bin/env python3
"""Portable ELR v2.0 adapter helpers: CI log triage & spawn-time-only routing.

- `ci-triage`: pipes raw CI/compiler/test logs through `engram-lens ci-slice --format ir`
  into `decide extract --schema <failure.v1|pr.v1> --from-ci-slice --compact`, failing safe
  when either binary is absent or offline.
- `spawn-route`: calls `decide route` strictly once at subagent/atom spawn (never mutating
  mid-session `tools[]` per D918), failing safe when `decide` is absent or fails.
- Both helpers honor `--offline`, `DECIDE_OFFLINE=1`, and per-repo `.engram/no-egress`,
  avoid all hardcoded host paths, and record best-effort non-blocking local WAL telemetry
  via `engram telemetry record`.
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import shutil
import subprocess
import sys
import time
from typing import Any

VALID_EXTRACT_SCHEMAS = ("failure.v1", "pr.v1")
DEFAULT_MAX_LINES = 250
LENS_TIMEOUT_SECS = 10.0
DECIDE_EXTRACT_TIMEOUT_SECS = 5.0
DECIDE_ROUTE_TIMEOUT_SECS = 3.0
MAX_PLAYBOOKS = 2


def _is_executable_file(path: pathlib.Path) -> bool:
    return path.is_file() and os.access(path, os.X_OK)


def find_bin(name: str, env_var: str | None = None) -> str | None:
    """Locate a binary via optional env override, PATH, ~/.local/bin, or ~/.cargo/bin."""
    if env_var:
        override = os.environ.get(env_var, "").strip()
        if override:
            resolved = shutil.which(override)
            if resolved:
                return resolved
            candidate = pathlib.Path(override).expanduser()
            return str(candidate) if _is_executable_file(candidate) else None

    found = shutil.which(name)
    if found:
        return found

    home = pathlib.Path.home()
    for directory in (home / ".local" / "bin", home / ".cargo" / "bin"):
        candidate = directory / name
        if _is_executable_file(candidate):
            return str(candidate)
    return None


def find_engram_bin() -> str | None:
    return find_bin("engram", env_var="ENGRAM_BIN")


def find_lens_bin() -> str | None:
    return find_bin("engram-lens", env_var="ENGRAM_LENS_BIN")


def find_decide_bin() -> str | None:
    return find_bin("decide", env_var="DECIDE_BIN")


def resolve_work_dir(cwd: str | None) -> pathlib.Path | None:
    """Resolve and validate the target working directory; return None if invalid or inaccessible."""
    try:
        raw = cwd if cwd is not None else os.getcwd()
        if not raw or not raw.strip():
            return None
        resolved = pathlib.Path(raw).expanduser().resolve(strict=True)
        if not resolved.is_dir():
            return None
        if not os.access(resolved, os.R_OK | os.X_OK):
            return None
        return resolved
    except OSError:
        return None


def _path_exists_fail_closed(path: pathlib.Path) -> bool:
    """Return True if path exists OR cannot be inspected safely (e.g. PermissionError)."""
    try:
        os.lstat(path)
        return True
    except (FileNotFoundError, NotADirectoryError):
        return False
    except OSError:
        return True


def has_no_egress_sentinel(cwd: str) -> bool:
    """Return True if cwd or any ancestor up to the enclosing git root has `.engram/no-egress`.

    Fails closed (returns True) when cwd or any sentinel path cannot be inspected.
    """
    resolved = resolve_work_dir(cwd)
    if resolved is None:
        return True
    for directory in (resolved, *resolved.parents):
        if _path_exists_fail_closed(directory / ".engram" / "no-egress"):
            return True
        try:
            os.lstat(directory / ".git")
            break
        except (FileNotFoundError, NotADirectoryError):
            continue
        except OSError:
            return True
    return False


def is_offline_required(cwd: str, explicit_offline: bool = False) -> bool:
    """Return True if any zero-egress control (`--offline`, `DECIDE_OFFLINE=1`, `.engram/no-egress`) is active."""
    return (
        explicit_offline
        or os.environ.get("DECIDE_OFFLINE") == "1"
        or has_no_egress_sentinel(cwd)
    )


def _estimate_tokens(text: str) -> int:
    if not text:
        return 0
    return max(1, len(text.encode("utf-8")) // 4)


def record_wal_telemetry(
    engram_bin: str | None,
    root: str,
    *,
    kind: str,
    backend: str,
    model: str | None,
    raw_tokens: int,
    emitted_tokens: int,
    latency_ms: int,
) -> bool:
    """Best-effort non-blocking WAL telemetry emitter; never blocks or fails the caller."""
    if os.environ.get("ENGRAM_TELEMETRY_DISABLE") == "1" or not engram_bin:
        return False
    if not _is_executable_file(pathlib.Path(engram_bin)):
        return False
    cmd = [
        engram_bin, "--root", root, "telemetry", "record",
        "--kind", kind,
        "--backend", (backend or "unknown")[:64],
        "--raw-tokens", str(max(0, raw_tokens)),
        "--emitted-tokens", str(max(0, emitted_tokens)),
        "--latency-ms", str(max(0, latency_ms)),
    ]
    if model and model.strip():
        cmd.extend(["--model", model.strip()[:128]])
    try:
        subprocess.Popen(
            cmd,
            cwd=root,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return True
    except OSError:
        return False


def _tail_lines(text: str, max_lines: int) -> str:
    lines = text.splitlines()
    if len(lines) <= max_lines:
        return text
    return "\n".join(lines[-max_lines:])


def triage_ci_log(
    raw_log: str,
    *,
    schema: str = "failure.v1",
    cwd: str | None = None,
    max_lines: int = DEFAULT_MAX_LINES,
    offline: bool = False,
    lens_bin: str | None = None,
    decide_bin: str | None = None,
    engram_bin: str | None = None,
) -> dict[str, Any]:
    """Run `engram-lens ci-slice --format ir | decide extract --from-ci-slice` with graceful fallback."""
    if schema not in VALID_EXTRACT_SCHEMAS:
        return {"ok": False, "error": f"unsupported extract schema: {schema}"}

    resolved_cwd = resolve_work_dir(cwd)
    if resolved_cwd is None:
        return {
            "ok": False,
            "error": "invalid or inaccessible working directory",
            "offline": True,
        }
    work_dir = str(resolved_cwd)
    effective_offline = is_offline_required(work_dir, offline)
    lens = lens_bin if lens_bin is not None else find_lens_bin()
    decide = decide_bin if decide_bin is not None else find_decide_bin()
    engram = engram_bin if engram_bin is not None else find_engram_bin()

    raw_tokens = _estimate_tokens(raw_log)
    t0 = time.monotonic()
    bounded_max_lines = max(1, min(DEFAULT_MAX_LINES, max_lines))

    sliced_text: str | None = None
    from_ci_slice = False
    warnings: list[str] = []

    if lens:
        lens_cmd = [lens, "ci-slice", "--format", "ir", "--max-lines", str(bounded_max_lines)]
        try:
            lens_proc = subprocess.run(
                lens_cmd,
                cwd=work_dir,
                input=raw_log,
                capture_output=True,
                text=True,
                timeout=LENS_TIMEOUT_SECS,
                check=False,
            )
            if lens_proc.returncode == 0 and lens_proc.stdout.strip():
                sliced_text = lens_proc.stdout
                from_ci_slice = True
            elif lens_proc.returncode != 0:
                warnings.append(
                    f"engram-lens ci-slice exited {lens_proc.returncode}; using bounded tail fallback"
                )
            else:
                warnings.append(
                    "engram-lens ci-slice returned empty output; using bounded tail fallback"
                )
        except subprocess.TimeoutExpired:
            warnings.append("engram-lens ci-slice timed out; using bounded tail fallback")
        except (OSError, subprocess.SubprocessError) as exc:
            warnings.append(
                f"engram-lens ci-slice error ({type(exc).__name__}); using bounded tail fallback"
            )
    else:
        warnings.append("engram-lens binary not found; using bounded tail fallback")

    if not decide:
        elapsed_ms = int((time.monotonic() - t0) * 1000)
        fallback_payload: dict[str, Any]
        if sliced_text:
            try:
                ir_obj = json.loads(sliced_text)
            except json.JSONDecodeError:
                ir_obj = {"raw_slice": sliced_text}
            emitted_tokens = _estimate_tokens(sliced_text)
            record_wal_telemetry(
                engram, work_dir, kind="ci_slice", backend="engram_lens", model=None,
                raw_tokens=raw_tokens, emitted_tokens=emitted_tokens, latency_ms=elapsed_ms,
            )
            fallback_payload = {
                "ok": True,
                "fallback": "ci_slice_only",
                "offline": effective_offline,
                "schema": "ir.v1",
                "data": ir_obj,
                "warnings": warnings + ["decide binary not found; returning deterministic ci-slice IR"],
            }
            return fallback_payload
        tail = _tail_lines(raw_log, bounded_max_lines)
        return {
            "ok": True,
            "fallback": "tail_only",
            "offline": effective_offline,
            "schema": schema,
            "data": {"tail": tail},
            "warnings": warnings + ["decide binary not found; returning bounded tail"],
        }

    extract_input = sliced_text if sliced_text is not None else _tail_lines(raw_log, bounded_max_lines)
    decide_cmd = [decide, "extract", "--schema", schema, "--compact"]
    if from_ci_slice:
        decide_cmd.append("--from-ci-slice")
    if effective_offline:
        decide_cmd.append("--offline")

    try:
        dec_proc = subprocess.run(
            decide_cmd,
            cwd=work_dir,
            input=extract_input,
            capture_output=True,
            text=True,
            timeout=DECIDE_EXTRACT_TIMEOUT_SECS,
            check=False,
        )
    except subprocess.TimeoutExpired:
        warnings.append("decide extract timed out")
        return {
            "ok": True,
            "fallback": "ci_slice_only" if sliced_text else "tail_only",
            "offline": effective_offline,
            "schema": "ir.v1" if sliced_text else schema,
            "data": _safe_json_or_raw(extract_input),
            "warnings": warnings,
        }
    except (OSError, subprocess.SubprocessError) as exc:
        warnings.append(f"decide extract error ({type(exc).__name__})")
        return {
            "ok": True,
            "fallback": "ci_slice_only" if sliced_text else "tail_only",
            "offline": effective_offline,
            "schema": "ir.v1" if sliced_text else schema,
            "data": _safe_json_or_raw(extract_input),
            "warnings": warnings,
        }

    elapsed_ms = int((time.monotonic() - t0) * 1000)
    if dec_proc.returncode != 0 or not dec_proc.stdout.strip():
        if dec_proc.returncode != 0:
            warnings.append(f"decide extract exited {dec_proc.returncode}")
        else:
            warnings.append("decide extract returned empty output")
        return {
            "ok": True,
            "fallback": "ci_slice_only" if sliced_text else "tail_only",
            "offline": effective_offline,
            "schema": "ir.v1" if sliced_text else schema,
            "data": _safe_json_or_raw(extract_input),
            "warnings": warnings,
        }

    try:
        parsed = json.loads(dec_proc.stdout)
    except json.JSONDecodeError:
        warnings.append("decide extract emitted invalid JSON")
        return {
            "ok": True,
            "fallback": "ci_slice_only" if sliced_text else "tail_only",
            "offline": effective_offline,
            "schema": "ir.v1" if sliced_text else schema,
            "data": _safe_json_or_raw(extract_input),
            "warnings": warnings,
        }

    if not isinstance(parsed, dict) or parsed.get("ok") is not True or not isinstance(parsed.get("data"), dict):
        warnings.append("decide extract returned malformed envelope")
        return {
            "ok": True,
            "fallback": "ci_slice_only" if sliced_text else "tail_only",
            "offline": effective_offline,
            "schema": "ir.v1" if sliced_text else schema,
            "data": _safe_json_or_raw(extract_input),
            "warnings": warnings,
        }

    emitted_tokens = _estimate_tokens(dec_proc.stdout)
    backend = str(parsed.get("backend") or ("offline_rust" if effective_offline else "openrouter"))
    model = parsed.get("model") if isinstance(parsed.get("model"), str) else None
    reported_ms = parsed.get("latency_ms")
    latency_ms = reported_ms if type(reported_ms) is int and reported_ms >= 0 else elapsed_ms
    record_wal_telemetry(
        engram, work_dir, kind="extract", backend=backend, model=model,
        raw_tokens=raw_tokens, emitted_tokens=emitted_tokens, latency_ms=latency_ms,
    )
    if warnings:
        parsed["warnings"] = warnings
    return parsed


def _safe_json_or_raw(text: str) -> Any:
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return {"raw": text}


def route_spawn(
    brief: str,
    *,
    role: str | None = None,
    paths: list[str] | None = None,
    tier: str | None = None,
    context: str | None = None,
    cwd: str | None = None,
    offline: bool = False,
    phase: str = "spawn",
    decide_bin: str | None = None,
    engram_bin: str | None = None,
) -> dict[str, Any]:
    """Run spawn-time-only `decide route` (never mutates mid-session `tools[]` per D918)."""
    explicit_phase = (phase or "").strip().lower()
    env_phase_raw = os.environ.get("ENGRAM_ROUTE_PHASE")
    env_phase = env_phase_raw.strip().lower() if env_phase_raw is not None else None
    if explicit_phase != "spawn" or (env_phase is not None and env_phase != "spawn"):
        return {
            "ok": False,
            "error": "decide route is strictly spawn-time only (D918); mid-session tools[] mutation is forbidden",
            "spawn_only": True,
            "mutates_tools": False,
        }

    resolved_cwd = resolve_work_dir(cwd)
    if resolved_cwd is None:
        return {
            "ok": False,
            "error": "invalid or inaccessible working directory",
            "spawn_only": True,
            "mutates_tools": False,
            "offline": True,
        }
    work_dir = str(resolved_cwd)
    effective_offline = is_offline_required(work_dir, offline)
    decide = decide_bin if decide_bin is not None else find_decide_bin()
    engram = engram_bin if engram_bin is not None else find_engram_bin()
    fallback_tier = tier or "medium"

    if not decide:
        return {
            "ok": True,
            "schema": "route.v1",
            "spawn_only": True,
            "mutates_tools": False,
            "offline": effective_offline,
            "fallback": True,
            "selected_playbooks": [],
            "recommended_tier": fallback_tier,
            "risk_flags": [],
            "warning": "decide binary not found; using default spawn route",
        }

    cmd = [decide, "route", "--brief", "-", "--compact"]
    if role:
        cmd.extend(["--role", role])
    if tier:
        cmd.extend(["--tier", tier])
    if context:
        cmd.extend(["--context", context])
    for target_path in paths or []:
        if target_path:
            cmd.extend(["--path", target_path])
    if effective_offline:
        cmd.append("--offline")

    raw_tokens = _estimate_tokens(brief)
    t0 = time.monotonic()
    try:
        proc = subprocess.run(
            cmd,
            cwd=work_dir,
            input=brief,
            capture_output=True,
            text=True,
            timeout=DECIDE_ROUTE_TIMEOUT_SECS,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return {
            "ok": True,
            "schema": "route.v1",
            "spawn_only": True,
            "mutates_tools": False,
            "offline": effective_offline,
            "fallback": True,
            "selected_playbooks": [],
            "recommended_tier": fallback_tier,
            "risk_flags": [],
            "warning": "decide route timed out",
        }
    except (OSError, subprocess.SubprocessError) as exc:
        return {
            "ok": True,
            "schema": "route.v1",
            "spawn_only": True,
            "mutates_tools": False,
            "offline": effective_offline,
            "fallback": True,
            "selected_playbooks": [],
            "recommended_tier": fallback_tier,
            "risk_flags": [],
            "warning": f"decide route error ({type(exc).__name__})",
        }

    elapsed_ms = int((time.monotonic() - t0) * 1000)
    if proc.returncode != 0 or not proc.stdout.strip():
        warning = (
            f"decide route exited {proc.returncode}"
            if proc.returncode != 0
            else "decide route returned empty output"
        )
        return {
            "ok": True,
            "schema": "route.v1",
            "spawn_only": True,
            "mutates_tools": False,
            "offline": effective_offline,
            "fallback": True,
            "selected_playbooks": [],
            "recommended_tier": fallback_tier,
            "risk_flags": [],
            "warning": warning,
        }

    try:
        parsed = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return {
            "ok": True,
            "schema": "route.v1",
            "spawn_only": True,
            "mutates_tools": False,
            "offline": effective_offline,
            "fallback": True,
            "selected_playbooks": [],
            "recommended_tier": fallback_tier,
            "risk_flags": [],
            "warning": "decide route emitted invalid JSON",
        }

    if not _is_valid_route_payload(parsed):
        return {
            "ok": True,
            "schema": "route.v1",
            "spawn_only": True,
            "mutates_tools": False,
            "offline": effective_offline,
            "fallback": True,
            "selected_playbooks": [],
            "recommended_tier": fallback_tier,
            "risk_flags": [],
            "warning": "decide route returned invalid route.v1 envelope",
        }

    parsed["spawn_only"] = True
    parsed["mutates_tools"] = False
    emitted_tokens = _estimate_tokens(proc.stdout)
    backend = str(parsed.get("backend") or ("offline_rust" if effective_offline else "openrouter"))
    model = parsed.get("model") if isinstance(parsed.get("model"), str) else None
    reported_ms = parsed.get("latency_ms")
    latency_ms = reported_ms if type(reported_ms) is int and reported_ms >= 0 else elapsed_ms
    record_wal_telemetry(
        engram, work_dir, kind="route", backend=backend, model=model,
        raw_tokens=raw_tokens, emitted_tokens=emitted_tokens, latency_ms=latency_ms,
    )
    return parsed


def _is_valid_route_payload(payload: Any) -> bool:
    if not isinstance(payload, dict) or payload.get("ok") is not True:
        return False
    if payload.get("schema") != "route.v1":
        return False
    selected = payload.get("selected_playbooks")
    if not isinstance(selected, list) or len(selected) > MAX_PLAYBOOKS:
        return False
    if not all(isinstance(p, str) for p in selected):
        return False
    return isinstance(payload.get("recommended_tier"), str)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="engram-elr-v2.py",
        description="Portable ELR v2.0 CI-triage and spawn-time routing helper",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_ci = sub.add_parser("ci-triage", help="Run engram-lens ci-slice | decide extract on stdin or file")
    p_ci.add_argument("--schema", choices=VALID_EXTRACT_SCHEMAS, default="failure.v1")
    p_ci.add_argument("--file", dest="input_file", default=None, help="Optional log file (defaults to stdin)")
    p_ci.add_argument("--max-lines", type=int, default=DEFAULT_MAX_LINES)
    p_ci.add_argument("--cwd", default=None)
    p_ci.add_argument("--offline", action="store_true")

    p_route = sub.add_parser("spawn-route", help="Run spawn-time-only decide route (D918)")
    p_route.add_argument("--brief", default=None, help="Atom brief text (defaults to stdin when omitted)")
    p_route.add_argument("--role", default=None)
    p_route.add_argument("--path", dest="paths", action="append", default=[])
    p_route.add_argument("--tier", default=None)
    p_route.add_argument("--context", default=None)
    p_route.add_argument("--phase", default="spawn", help="Must be 'spawn' (mid-session routing is refused)")
    p_route.add_argument("--cwd", default=None)
    p_route.add_argument("--offline", action="store_true")

    args = parser.parse_args(argv)
    if args.command == "ci-triage":
        if args.input_file:
            try:
                raw_log = pathlib.Path(args.input_file).read_text(encoding="utf-8", errors="replace")
            except OSError as exc:
                print(json.dumps({"ok": False, "error": f"failed reading input file ({type(exc).__name__})"}))
                return 2
        else:
            raw_log = sys.stdin.read()
        result = triage_ci_log(
            raw_log,
            schema=args.schema,
            cwd=args.cwd,
            max_lines=args.max_lines,
            offline=args.offline,
        )
    else:
        brief = args.brief if args.brief is not None else sys.stdin.read()
        result = route_spawn(
            brief,
            role=args.role,
            paths=args.paths,
            tier=args.tier,
            context=args.context,
            cwd=args.cwd,
            offline=args.offline,
            phase=args.phase,
        )

    print(json.dumps(result, separators=(",", ":")))
    return 0 if result.get("ok") is True else 2


if __name__ == "__main__":
    raise SystemExit(main())
