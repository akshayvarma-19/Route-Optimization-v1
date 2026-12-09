"""Central execution pipeline for the Last-Mile Delivery Route Optimization System.

Connects all optimization modules in sequence:
    1. Load delivery CSV (`data_processor.load_orders`)
    2. Validate delivery data (`data_processor.validate_orders`)
    3. Load fleet & depot parameters (`data_processor.load_fleet_parameters`)
    4. Download or load cached OSM road graph (`road_network.download_road_network`)
    5. Generate shortest-path distance matrix via Dijkstra or A* (`distance_matrix.build_distance_matrix`)
    6. Run OR-Tools CVRP optimization (`optimizer.solve_cvrp`)
    7. Generate naive baseline (`baseline.run_all_baselines` / `run_naive_baseline`)
    8. Compare baseline and optimized routes (`cost_analysis.compare_multiple_baselines`)
    9. Generate optimized route CSV (`export_optimized_routes_csv`)
   10. Generate Folium interactive map (`map_generator.generate_route_map`)
   11. Save all artifacts in `optimization_engine/outputs/`

Supports execution from either the repository root (`python optimization_engine/main.py`)
or inside `optimization_engine/` (`python main.py`).
"""

import argparse
import logging
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Union

import pandas as pd

# Ensure repository root is importable when invoked as `python main.py` or `python optimization_engine/main.py`.
if __package__ in (None, ""):
    _repo_root = str(Path(__file__).resolve().parent.parent)
    if _repo_root not in sys.path:
        sys.path.insert(0, _repo_root)

from optimization_engine.env_config import get_env_float, get_env_int, get_env_str
from optimization_engine.baseline import run_all_baselines, run_naive_baseline
from optimization_engine.cost_analysis import (
    compare_multiple_baselines,
    compare_routes,
    print_cost_summary,
    save_cost_report,
)
from optimization_engine.data_processor import (
    DataValidationError,
    load_depot_location,
    load_fleet_parameters,
    load_orders,
    prepare_locations_with_depot,
    validate_orders,
)
from optimization_engine.dijkstra import UnreachableNodeError
from optimization_engine.distance_matrix import build_distance_matrix
from optimization_engine.map_generator import generate_route_map
from optimization_engine.optimizer import InfeasibleRoutingError, solve_cvrp
from optimization_engine.road_network import (
    RoadNetworkError,
    build_road_graph,
    compute_bounding_box,
    download_road_network,
    get_graph_summary,
)

# Repository-root-resolved paths & defaults from combined `.env`.
REPO_ROOT: Path = Path(__file__).resolve().parent.parent
ENGINE_DIR: Path = REPO_ROOT / "optimization_engine"
_orders_rel = get_env_str("OPT_ORDERS_PATH", "optimization_engine/data/sample_orders.csv")
_output_rel = get_env_str("OPT_OUTPUT_DIR", "optimization_engine/outputs")
DEFAULT_ORDERS_PATH: Path = Path(_orders_rel) if Path(_orders_rel).is_absolute() else (REPO_ROOT / _orders_rel)
DEFAULT_OUTPUT_DIR: Path = Path(_output_rel) if Path(_output_rel).is_absolute() else (REPO_ROOT / _output_rel)

# Configurable algorithm selection: "astar" or "dijkstra".
DEFAULT_ALGORITHM: str = get_env_str("OPT_ALGORITHM", "astar")
# Default geographical buffer (~1.6 km per side) added around depot + delivery stops.
DEFAULT_BBOX_BUFFER_DEG: float = 0.015

# Default fleet configuration for Capacitated Vehicle Routing (CVRP).
_cap = get_env_int("OPT_DEFAULT_VEHICLE_CAPACITY", 100)
FLEET_CONFIG: Dict[str, Any] = {
    "num_vehicles": 4,
    "vehicle_capacity": _cap,
    "vehicle_capacities": [_cap, _cap, _cap, _cap],
    "average_speed_kmph": get_env_float("OPT_AVERAGE_SPEED_KMPH", 28.0),
    "cost_per_km": get_env_float("OPT_COST_PER_KM", 12.0),
    "depot_index": 0,
}


def export_optimized_routes_csv(
    optimization_result: Dict[str, Any],
    orders_df: pd.DataFrame,
    depot_config: Dict[str, Any],
    output_csv_path: Path,
) -> Path:
    """Export ordered per-vehicle stop assignments from OR-Tools to a CSV file."""
    orders_by_id = orders_df.set_index("order_id").to_dict(orient="index")
    depot_id = str(depot_config.get("depot_id", "DEPOT"))
    rows: List[Dict[str, Any]] = []

    for route in optimization_result.get("vehicle_routes", []):
        if not route.get("used", False):
            continue

        veh_id = route["vehicle_id"]
        veh_load = route["load"]
        veh_cap = route["capacity"]
        veh_dist = route["distance_km"]
        route_seq = " -> ".join(route.get("route_labels", []))

        for stop_num, order_id in enumerate(route.get("order_ids", []), start=1):
            order_meta = orders_by_id.get(order_id, {})
            rows.append(
                {
                    "vehicle_id": veh_id,
                    "stop_sequence": stop_num,
                    "order_id": order_id,
                    "latitude": order_meta.get("latitude"),
                    "longitude": order_meta.get("longitude"),
                    "package_demand": order_meta.get("package_demand"),
                    "delivery_priority": order_meta.get("delivery_priority"),
                    "vehicle_load": veh_load,
                    "vehicle_capacity": veh_cap,
                    "vehicle_distance_km": veh_dist,
                    "depot_id": depot_id,
                    "full_route_sequence": route_seq,
                }
            )

    output_csv_path.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(rows).to_csv(output_csv_path, index=False)
    return output_csv_path


def _print_optimized_routes(optimization_result: Dict[str, Any]) -> None:
    """Print readable per-vehicle optimized route summaries to the console."""
    print(
        f"    Status       : {optimization_result['status']} "
        f"(solve_time={optimization_result['solve_time_s']:.3f}s)"
    )
    print(
        f"    Total Fleet  : {optimization_result['total_distance_km']:.4f} km | "
        f"Vehicles Used: {optimization_result['vehicles_used']}/"
        f"{optimization_result['total_vehicles']} | "
        f"Total Demand: {optimization_result['total_demand']}/"
        f"{optimization_result['total_fleet_capacity']}"
    )
    for route in optimization_result["vehicle_routes"]:
        seq = " -> ".join(route["route_labels"])
        print(
            f"      - {route['vehicle_id']} | "
            f"Load {route['load']:>3d}/{route['capacity']:<3d} | "
            f"Dist {route['distance_km']:>7.4f} km | {seq}"
        )


def run_pipeline(
    orders_csv_path: Union[str, Path] = DEFAULT_ORDERS_PATH,
    output_dir: Union[str, Path] = DEFAULT_OUTPUT_DIR,
    algorithm: str = DEFAULT_ALGORITHM,
    baseline_strategy: str = "both",
    random_seed: int = 42,
    time_limit_seconds: float = 5.0,
    depot_config: Optional[Dict[str, Any]] = None,
    depot_config_path: Optional[Union[str, Path]] = None,
    fleet_config: Optional[Dict[str, Any]] = None,
    fleet_config_path: Optional[Union[str, Path]] = None,
    region_config: Optional[Dict[str, Any]] = None,
    buffer_deg: float = DEFAULT_BBOX_BUFFER_DEG,
    buffer_km: Optional[float] = None,
    force_refresh_graph: bool = False,
) -> Dict[str, Any]:
    """Execute the full end-to-end India-wide route optimization pipeline."""
    resolved_orders_path = Path(orders_csv_path)
    if not resolved_orders_path.is_absolute():
        resolved_orders_path = REPO_ROOT / resolved_orders_path

    resolved_output_dir = Path(output_dir)
    if not resolved_output_dir.is_absolute():
        resolved_output_dir = REPO_ROOT / resolved_output_dir
    resolved_output_dir.mkdir(parents=True, exist_ok=True)

    selected_algo = algorithm.strip().lower()
    if selected_algo not in ("dijkstra", "astar"):
        raise ValueError(
            f"Unsupported algorithm '{algorithm}'. Choose 'dijkstra' or 'astar'."
        )

    print("=" * 72)
    print("Last-Mile Delivery Route Optimization Engine")
    print("=" * 72)

    # 1. Load delivery CSV.
    print(f"[1/11] Loading delivery orders CSV: {resolved_orders_path}")
    raw_orders_df = load_orders(resolved_orders_path)
    print(f"       Raw records loaded: {len(raw_orders_df)}")

    # 2. Validate delivery data.
    print("[2/11] Validating delivery orders...")
    orders_df = validate_orders(raw_orders_df, drop_invalid=True)
    print(
        f"       Valid orders: {len(orders_df)} | "
        f"Total package demand: {int(orders_df['package_demand'].sum())}"
    )

    # 3. Load fleet and depot parameters (depot kept separate from orders).
    # If no depot is explicitly provided, derive a central depot at the order centroid.
    print("[3/11] Loading depot and fleet parameters...")
    depot = load_depot_location(
        depot_config=depot_config,
        config_path=depot_config_path,
        orders_df=orders_df,
    )
    fleet = load_fleet_parameters(
        fleet_config=fleet_config or (None if fleet_config_path else FLEET_CONFIG),
        config_path=fleet_config_path,
    )
    depot_index = int((fleet_config or FLEET_CONFIG).get("depot_index", 0))
    coords_with_depot, demands_with_depot = prepare_locations_with_depot(orders_df, depot)
    print(
        f"       Depot: {depot['depot_id']} ({depot['latitude']}, {depot['longitude']}) | "
        f"Fleet: {fleet['num_vehicles']} vehicles, "
        f"capacities={fleet['vehicle_capacities']}"
    )

    # 4. Dynamically determine road-network area from depot + delivery stops and load/cache OSM graph.
    print("[4/11] Loading OpenStreetMap driving road network...")
    if region_config is not None:
        road_graph = download_road_network(
            place_name=region_config.get("place_name"),
            bbox=region_config.get("bbox"),
            center_point=region_config.get("center_point"),
            dist_meters=float(region_config.get("dist_meters", 2500.0)),
            network_type=str(region_config.get("network_type", "drive")),
            force_refresh=force_refresh_graph,
        )
    else:
        dynamic_bbox = compute_bounding_box(
            coords_with_depot,
            buffer_deg=buffer_deg,
            buffer_km=buffer_km,
            enforce_india_bounds=True,
        )
        print(f"       Dynamic India-validated bbox (W, S, E, N): {dynamic_bbox}")
        road_graph = build_road_graph(
            locations=coords_with_depot,
            buffer_deg=buffer_deg,
            buffer_km=buffer_km,
            force_refresh=force_refresh_graph,
            enforce_india_bounds=True,
        )
    graph_stats = get_graph_summary(road_graph)
    print(
        f"       Graph ready: {graph_stats['num_nodes']} nodes, "
        f"{graph_stats['num_edges']} directed edges "
        f"({graph_stats['total_road_length_km']} km)"
    )

    # 5. Generate shortest-path distance matrix using selected algorithm (Dijkstra or A*).
    print(f"[5/11] Computing road-network distance matrix ({selected_algo.upper()})...")
    matrix_result = build_distance_matrix(
        orders_df=orders_df,
        depot_config=depot,
        graph_or_network=road_graph,
        algorithm=selected_algo,
        output_dir=resolved_output_dir,
        save_outputs=True,
        raise_on_unreachable=False,
    )
    dist_matrix_km = matrix_result["distance_matrix_km"]
    m_stats = matrix_result["stats"]
    print(
        f"       Matrix {dist_matrix_km.shape[0]}x{dist_matrix_km.shape[1]} km built in "
        f"{m_stats['total_execution_time_ms']:.2f} ms "
        f"(queries={m_stats['queries_executed']}, "
        f"explored={m_stats['total_explored_nodes']})"
    )

    # 6. Run OR-Tools CVRP optimization.
    print("[6/11] Solving Capacitated VRP with Google OR-Tools...")
    optimized_result = solve_cvrp(
        distance_matrix=dist_matrix_km,
        demands=demands_with_depot,
        vehicle_capacities=fleet["vehicle_capacities"],
        order_ids=orders_df["order_id"].tolist(),
        num_vehicles=fleet["num_vehicles"],
        depot_index=depot_index,
        depot_label=depot["depot_id"],
        time_limit_seconds=time_limit_seconds,
        raise_if_infeasible=True,
    )
    _print_optimized_routes(optimized_result)

    # 7. Generate naive baseline.
    print(f"[7/11] Running naive baseline strategy ({baseline_strategy})...")
    norm_baseline = baseline_strategy.strip().lower()
    if norm_baseline == "both":
        baselines = run_all_baselines(
            orders_df=orders_df,
            distance_matrix=dist_matrix_km,
            demands=demands_with_depot,
            vehicle_capacities=fleet["vehicle_capacities"],
            depot_index=depot_index,
            seed=random_seed,
            num_vehicles=fleet["num_vehicles"],
            depot_label=depot["depot_id"],
        )
        for name, b_res in baselines.items():
            print(
                f"       Baseline ({name}): {b_res['total_distance_km']:.4f} km | "
                f"Vehicles: {b_res['vehicles_used']}/{b_res['total_vehicles']}"
            )
    else:
        single_base = run_naive_baseline(
            orders_df=orders_df,
            distance_matrix=dist_matrix_km,
            demands=demands_with_depot,
            vehicle_capacities=fleet["vehicle_capacities"],
            depot_index=depot_index,
            strategy=norm_baseline,
            seed=random_seed,
            num_vehicles=fleet["num_vehicles"],
            depot_label=depot["depot_id"],
        )
        baselines = {norm_baseline: single_base}
        print(
            f"       Baseline ({norm_baseline}): {single_base['total_distance_km']:.4f} km | "
            f"Vehicles: {single_base['vehicles_used']}/{single_base['total_vehicles']}"
        )

    # 8. Compare baseline and optimized routes.
    print("[8/11] Performing cost-benefit analysis...")
    if len(baselines) > 1:
        cost_comparison = compare_multiple_baselines(
            baselines=baselines,
            optimized_result=optimized_result,
            average_speed_kmph=fleet["average_speed_kmph"],
            cost_per_km=fleet["cost_per_km"],
        )
    else:
        only_name, only_base = next(iter(baselines.items()))
        cost_comparison = compare_routes(
            baseline_result=only_base,
            optimized_result=optimized_result,
            average_speed_kmph=fleet["average_speed_kmph"],
            cost_per_km=fleet["cost_per_km"],
            baseline_label=only_name,
        )
    cost_csv_path = save_cost_report(
        cost_comparison, resolved_output_dir / "cost_analysis_report.csv"
    )
    print_cost_summary(cost_comparison)

    # 9. Generate optimized route CSV.
    print("[9/11] Exporting optimized routes CSV...")
    routes_csv_path = export_optimized_routes_csv(
        optimization_result=optimized_result,
        orders_df=orders_df,
        depot_config=depot,
        output_csv_path=resolved_output_dir / "optimized_routes.csv",
    )
    print(f"       Saved optimized routes CSV: {routes_csv_path}")

    # 10. Generate Folium interactive map.
    print("[10/11] Generating interactive Folium road-network map...")
    map_html_path = generate_route_map(
        orders_df=orders_df,
        depot_config=depot,
        optimization_result=optimized_result,
        output_html_path=resolved_output_dir / "optimized_routes_map.html",
        graph_or_network=road_graph,
        path_algorithm=selected_algo,
    )
    print(f"       Saved interactive map HTML: {map_html_path}")

    # 11. Summarize all saved outputs in outputs/.
    output_files = {
        "distance_matrix_csv": matrix_result["csv_path"],
        "distance_matrix_stats_json": matrix_result["stats_path"],
        "cost_analysis_csv": cost_csv_path,
        "optimized_routes_csv": routes_csv_path,
        "optimized_routes_map_html": map_html_path,
    }
    print("[11/11] Pipeline complete. All outputs saved to:")
    for label, path in output_files.items():
        print(f"       - {label}: {path}")
    print("=" * 72)

    return {
        "orders_df": orders_df,
        "depot": depot,
        "fleet": fleet,
        "distance_matrix_result": matrix_result,
        "optimized_result": optimized_result,
        "baselines": baselines,
        "cost_comparison": cost_comparison,
        "output_files": output_files,
    }


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    """Parse CLI arguments for configurable algorithm and execution options."""
    parser = argparse.ArgumentParser(
        description="Run the Last-Mile Delivery Route Optimization Engine."
    )
    parser.add_argument(
        "--algorithm",
        choices=("dijkstra", "astar"),
        default=DEFAULT_ALGORITHM,
        help="Shortest-path algorithm for distance matrix & map tracing (default: astar).",
    )
    parser.add_argument(
        "--orders",
        type=Path,
        default=DEFAULT_ORDERS_PATH,
        help="Path to delivery orders CSV file.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=DEFAULT_OUTPUT_DIR,
        help="Directory where generated CSV, JSON, and HTML outputs are saved.",
    )
    parser.add_argument(
        "--baseline",
        choices=("sequential", "random", "both"),
        default="both",
        help="Naive baseline strategy to compare against OR-Tools (default: both).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=42,
        help="Fixed random seed for the random-order baseline (default: 42).",
    )
    parser.add_argument(
        "--time-limit",
        type=float,
        default=get_env_float("OPT_TIME_LIMIT_SEC", 5.0),
        help="OR-Tools solver time limit in seconds (default from OPT_TIME_LIMIT_SEC or 5.0).",
    )
    parser.add_argument(
        "--depot-lat",
        type=float,
        default=None,
        help="Optional depot latitude within India [6.5, 35.7].",
    )
    parser.add_argument(
        "--depot-lon",
        type=float,
        default=None,
        help="Optional depot longitude within India [68.1, 97.4].",
    )
    parser.add_argument(
        "--depot-config",
        type=Path,
        default=None,
        help="Optional JSON file containing depot coordinates.",
    )
    parser.add_argument(
        "--fleet-config",
        type=Path,
        default=None,
        help="Optional JSON file containing fleet parameters.",
    )
    parser.add_argument(
        "--buffer-deg",
        type=float,
        default=DEFAULT_BBOX_BUFFER_DEG,
        help="Geographical buffer (degrees) around delivery area for OSM download.",
    )
    parser.add_argument(
        "--buffer-km",
        type=float,
        default=None,
        help="Optional geographical buffer in kilometers (overrides --buffer-deg).",
    )
    parser.add_argument(
        "--force-refresh-graph",
        action="store_true",
        help="Re-download the OSM road network instead of using the local GraphML cache.",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="Enable debug logging output.",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    """CLI entry point with graceful error handling."""
    args = parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.WARNING,
        format="%(levelname)s: %(message)s",
    )

    try:
        explicit_depot = None
        if args.depot_lat is not None or args.depot_lon is not None:
            if args.depot_lat is None or args.depot_lon is None:
                raise ValueError("Provide both --depot-lat and --depot-lon together.")
            explicit_depot = {
                "depot_id": "DEPOT-01",
                "name": "Configured Depot",
                "latitude": args.depot_lat,
                "longitude": args.depot_lon,
            }

        run_pipeline(
            orders_csv_path=args.orders,
            output_dir=args.output_dir,
            algorithm=args.algorithm,
            baseline_strategy=args.baseline,
            random_seed=args.seed,
            time_limit_seconds=args.time_limit,
            depot_config=explicit_depot,
            depot_config_path=args.depot_config,
            fleet_config_path=args.fleet_config,
            buffer_deg=args.buffer_deg,
            buffer_km=args.buffer_km,
            force_refresh_graph=args.force_refresh_graph,
        )
        return 0
    except (
        FileNotFoundError,
        DataValidationError,
        RoadNetworkError,
        UnreachableNodeError,
        InfeasibleRoutingError,
        ValueError,
    ) as exc:
        print(f"\n[ERROR] Route optimization pipeline failed: {exc}", file=sys.stderr)
        return 1
    except Exception as exc:
        print(f"\n[UNEXPECTED ERROR] {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
