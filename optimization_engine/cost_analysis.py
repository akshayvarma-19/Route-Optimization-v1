"""Cost-benefit analysis comparing naive baseline routes vs. OR-Tools CVRP routes.

Computes exact distance reduction (km and %), vehicle count reduction, average
distance per used vehicle, and estimated travel-time/cost savings strictly from
actual baseline and optimization outputs, while handling division by zero safely.
"""

import json
import logging
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Union

import pandas as pd

if __package__ in (None, ""):
    _repo_root = str(Path(__file__).resolve().parent.parent)
    if _repo_root not in sys.path:
        sys.path.insert(0, _repo_root)

logger = logging.getLogger(__name__)

REPO_ROOT: Path = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT_DIR: Path = REPO_ROOT / "optimization_engine" / "outputs"


def _safe_divide(numerator: float, denominator: float) -> float:
    """Divide `numerator` by `denominator`, returning 0.0 when `denominator` is 0."""
    if denominator == 0:
        return 0.0
    return float(numerator) / float(denominator)


def _extract_result_metrics(
    result: Dict[str, Any],
    default_label: str,
    average_speed_kmph: float,
    cost_per_km: float,
) -> Dict[str, Any]:
    """Validate a routing result dictionary and extract core fleet metrics."""
    if not isinstance(result, dict):
        raise ValueError(f"Expected routing result dict for '{default_label}'.")
    if not result.get("feasible", False):
        reason = result.get("reason", "unknown infeasibility")
        raise ValueError(
            f"Cannot perform cost analysis on infeasible '{default_label}' result: {reason}"
        )

    raw_distance = result.get("total_distance_km")
    if raw_distance is None:
        raise ValueError(f"Missing 'total_distance_km' in '{default_label}' result.")

    total_distance_km = float(raw_distance)
    vehicles_used = int(result.get("vehicles_used", 0))
    total_vehicles = int(result.get("total_vehicles", len(result.get("vehicle_routes", []))))

    avg_distance_per_vehicle_km = _safe_divide(total_distance_km, vehicles_used)
    est_travel_time_min = _safe_divide(total_distance_km, average_speed_kmph) * 60.0
    est_operating_cost = total_distance_km * float(cost_per_km)

    strategy_name = str(result.get("strategy") or default_label)
    return {
        "strategy": strategy_name,
        "total_distance_km": round(total_distance_km, 4),
        "vehicles_used": vehicles_used,
        "total_vehicles": total_vehicles,
        "avg_distance_per_vehicle_km": round(avg_distance_per_vehicle_km, 4),
        "estimated_travel_time_min": round(est_travel_time_min, 2),
        "estimated_operating_cost": round(est_operating_cost, 2),
    }


def compare_routes(
    baseline_result: Dict[str, Any],
    optimized_result: Dict[str, Any],
    average_speed_kmph: float = 28.0,
    cost_per_km: float = 12.0,
    baseline_label: Optional[str] = None,
) -> Dict[str, Any]:
    """Compare a naive baseline routing result against an optimized CVRP result.

    Formula:
        Distance Reduction (%) = ((Baseline Distance - Optimized Distance)
                                  / Baseline Distance) * 100

    Args:
        baseline_result: Output dictionary from `baseline.py`.
        optimized_result: Output dictionary from `optimizer.solve_cvrp`.
        average_speed_kmph: Reference average fleet speed in km/h (must be > 0).
        cost_per_km: Reference operating cost per kilometer (must be >= 0).
        baseline_label: Optional display label for the baseline row.

    Returns:
        Dictionary containing scalar comparison metrics (`baseline_distance_km`,
        `optimized_distance_km`, `distance_reduction_km`, `distance_reduction_pct`,
        `baseline_vehicles_used`, `optimized_vehicles_used`, `vehicle_reduction`,
        `baseline_avg_distance_per_vehicle_km`, `optimized_avg_distance_per_vehicle_km`,
        time/cost savings) and `comparison_table` (`pd.DataFrame`).
    """
    if average_speed_kmph <= 0:
        raise ValueError(f"`average_speed_kmph` must be > 0 (got {average_speed_kmph}).")
    if cost_per_km < 0:
        raise ValueError(f"`cost_per_km` must be >= 0 (got {cost_per_km}).")

    base_lbl = baseline_label or str(baseline_result.get("strategy", "baseline"))
    base = _extract_result_metrics(
        baseline_result, base_lbl, average_speed_kmph, cost_per_km
    )
    opt = _extract_result_metrics(
        optimized_result, "OR-Tools CVRP", average_speed_kmph, cost_per_km
    )

    base_dist = base["total_distance_km"]
    opt_dist = opt["total_distance_km"]
    dist_reduction_km = base_dist - opt_dist
    dist_reduction_pct = _safe_divide(dist_reduction_km, base_dist) * 100.0

    veh_reduction = base["vehicles_used"] - opt["vehicles_used"]
    veh_reduction_pct = _safe_divide(veh_reduction, base["vehicles_used"]) * 100.0

    time_reduction_min = base["estimated_travel_time_min"] - opt["estimated_travel_time_min"]
    cost_savings = base["estimated_operating_cost"] - opt["estimated_operating_cost"]

    summary_metrics: Dict[str, Any] = {
        "baseline_strategy": base_lbl,
        "baseline_distance_km": round(base_dist, 4),
        "optimized_distance_km": round(opt_dist, 4),
        "distance_reduction_km": round(dist_reduction_km, 4),
        "distance_reduction_pct": round(dist_reduction_pct, 2),
        "baseline_vehicles_used": base["vehicles_used"],
        "optimized_vehicles_used": opt["vehicles_used"],
        "vehicle_reduction": veh_reduction,
        "vehicle_reduction_pct": round(veh_reduction_pct, 2),
        "baseline_avg_distance_per_vehicle_km": base["avg_distance_per_vehicle_km"],
        "optimized_avg_distance_per_vehicle_km": opt["avg_distance_per_vehicle_km"],
        "baseline_estimated_time_min": base["estimated_travel_time_min"],
        "optimized_estimated_time_min": opt["estimated_travel_time_min"],
        "estimated_time_savings_min": round(time_reduction_min, 2),
        "baseline_estimated_cost": base["estimated_operating_cost"],
        "optimized_estimated_cost": opt["estimated_operating_cost"],
        "estimated_cost_savings": round(cost_savings, 2),
    }

    comparison_table = pd.DataFrame(
        [
            {
                "strategy": f"Baseline ({base_lbl})",
                "total_distance_km": base["total_distance_km"],
                "vehicles_used": base["vehicles_used"],
                "total_vehicles": base["total_vehicles"],
                "avg_distance_per_vehicle_km": base["avg_distance_per_vehicle_km"],
                "estimated_travel_time_min": base["estimated_travel_time_min"],
                "estimated_operating_cost": base["estimated_operating_cost"],
                "distance_reduction_km": 0.0,
                "distance_reduction_pct": 0.0,
                "vehicle_reduction": 0,
            },
            {
                "strategy": "Optimized (OR-Tools CVRP)",
                "total_distance_km": opt["total_distance_km"],
                "vehicles_used": opt["vehicles_used"],
                "total_vehicles": opt["total_vehicles"],
                "avg_distance_per_vehicle_km": opt["avg_distance_per_vehicle_km"],
                "estimated_travel_time_min": opt["estimated_travel_time_min"],
                "estimated_operating_cost": opt["estimated_operating_cost"],
                "distance_reduction_km": round(dist_reduction_km, 4),
                "distance_reduction_pct": round(dist_reduction_pct, 2),
                "vehicle_reduction": veh_reduction,
            },
        ]
    )

    return {
        "metrics": summary_metrics,
        "comparison_table": comparison_table,
    }


def compare_multiple_baselines(
    baselines: Dict[str, Dict[str, Any]],
    optimized_result: Dict[str, Any],
    average_speed_kmph: float = 28.0,
    cost_per_km: float = 12.0,
) -> Dict[str, Any]:
    """Compare multiple baseline strategies (e.g., sequential & random) vs. OR-Tools."""
    if not baselines:
        raise ValueError("`baselines` dictionary cannot be empty.")

    pairwise_comparisons: Dict[str, Dict[str, Any]] = {}
    rows: List[Dict[str, Any]] = []

    opt = _extract_result_metrics(
        optimized_result, "OR-Tools CVRP", average_speed_kmph, cost_per_km
    )

    for name, base_res in baselines.items():
        comp = compare_routes(
            baseline_result=base_res,
            optimized_result=optimized_result,
            average_speed_kmph=average_speed_kmph,
            cost_per_km=cost_per_km,
            baseline_label=name,
        )
        pairwise_comparisons[name] = comp
        m = comp["metrics"]
        rows.append(
            {
                "strategy": f"Baseline ({name})",
                "total_distance_km": m["baseline_distance_km"],
                "vehicles_used": m["baseline_vehicles_used"],
                "avg_distance_per_vehicle_km": m["baseline_avg_distance_per_vehicle_km"],
                "estimated_travel_time_min": m["baseline_estimated_time_min"],
                "estimated_operating_cost": m["baseline_estimated_cost"],
                "distance_reduction_vs_opt_km": m["distance_reduction_km"],
                "distance_reduction_vs_opt_pct": m["distance_reduction_pct"],
                "vehicle_reduction_vs_opt": m["vehicle_reduction"],
            }
        )

    rows.append(
        {
            "strategy": "Optimized (OR-Tools CVRP)",
            "total_distance_km": opt["total_distance_km"],
            "vehicles_used": opt["vehicles_used"],
            "avg_distance_per_vehicle_km": opt["avg_distance_per_vehicle_km"],
            "estimated_travel_time_min": opt["estimated_travel_time_min"],
            "estimated_operating_cost": opt["estimated_operating_cost"],
            "distance_reduction_vs_opt_km": 0.0,
            "distance_reduction_vs_opt_pct": 0.0,
            "vehicle_reduction_vs_opt": 0,
        }
    )

    return {
        "pairwise": pairwise_comparisons,
        "comparison_table": pd.DataFrame(rows),
    }


def save_cost_report(
    comparison_result: Dict[str, Any],
    output_path: Optional[Union[str, Path]] = None,
) -> Path:
    """Save the cost-benefit comparison table as a CSV (or JSON) file in `outputs/`."""
    resolved_path = (
        Path(output_path)
        if output_path is not None
        else DEFAULT_OUTPUT_DIR / "cost_analysis_report.csv"
    )
    resolved_path.parent.mkdir(parents=True, exist_ok=True)

    if resolved_path.suffix.lower() == ".json":
        payload = {
            key: (val.to_dict(orient="records") if isinstance(val, pd.DataFrame) else val)
            for key, val in comparison_result.items()
        }
        with resolved_path.open("w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)
    else:
        table = comparison_result.get("comparison_table")
        if not isinstance(table, pd.DataFrame):
            raise ValueError(
                "`comparison_result` must contain a 'comparison_table' DataFrame."
            )
        table.to_csv(resolved_path, index=False)

    logger.info("Saved cost-benefit analysis report to '%s'.", resolved_path)
    return resolved_path


def format_cost_summary(comparison_result: Dict[str, Any]) -> str:
    """Format a human-readable summary of baseline vs. optimized cost-benefit results."""
    lines: List[str] = ["=== Cost-Benefit Analysis Summary ==="]

    if "metrics" in comparison_result:
        m = comparison_result["metrics"]
        lines.extend(
            [
                f"Baseline Strategy               : {m['baseline_strategy']}",
                f"Baseline Total Distance         : {m['baseline_distance_km']:.4f} km",
                f"Optimized Total Distance        : {m['optimized_distance_km']:.4f} km",
                f"Distance Reduction              : {m['distance_reduction_km']:.4f} km "
                f"({m['distance_reduction_pct']:.2f}%)",
                f"Baseline Vehicles Used          : {m['baseline_vehicles_used']}",
                f"Optimized Vehicles Used         : {m['optimized_vehicles_used']}",
                f"Vehicle Reduction               : {m['vehicle_reduction']}",
                f"Baseline Avg Dist / Vehicle     : {m['baseline_avg_distance_per_vehicle_km']:.4f} km",
                f"Optimized Avg Dist / Vehicle    : {m['optimized_avg_distance_per_vehicle_km']:.4f} km",
                f"Estimated Time Savings          : {m['estimated_time_savings_min']:.2f} min",
                f"Estimated Operating Cost Savings: {m['estimated_cost_savings']:.2f}",
            ]
        )
    elif "pairwise" in comparison_result:
        for name, sub_comp in comparison_result["pairwise"].items():
            m = sub_comp["metrics"]
            lines.append(
                f"- vs {name:<10s}: "
                f"{m['baseline_distance_km']:.4f} km -> {m['optimized_distance_km']:.4f} km "
                f"(saved {m['distance_reduction_km']:.4f} km / {m['distance_reduction_pct']:.2f}%), "
                f"vehicles {m['baseline_vehicles_used']} -> {m['optimized_vehicles_used']} "
                f"(reduction: {m['vehicle_reduction']})"
            )

    table = comparison_result.get("comparison_table")
    if isinstance(table, pd.DataFrame):
        lines.append("\nComparison Table:")
        lines.append(table.to_string(index=False))

    return "\n".join(lines)


def print_cost_summary(comparison_result: Dict[str, Any]) -> None:
    """Print the formatted cost-benefit analysis summary to stdout."""
    print(format_cost_summary(comparison_result))


if __name__ == "__main__":
    from optimization_engine.baseline import run_all_baselines
    from optimization_engine.data_processor import (
        load_and_validate_orders,
        load_depot_location,
        load_fleet_parameters,
        prepare_locations_with_depot,
    )
    from optimization_engine.optimizer import solve_cvrp

    orders_df = load_and_validate_orders(
        REPO_ROOT / "optimization_engine" / "data" / "sample_orders.csv",
        drop_invalid=False,
    )
    depot = load_depot_location(orders_df=orders_df)
    fleet = load_fleet_parameters()
    _, demands_arr = prepare_locations_with_depot(orders_df, depot)

    matrix_csv = DEFAULT_OUTPUT_DIR / "distance_matrix_astar.csv"
    if not matrix_csv.exists():
        print("Run `python optimization_engine/distance_matrix.py` first to generate distance matrix CSV.")
    else:
        dist_matrix = pd.read_csv(matrix_csv, index_col="location_id").to_numpy(dtype=float)

        baselines = run_all_baselines(
            orders_df=orders_df,
            distance_matrix=dist_matrix,
            demands=demands_arr,
            vehicle_capacities=fleet["vehicle_capacities"],
            depot_index=0,
            seed=42,
            num_vehicles=fleet["num_vehicles"],
            depot_label=depot["depot_id"],
        )
        optimized = solve_cvrp(
            distance_matrix=dist_matrix,
            demands=demands_arr,
            vehicle_capacities=fleet["vehicle_capacities"],
            order_ids=orders_df["order_id"].tolist(),
            num_vehicles=fleet["num_vehicles"],
            depot_index=0,
            depot_label=depot["depot_id"],
            time_limit_seconds=5.0,
        )

        multi_comp = compare_multiple_baselines(
            baselines=baselines,
            optimized_result=optimized,
            average_speed_kmph=fleet["average_speed_kmph"],
            cost_per_km=fleet["cost_per_km"],
        )
        report_path = save_cost_report(
            multi_comp, DEFAULT_OUTPUT_DIR / "cost_analysis_report.csv"
        )
        print_cost_summary(multi_comp)
        print(f"\nReport saved to: {report_path}")
