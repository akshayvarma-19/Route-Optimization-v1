"""Data ingestion, validation, and preprocessing for delivery orders and fleet config.

Uses Pandas and NumPy to read delivery order CSV files, validate schemas and
record constraints, reject or filter invalid rows with clear messages, and load
fleet and depot parameters while keeping depot coordinates separate from orders.
"""

import json
import logging
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import numpy as np
import pandas as pd

logger = logging.getLogger(__name__)

# Canonical column names used internally across the optimization engine.
REQUIRED_COLUMNS: Tuple[str, ...] = (
    "order_id",
    "latitude",
    "longitude",
    "package_demand",
    "delivery_priority",
)

# Allow common short column aliases when reading external CSV files.
COLUMN_ALIASES: Dict[str, str] = {
    "demand": "package_demand",
    "priority": "delivery_priority",
}

# Allowed priority levels (case-insensitive during validation) and numeric weights.
PRIORITY_WEIGHT_MAP: Dict[str, int] = {
    "High": 3,
    "Medium": 2,
    "Low": 1,
}
_CANONICAL_PRIORITIES: Dict[str, str] = {k.lower(): k for k in PRIORITY_WEIGHT_MAP}

# Approximate geographical bounding box for Indian territory.
INDIA_BOUNDS: Dict[str, float] = {
    "north": 35.7,
    "south": 6.5,
    "east": 97.4,
    "west": 68.1,
}

# Neutral central-India fallback (Zero Mile Center, Nagpur) used only when
# `load_depot_location()` is called with no arguments or orders.
DEFAULT_DEPOT_CONFIG: Dict[str, Any] = {
    "depot_id": "DEPOT-IN-01",
    "name": "India Central Fulfillment Hub",
    "latitude": 21.1458,
    "longitude": 79.0882,
}

DEFAULT_FLEET_CONFIG: Dict[str, Any] = {
    "num_vehicles": 4,
    "vehicle_capacity": 100,
    "vehicle_capacities": [100, 100, 100, 100],
    "average_speed_kmph": 28.0,
    "cost_per_km": 12.0,
}


class DataValidationError(ValueError):
    """Raised when delivery order data or fleet/depot configuration is invalid."""


def load_orders(csv_path: Union[str, Path]) -> pd.DataFrame:
    """Load delivery orders from a CSV file into a Pandas DataFrame.

    Args:
        csv_path: Path to the delivery orders CSV file (works from repo root).

    Returns:
        Raw Pandas DataFrame containing delivery order records.

    Raises:
        FileNotFoundError: If `csv_path` does not exist or is not a file.
        DataValidationError: If the CSV cannot be parsed or contains no records.
    """
    path = Path(csv_path)
    if not path.exists() or not path.is_file():
        raise FileNotFoundError(f"Delivery orders CSV not found: '{path}'")

    try:
        df = pd.read_csv(path)
    except pd.errors.EmptyDataError as exc:
        raise DataValidationError(f"Delivery orders CSV is empty: '{path}'") from exc
    except pd.errors.ParserError as exc:
        raise DataValidationError(
            f"Failed to parse delivery orders CSV '{path}': {exc}"
        ) from exc
    except OSError as exc:
        raise DataValidationError(
            f"Unable to read delivery orders CSV '{path}': {exc}"
        ) from exc

    if df.empty:
        raise DataValidationError(f"Delivery orders CSV contains 0 rows: '{path}'")

    return df


def _normalize_column_names(df: pd.DataFrame) -> pd.DataFrame:
    """Strip whitespace from headers and map supported column aliases."""
    normalized = df.copy()
    normalized.columns = [str(col).strip() for col in normalized.columns]

    rename_map: Dict[str, str] = {}
    for alias, canonical in COLUMN_ALIASES.items():
        if alias in normalized.columns and canonical not in normalized.columns:
            rename_map[alias] = canonical

    if rename_map:
        normalized = normalized.rename(columns=rename_map)

    return normalized


def validate_orders(
    df: pd.DataFrame,
    drop_invalid: bool = True,
    enforce_india_bounds: bool = True,
) -> pd.DataFrame:
    """Validate delivery order schema and per-record constraints.

    Checks performed:
        - Presence of `order_id`, `latitude`, `longitude`, `package_demand`
          (or `demand`), and `delivery_priority` (or `priority`).
        - Missing / null / blank values in any required column.
        - Duplicate `order_id` values.
        - Geographic bounds: valid Earth coordinates and within India territory
          bounds (lat in [6.5, 35.7], lon in [68.1, 97.4]) when
          `enforce_india_bounds=True`.
        - Positive numeric package demand (> 0).
        - Valid delivery priority values (`High`, `Medium`, `Low`, case-insensitive).

    Args:
        df: Raw delivery orders DataFrame.
        drop_invalid: If True, removes invalid rows (emitting warnings) and returns
            the remaining clean DataFrame unless zero valid rows remain. If False,
            raises `DataValidationError` whenever any invalid row is found.
        enforce_india_bounds: If True, validates all coordinates against
            `INDIA_BOUNDS` (South=6.5, North=35.7, West=68.1, East=97.4).

    Returns:
        Clean Pandas DataFrame containing validated delivery orders (without depot
        coordinates) and an integer `priority_weight` column.

    Raises:
        DataValidationError: On missing columns, empty input, invalid records when
            `drop_invalid=False`, or when all records fail validation.
    """
    if not isinstance(df, pd.DataFrame):
        raise DataValidationError("Input orders must be a Pandas DataFrame.")

    if df.empty:
        raise DataValidationError("Cannot validate an empty delivery orders DataFrame.")

    working = _normalize_column_names(df)

    # Verify all required columns exist before row-level checks.
    missing_cols = [col for col in REQUIRED_COLUMNS if col not in working.columns]
    if missing_cols:
        raise DataValidationError(
            f"Missing required column(s): {', '.join(missing_cols)}. "
            f"Expected columns: {', '.join(REQUIRED_COLUMNS)} "
            f"(aliases supported: 'demand', 'priority')."
        )

    # Keep only required columns in a predictable order while preserving extra columns if any.
    row_errors: Dict[int, List[str]] = {}

    def _add_error(idx: int, message: str) -> None:
        row_errors.setdefault(idx, []).append(message)

    # 1. Validate order_id: non-null, non-empty string, and unique.
    raw_ids = working["order_id"]
    missing_id_mask = raw_ids.isna() | (raw_ids.astype(str).str.strip() == "")
    for idx in working.index[missing_id_mask]:
        _add_error(idx, "missing or blank 'order_id'")

    clean_ids = raw_ids.astype(str).str.strip()
    valid_id_mask = ~missing_id_mask
    # Mark all occurrences after the first as duplicates.
    dup_mask = valid_id_mask & clean_ids.duplicated(keep="first")
    for idx in working.index[dup_mask]:
        _add_error(idx, f"duplicate 'order_id' ({clean_ids.loc[idx]})")

    # 2. Validate latitude and longitude: numeric, finite, and within Earth bounds.
    lat_num = pd.to_numeric(working["latitude"], errors="coerce")
    lon_num = pd.to_numeric(working["longitude"], errors="coerce")

    lat_missing_or_nan = working["latitude"].isna() | ~np.isfinite(lat_num.to_numpy(dtype=float))
    lon_missing_or_nan = working["longitude"].isna() | ~np.isfinite(lon_num.to_numpy(dtype=float))

    for idx in working.index[lat_missing_or_nan]:
        _add_error(idx, "missing or non-numeric 'latitude'")
    for idx in working.index[lon_missing_or_nan]:
        _add_error(idx, "missing or non-numeric 'longitude'")

    invalid_lat_bounds = (~lat_missing_or_nan) & ((lat_num < -90.0) | (lat_num > 90.0))
    invalid_lon_bounds = (~lon_missing_or_nan) & ((lon_num < -180.0) | (lon_num > 180.0))

    for idx in working.index[invalid_lat_bounds]:
        _add_error(idx, f"invalid 'latitude' ({lat_num.loc[idx]}): must be in [-90, 90]")
    for idx in working.index[invalid_lon_bounds]:
        _add_error(idx, f"invalid 'longitude' ({lon_num.loc[idx]}): must be in [-180, 180]")

    if enforce_india_bounds:
        outside_india_lat = (
            (~lat_missing_or_nan)
            & (~invalid_lat_bounds)
            & ((lat_num < INDIA_BOUNDS["south"]) | (lat_num > INDIA_BOUNDS["north"]))
        )
        outside_india_lon = (
            (~lon_missing_or_nan)
            & (~invalid_lon_bounds)
            & ((lon_num < INDIA_BOUNDS["west"]) | (lon_num > INDIA_BOUNDS["east"]))
        )
        for idx in working.index[outside_india_lat]:
            _add_error(
                idx,
                f"invalid 'latitude' ({lat_num.loc[idx]}): outside India territory "
                f"bounds [{INDIA_BOUNDS['south']}, {INDIA_BOUNDS['north']}]",
            )
        for idx in working.index[outside_india_lon]:
            _add_error(
                idx,
                f"invalid 'longitude' ({lon_num.loc[idx]}): outside India territory "
                f"bounds [{INDIA_BOUNDS['west']}, {INDIA_BOUNDS['east']}]",
            )

    # 3. Validate package_demand: numeric, finite, and strictly positive (> 0).
    demand_num = pd.to_numeric(working["package_demand"], errors="coerce")
    demand_missing_or_nan = working["package_demand"].isna() | ~np.isfinite(
        demand_num.to_numpy(dtype=float)
    )
    for idx in working.index[demand_missing_or_nan]:
        _add_error(idx, "missing or non-numeric 'package_demand'")

    non_positive_demand = (~demand_missing_or_nan) & (demand_num <= 0)
    for idx in working.index[non_positive_demand]:
        _add_error(
            idx,
            f"invalid 'package_demand' ({demand_num.loc[idx]}): must be > 0",
        )

    # 4. Validate delivery_priority: non-null and one of High, Medium, Low.
    raw_priority = working["delivery_priority"]
    priority_missing = raw_priority.isna() | (raw_priority.astype(str).str.strip() == "")
    for idx in working.index[priority_missing]:
        _add_error(idx, "missing or blank 'delivery_priority'")

    normalized_priority = raw_priority.astype(str).str.strip().str.lower().map(_CANONICAL_PRIORITIES)
    invalid_priority = (~priority_missing) & normalized_priority.isna()
    for idx in working.index[invalid_priority]:
        _add_error(
            idx,
            f"invalid 'delivery_priority' ('{raw_priority.loc[idx]}'): "
            f"expected one of {', '.join(PRIORITY_WEIGHT_MAP.keys())}",
        )

    # Handle invalid records by raising or filtering with clear diagnostics.
    if row_errors:
        formatted_errors = [
            f"Row {int(idx) + 1} (order_id='{working.loc[idx, 'order_id']}'): "
            + "; ".join(msgs)
            for idx, msgs in sorted(row_errors.items())
        ]
        summary_msg = (
            f"Detected {len(row_errors)} invalid order record(s):\n  - "
            + "\n  - ".join(formatted_errors)
        )
        if not drop_invalid:
            raise DataValidationError(summary_msg)

        logger.warning("%s\nDropping invalid record(s).", summary_msg)

    valid_mask = ~working.index.isin(row_errors.keys())
    clean_df = working.loc[valid_mask].copy()

    if clean_df.empty:
        raise DataValidationError(
            "All delivery order records failed validation; no valid orders remain."
        )

    # Cast validated columns to clean types and compute numeric priority weights.
    clean_df["order_id"] = clean_ids.loc[clean_df.index]
    clean_df["latitude"] = lat_num.loc[clean_df.index].astype(float)
    clean_df["longitude"] = lon_num.loc[clean_df.index].astype(float)
    clean_df["package_demand"] = demand_num.loc[clean_df.index].astype(float)
    if (clean_df["package_demand"] % 1 == 0).all():
        clean_df["package_demand"] = clean_df["package_demand"].astype(int)
    clean_df["delivery_priority"] = normalized_priority.loc[clean_df.index]
    clean_df["priority_weight"] = (
        clean_df["delivery_priority"].map(PRIORITY_WEIGHT_MAP).astype(int)
    )

    return clean_df.reset_index(drop=True)


def load_and_validate_orders(
    csv_path: Union[str, Path],
    drop_invalid: bool = True,
    enforce_india_bounds: bool = True,
) -> pd.DataFrame:
    """Convenience wrapper to read and validate delivery orders from a CSV file."""
    raw_df = load_orders(csv_path)
    return validate_orders(
        raw_df,
        drop_invalid=drop_invalid,
        enforce_india_bounds=enforce_india_bounds,
    )


def validate_india_coordinates(
    latitude: float,
    longitude: float,
    label: str = "coordinate",
    enforce_india_bounds: bool = True,
) -> Tuple[float, float]:
    """Validate that a `(latitude, longitude)` pair is finite and within bounds."""
    try:
        lat = float(latitude)
        lon = float(longitude)
    except (TypeError, ValueError) as exc:
        raise DataValidationError(
            f"Invalid {label}: 'latitude' and 'longitude' must be numeric."
        ) from exc

    if not (np.isfinite(lat) and np.isfinite(lon)):
        raise DataValidationError(
            f"Invalid {label}: 'latitude' and 'longitude' must be finite."
        )
    if not (-90.0 <= lat <= 90.0):
        raise DataValidationError(f"Invalid {label} latitude ({lat}): must be in [-90, 90].")
    if not (-180.0 <= lon <= 180.0):
        raise DataValidationError(f"Invalid {label} longitude ({lon}): must be in [-180, 180].")

    if enforce_india_bounds:
        if not (INDIA_BOUNDS["south"] <= lat <= INDIA_BOUNDS["north"]):
            raise DataValidationError(
                f"Invalid {label} latitude ({lat}): outside India territory bounds "
                f"[{INDIA_BOUNDS['south']}, {INDIA_BOUNDS['north']}]."
            )
        if not (INDIA_BOUNDS["west"] <= lon <= INDIA_BOUNDS["east"]):
            raise DataValidationError(
                f"Invalid {label} longitude ({lon}): outside India territory bounds "
                f"[{INDIA_BOUNDS['west']}, {INDIA_BOUNDS['east']}]."
            )

    return lat, lon


def derive_depot_from_orders(
    orders_df: pd.DataFrame,
    depot_id: str = "DEPOT-01",
    name: str = "Regional Central Fulfillment Hub",
    enforce_india_bounds: bool = True,
) -> Dict[str, Any]:
    """Derive a central depot location from the geographic centroid of delivery orders."""
    if orders_df.empty:
        raise DataValidationError("Cannot derive depot coordinates from an empty DataFrame.")

    mean_lat = round(float(orders_df["latitude"].mean()), 6)
    mean_lon = round(float(orders_df["longitude"].mean()), 6)
    lat, lon = validate_india_coordinates(
        mean_lat,
        mean_lon,
        label="derived depot",
        enforce_india_bounds=enforce_india_bounds,
    )
    return {
        "depot_id": depot_id,
        "name": name,
        "latitude": lat,
        "longitude": lon,
    }


def load_depot_location(
    depot_config: Optional[Dict[str, Any]] = None,
    config_path: Optional[Union[str, Path]] = None,
    orders_df: Optional[pd.DataFrame] = None,
    enforce_india_bounds: bool = True,
) -> Dict[str, Any]:
    """Load and validate depot coordinates separately from delivery orders.

    Args:
        depot_config: Optional dictionary with `latitude`, `longitude`, and metadata.
        config_path: Optional path to a JSON file containing a `depot` object
            or top-level depot fields.
        orders_df: Optional validated orders DataFrame used to derive a central
            centroid depot when neither `depot_config` nor `config_path` is supplied.
        enforce_india_bounds: If True, ensures depot coordinates lie inside India's
            geographical bounds (`INDIA_BOUNDS`).

    Returns:
        Validated depot dictionary with float `latitude` and `longitude`.

    Raises:
        FileNotFoundError: If `config_path` is provided but does not exist.
        DataValidationError: If depot coordinates are missing, invalid, or outside India.
    """
    if config_path is not None:
        raw_cfg = _read_json_config(Path(config_path))
        source = raw_cfg.get("depot", raw_cfg)
    elif depot_config is not None:
        source = dict(depot_config)
    elif orders_df is not None:
        return derive_depot_from_orders(
            orders_df=orders_df,
            enforce_india_bounds=enforce_india_bounds,
        )
    else:
        source = dict(DEFAULT_DEPOT_CONFIG)

    if "latitude" not in source or "longitude" not in source:
        raise DataValidationError("Depot configuration must include 'latitude' and 'longitude'.")

    lat, lon = validate_india_coordinates(
        source["latitude"],
        source["longitude"],
        label="depot",
        enforce_india_bounds=enforce_india_bounds,
    )

    return {
        "depot_id": str(source.get("depot_id", "DEPOT-01")),
        "name": str(source.get("name", "Central Depot")),
        "latitude": lat,
        "longitude": lon,
    }


def load_fleet_parameters(
    fleet_config: Optional[Dict[str, Any]] = None,
    config_path: Optional[Union[str, Path]] = None,
) -> Dict[str, Any]:
    """Load and validate fleet parameters for capacity-constrained routing.

    Args:
        fleet_config: Optional dictionary defining fleet parameters.
        config_path: Optional path to a JSON file containing a `fleet` object
            or top-level fleet fields.

    Returns:
        Validated fleet parameters dictionary containing `num_vehicles`,
        `vehicle_capacity`, `vehicle_capacities`, `average_speed_kmph`,
        and `cost_per_km`.

    Raises:
        FileNotFoundError: If `config_path` is provided but does not exist.
        DataValidationError: If fleet counts, capacities, or speed/cost are invalid.
    """
    if config_path is not None:
        raw_cfg = _read_json_config(Path(config_path))
        source = raw_cfg.get("fleet", raw_cfg)
    elif fleet_config is not None:
        source = dict(fleet_config)
    else:
        source = dict(DEFAULT_FLEET_CONFIG)

    # Validate number of vehicles.
    if "num_vehicles" not in source:
        raise DataValidationError("Fleet configuration must include 'num_vehicles'.")
    try:
        num_vehicles = int(source["num_vehicles"])
    except (TypeError, ValueError) as exc:
        raise DataValidationError("'num_vehicles' must be an integer.") from exc
    if num_vehicles <= 0:
        raise DataValidationError(f"'num_vehicles' must be > 0 (got {num_vehicles}).")

    # Validate vehicle capacities (either explicit per-vehicle list or uniform capacity).
    if "vehicle_capacities" in source and source["vehicle_capacities"] is not None:
        raw_caps = source["vehicle_capacities"]
        if not isinstance(raw_caps, (list, tuple)) or len(raw_caps) != num_vehicles:
            raise DataValidationError(
                f"'vehicle_capacities' must be a list of length {num_vehicles}."
            )
        try:
            capacities = [int(cap) for cap in raw_caps]
        except (TypeError, ValueError) as exc:
            raise DataValidationError("All entries in 'vehicle_capacities' must be integers.") from exc
        if any(cap <= 0 for cap in capacities):
            raise DataValidationError("All vehicle capacities must be > 0.")
        uniform_capacity = capacities[0]
    elif "vehicle_capacity" in source:
        try:
            uniform_capacity = int(source["vehicle_capacity"])
        except (TypeError, ValueError) as exc:
            raise DataValidationError("'vehicle_capacity' must be an integer.") from exc
        if uniform_capacity <= 0:
            raise DataValidationError(
                f"'vehicle_capacity' must be > 0 (got {uniform_capacity})."
            )
        capacities = [uniform_capacity] * num_vehicles
    else:
        raise DataValidationError(
            "Fleet configuration must define 'vehicle_capacity' or 'vehicle_capacities'."
        )

    # Validate speed and per-km cost parameters.
    try:
        average_speed = float(source.get("average_speed_kmph", 28.0))
        cost_per_km = float(source.get("cost_per_km", 12.0))
    except (TypeError, ValueError) as exc:
        raise DataValidationError(
            "'average_speed_kmph' and 'cost_per_km' must be numeric."
        ) from exc

    if not (np.isfinite(average_speed) and average_speed > 0):
        raise DataValidationError(
            f"'average_speed_kmph' must be > 0 (got {average_speed})."
        )
    if not (np.isfinite(cost_per_km) and cost_per_km >= 0):
        raise DataValidationError(f"'cost_per_km' must be >= 0 (got {cost_per_km}).")

    return {
        "num_vehicles": num_vehicles,
        "vehicle_capacity": uniform_capacity,
        "vehicle_capacities": capacities,
        "total_fleet_capacity": int(sum(capacities)),
        "average_speed_kmph": average_speed,
        "cost_per_km": cost_per_km,
    }


def prepare_locations_with_depot(
    orders_df: pd.DataFrame,
    depot_config: Dict[str, Any],
) -> Tuple[np.ndarray, np.ndarray]:
    """Build aligned coordinate and demand arrays without mutating `orders_df`.

    Index 0 corresponds to the depot (demand = 0), and indices 1..N correspond to
    the validated delivery orders.

    Args:
        orders_df: Clean delivery orders DataFrame (kept unmodified).
        depot_config: Validated depot dictionary with `latitude` and `longitude`.

    Returns:
        Tuple of `(coordinates, demands)` where:
            - `coordinates` has shape (N + 1, 2) with float64 [latitude, longitude].
            - `demands` has shape (N + 1,) with depot demand 0 at index 0.
    """
    depot = load_depot_location(depot_config=depot_config)
    depot_coord = np.array([[depot["latitude"], depot["longitude"]]], dtype=np.float64)
    order_coords = orders_df[["latitude", "longitude"]].to_numpy(dtype=np.float64)
    coordinates = np.vstack([depot_coord, order_coords])

    order_demands = orders_df["package_demand"].to_numpy(dtype=np.int64)
    demands = np.concatenate([np.array([0], dtype=np.int64), order_demands])

    return coordinates, demands


def _read_json_config(path: Path) -> Dict[str, Any]:
    """Read and parse a JSON configuration file."""
    if not path.exists() or not path.is_file():
        raise FileNotFoundError(f"Configuration file not found: '{path}'")
    try:
        with path.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (json.JSONDecodeError, OSError) as exc:
        raise DataValidationError(
            f"Failed to read JSON configuration '{path}': {exc}"
        ) from exc

    if not isinstance(data, dict):
        raise DataValidationError(f"JSON configuration '{path}' must be an object.")
    return data


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    repo_root = Path(__file__).resolve().parent.parent
    sample_csv = repo_root / "optimization_engine" / "data" / "sample_orders.csv"

    clean_orders = load_and_validate_orders(sample_csv, drop_invalid=False)
    depot = load_depot_location(orders_df=clean_orders)
    fleet = load_fleet_parameters()

    print(f"Loaded {len(clean_orders)} valid delivery orders from {sample_csv}")
    print(f"Total package demand: {clean_orders['package_demand'].sum()}")
    print(f"Depot (separate): {depot}")
    print(f"Fleet config: {fleet}")
