"""Lightweight loader for the combined repository root `.env`."""

import os
from pathlib import Path
from typing import Dict

REPO_ROOT: Path = Path(__file__).resolve().parent.parent
ROOT_ENV_PATH: Path = REPO_ROOT / ".env"


def load_root_env() -> Dict[str, str]:
    """Read key-value pairs from `<repo_root>/.env` without overwriting existing env vars."""
    parsed: Dict[str, str] = {}
    if ROOT_ENV_PATH.exists():
        for raw_line in ROOT_ENV_PATH.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip()
            if (val.startswith('"') and val.endswith('"')) or (
                val.startswith("'") and val.endswith("'")
            ):
                val = val[1:-1]
            parsed[key] = val
            os.environ.setdefault(key, val)
    return parsed


def get_env_str(key: str, default: str) -> str:
    load_root_env()
    val = os.environ.get(key)
    return val if val not in (None, "") else default


def get_env_float(key: str, default: float) -> float:
    raw = get_env_str(key, str(default))
    try:
        return float(raw)
    except ValueError:
        return default


def get_env_int(key: str, default: int) -> int:
    raw = get_env_str(key, str(default))
    try:
        return int(float(raw))
    except ValueError:
        return default


def get_env_bool(key: str, default: bool) -> bool:
    raw = get_env_str(key, "true" if default else "false").lower()
    return raw in ("true", "1", "yes", "on")
