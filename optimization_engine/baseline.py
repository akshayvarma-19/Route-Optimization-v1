"""Naive delivery routing baselines for benchmarking OR-Tools CVRP optimization.

Provides two simple, transparent baseline strategies that do NOT optimize distances
and do NOT use OR-Tools:
    1. Sequential-order baseline: assigns delivery orders in CSV / index order.
    2. Random-order baseline: shuffles delivery order using a fixed random seed.

Both baselines respect per-vehicle capacity limits, assign every delivery exactly
once, start and finish every vehicle at the depot, and return route structures
matching `optimizer.solve_cvrp` for direct cost-benefit comparison.
"""

import logging
import math
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Union

import numpy as np
import pandas as pd

if __package__ in (None, ""):
    _repo_root = str(Path(__file__).resolve().parent.parent)
    if _repo_root not in sys.path:
        sys.path.insert(0, _repo_root)

logger = logging.getLogger(__name__)


def _normalize_inputs(
    distance_matrix: np.ndarray,
    demands: Union[np.ndarray, Sequence[int]],
    vehicle_capacities: Union[int, Sequence[int]],
    order_ids: Optional[Sequence[str]],
    orders_df: Optional[pd.DataFrame],
    num_vehicles: Optional[int],
    depot_index: int,
    depot_label: str,
) -> tuple[np.ndarray, np.ndarray, List[int], List[str]]:
    """Validate and align distance matrix, demands, capacities, and location labels."""
    dist_km = np.asarray(distance_matrix, dtype=np.float64)
    if dist_km.ndim != 2 or dist_km.shape[0] != dist_km.shape[1] or dist_km.shape[0] < 2:
        raise ValueError(
            f"`distance_matrix` must be a square (N, N) array with N >= 2, got {dist_km.shape}."
        )

    num_locations = dist_km.shape[0]
    if not (0 <= depot_index < num_locations):
        raise ValueError(
            f"`depot_index` ({depot_index}) must be in [0, {num_locations - 1}]."
        )
    if np.any(dist_km < 0):
        raise ValueError("`distance_matrix` cannot contain negative distances.")

    demand_arr = np.asarray(demands, dtype=np.int64)
    if demand_arr.ndim != 1:
        raise ValueError(f"`demands` must be 1D, got shape {demand_arr.shape}.")
    if len(demand_arr) == num_locations - 1:
        demand_arr = np.insert(demand_arr, depot_index, 0)
    elif len(demand_arr) != num_locations:
        raise ValueError(
            f"`demands` length ({len(demand_arr)}) must match N ({num_locations}) "
            f"or N - 1 ({num_locations - 1})."
        )
    if np.any(demand_arr < 0) or demand_arr[depot_index] != 0:
        raise ValueError("Demands must be non-negative with depot demand equal to 0.")

    if isinstance(vehicle_capacities, (int, np.integer)):
        if num_vehicles is None or num_vehicles <= 0:
            raise ValueError("`num_vehicles` must be > 0 for scalar vehicle capacity.")
        caps = [int(vehicle_capacities)] * int(num_vehicles)
    else:
        caps = [int(c) for c in vehicle_capacities]
        if not caps:
            raise ValueError("`vehicle_capacities` cannot be empty.")
        if num_vehicles is not None and len(caps) != int(num_vehicles):
            raise ValueError(
                f"`num_vehicles` ({num_vehicles}) does not match `vehicle_capacities` ({len(caps)})."
            )
    if any(c <= 0 for c in caps):
        raise ValueError(f"All vehicle capacities must be positive, got {caps}.")

    if order_ids is None and orders_df is not None and "order_id" in orders_df.columns:
        order_ids = orders_df["order_id"].tolist()

    if order_ids is None:
        labels = [
            depot_label if i == depot_index else f"ORD-{i:03d}"
            for i in range(num_locations)
        ]
    else:
        raw_ids = [str(oid) for oid in order_ids]
        if len(raw_ids) == num_locations - 1:
            labels = list(raw_ids)
            labels.insert(depot_index, depot_label)
        elif len(raw_ids) == num_locations:
            labels = raw_ids
        else:
            raise ValueError(
                f"`order_ids` length ({len(raw_ids)}) must match N ({num_locations}) "
                f"or N - 1 ({num_locations - 1})."
            )

    return dist_km, demand_arr, caps, labels


def _assign_orders_greedily_in_sequence(
    ordered_stop_indices: List[int],
    dist_km: np.ndarray,
    demand_arr: np.ndarray,
    capacities: List[int],
    labels: List[str],
    depot_index: int,
    strategy_name: str,
    seed: Optional[int] = None,
) -> Dict[str, Any]:
    """Pack an ordered list of delivery stop indices sequentially onto vehicles.

    Assigns each stop in `ordered_stop_indices` to the current active vehicle
    until adding the next stop would exceed its capacity, then advances to the
    next vehicle (falling back to any earlier vehicle with spare capacity when
    heterogeneous capacities leave earlier slack).
    """
    fleet_size = len(capacities)
    total_demand = int(np.sum(demand_arr))
    total_capacity = int(sum(capacities))

    def _infeasible(reason: str) -> Dict[str, Any]:
        logger.warning("Baseline (%s) infeasible: %s", strategy_name, reason)
        return {
            "strategy": strategy_name,
            "seed": seed,
            "feasible": False,
            "status": "INFEASIBLE",
            "reason": reason,
            "vehicle_routes": [],
            "distance_per_vehicle_km": [],
            "total_distance_km": None,
            "total_demand": total_demand,
            "total_fleet_capacity": total_capacity,
            "vehicles_used": 0,
            "total_vehicles": fleet_size,
        }

    if int(np.max(demand_arr)) > max(capacities):
        return _infeasible(
            f"Largest order demand ({int(np.max(demand_arr))}) exceeds maximum "
            f"vehicle capacity ({max(capacities)})."
        )
    if total_demand > total_capacity:
        return _infeasible(
            f"Total delivery demand ({total_demand}) exceeds total fleet capacity ({total_capacity})."
        )

    assigned_stops: List[List[int]] = [[] for _ in range(fleet_size)]
    vehicle_loads: List[int] = [0] * fleet_size
    active_vehicle = 0

    for stop_idx in ordered_stop_indices:
        stop_demand = int(demand_arr[stop_idx])
        placed = False

        # Try current active vehicle first, then subsequent vehicles, then earlier slack.
        search_order = list(range(active_vehicle, fleet_size)) + list(range(0, active_vehicle))
        for veh_idx in search_order:
            if vehicle_loads[veh_idx] + stop_demand <= capacities[veh_idx]:
                assigned_stops[veh_idx].append(stop_idx)
                vehicle_loads[veh_idx] += stop_demand
                if veh_idx >= active_vehicle:
                    active_vehicle = veh_idx
                placed = True
                break

        if not placed:
            return _infeasible(
                f"Order {labels[stop_idx]} (demand={stop_demand}) could not fit into "
                f"any remaining vehicle capacity under {strategy_name} order."
            )

    # Compute per-vehicle route sequences and distances using the exact distance matrix.
    vehicle_routes: List[Dict[str, Any]] = []
    distance_per_vehicle_km: List[float] = []

    for veh_idx in range(fleet_size):
        stops = assigned_stops[veh_idx]
        route_indices = [depot_index] + stops + [depot_index]
        route_distance_km = 0.0

        for u, v in zip(route_indices[:-1], route_indices[1:]):
            leg_km = float(dist_km[u, v])
            if not math.isfinite(leg_km):
                return _infeasible(
                    f"Unreachable leg {labels[u]} -> {labels[v]} on road network."
                )
            route_distance_km += leg_km

        cap = capacities[veh_idx]
        load = vehicle_loads[veh_idx]
        is_used = len(stops) > 0

        vehicle_routes.append(
            {
                "vehicle_id": f"VEH-{veh_idx + 1}",
                "vehicle_index": veh_idx,
                "used": is_used,
                "capacity": cap,
                "load": load,
                "utilization_pct": round((load / cap) * 100.0, 2) if cap > 0 else 0.0,
                "num_stops": len(stops),
                "stop_indices": stops,
                "route_indices": route_indices,
                "order_ids": [labels[idx] for idx in stops],
                "route_labels": [labels[idx] for idx in route_indices],
                "distance_km": round(route_distance_km, 4),
            }
        )
        distance_per_vehicle_km.append(round(route_distance_km, 4))

    vehicles_used = sum(1 for r in vehicle_routes if r["used"])
    total_distance_km = round(sum(r["distance_km"] for r in vehicle_routes), 4)

    return {
        "strategy": strategy_name,
        "seed": seed,
        "feasible": True,
        "status": "BASELINE_FEASIBLE",
        "reason": None,
        "vehicle_routes": vehicle_routes,
        "distance_per_vehicle_km": distance_per_vehicle_km,
        "total_distance_km": total_distance_km,
        "total_demand": total_demand,
        "total_fleet_capacity": total_capacity,
        "vehicles_used": vehicles_used,
        "total_vehicles": fleet_size,
    }


def sequential_baseline(
    distance_matrix: np.ndarray,
    demands: Union[np.ndarray, Sequence[int]],
    vehicle_capacities: Union[int, Sequence[int]],
    order_ids: Optional[Sequence[str]] = None,
    orders_df: Optional[pd.DataFrame] = None,
    num_vehicles: Optional[int] = None,
    depot_index: int = 0,
    depot_label: str = "DEPOT",
) -> Dict[str, Any]:
    """Assign deliveries in their original CSV / index order respecting capacity."""
    dist_km, demand_arr, caps, labels = _normalize_inputs(
        distance_matrix=distance_matrix,
        demands=demands,
        vehicle_capacities=vehicle_capacities,
        order_ids=order_ids,
        orders_df=orders_df,
        num_vehicles=num_vehicles,
        depot_index=depot_index,
        depot_label=depot_label,
    )
    sequential_stops = [i for i in range(dist_km.shape[0]) if i != depot_index]
    return _assign_orders_greedily_in_sequence(
        ordered_stop_indices=sequential_stops,
        dist_km=dist_km,
        demand_arr=demand_arr,
        capacities=caps,
        labels=labels,
        depot_index=depot_index,
        strategy_name="sequential",
        seed=None,
    )


def random_baseline(
    distance_matrix: np.ndarray,
    demands: Union[np.ndarray, Sequence[int]],
    vehicle_capacities: Union[int, Sequence[int]],
    order_ids: Optional[Sequence[str]] = None,
    orders_df: Optional[pd.DataFrame] = None,
    num_vehicles: Optional[int] = None,
    depot_index: int = 0,
    depot_label: str = "DEPOT",
    seed: int = 42,
) -> Dict[str, Any]:
    """Assign deliveries in a reproducible shuffled order using a fixed random seed."""
    dist_km, demand_arr, caps, labels = _normalize_inputs(
        distance_matrix=distance_matrix,
        demands=demands,
        vehicle_capacities=vehicle_capacities,
        order_ids=order_ids,
        orders_df=orders_df,
        num_vehicles=num_vehicles,
        depot_index=depot_index,
        depot_label=depot_label,
    )
    delivery_stops = [i for i in range(dist_km.shape[0]) if i != depot_index]
    rng = np.random.default_rng(seed)
    shuffled_stops = [int(i) for i in rng.permutation(delivery_stops)]

    return _assign_orders_greedily_in_sequence(
        ordered_stop_indices=shuffled_stops,
        dist_km=dist_km,
        demand_arr=demand_arr,
        capacities=caps,
        labels=labels,
        depot_index=depot_index,
        strategy_name="random",
        seed=seed,
    )


def run_naive_baseline(
    orders_df: Optional[pd.DataFrame],
    distance_matrix: np.ndarray,
    demands: Union[np.ndarray, Sequence[int]],
    vehicle_capacities: Union[int, Sequence[int]],
    depot_index: int = 0,
    strategy: str = "sequential",
    seed: int = 42,
    order_ids: Optional[Sequence[str]] = None,
    num_vehicles: Optional[int] = None,
    depot_label: str = "DEPOT",
) -> Dict[str, Any]:
    """Run either the `'sequential'` or `'random'` naive routing baseline."""
    normalized = strategy.strip().lower()
    if normalized == "sequential":
        return sequential_baseline(
            distance_matrix=distance_matrix,
            demands=demands,
            vehicle_capacities=vehicle_capacities,
            order_ids=order_ids,
            orders_df=orders_df,
            num_vehicles=num_vehicles,
            depot_index=depot_index,
            depot_label=depot_label,
        )
    if normalized == "random":
        return random_baseline(
            distance_matrix=distance_matrix,
            demands=demands,
            vehicle_capacities=vehicle_capacities,
            order_ids=order_ids,
            orders_df=orders_df,
            num_vehicles=num_vehicles,
            depot_index=depot_index,
            depot_label=depot_label,
            seed=seed,
        )
    raise ValueError(
        f"Unknown baseline strategy '{strategy}'. Expected 'sequential' or 'random'."
    )


def run_all_baselines(
    orders_df: Optional[pd.DataFrame],
    distance_matrix: np.ndarray,
    demands: Union[np.ndarray, Sequence[int]],
    vehicle_capacities: Union[int, Sequence[int]],
    depot_index: int = 0,
    seed: int = 42,
    order_ids: Optional[Sequence[str]] = None,
    num_vehicles: Optional[int] = None,
    depot_label: str = "DEPOT",
) -> Dict[str, Dict[str, Any]]:
    """Run both sequential and fixed-seed random baselines for comparison."""
    return {
        "sequential": sequential_baseline(
            distance_matrix=distance_matrix,
            demands=demands,
            vehicle_capacities=vehicle_capacities,
            order_ids=order_ids,
            orders_df=orders_df,
            num_vehicles=num_vehicles,
            depot_index=depot_index,
            depot_label=depot_label,
        ),
        "random": random_baseline(
            distance_matrix=distance_matrix,
            demands=demands,
            vehicle_capacities=vehicle_capacities,
            order_ids=order_ids,
            orders_df=orders_df,
            num_vehicles=num_vehicles,
            depot_index=depot_index,
            depot_label=depot_label,
            seed=seed,
        ),
    }


if __name__ == "__main__":
    from optimization_engine.data_processor import (
        load_and_validate_orders,
        load_depot_location,
        load_fleet_parameters,
        prepare_locations_with_depot,
    )

    repo_root = Path(__file__).resolve().parent.parent
    orders = load_and_validate_orders(
        repo_root / "optimization_engine" / "data" / "sample_orders.csv",
        drop_invalid=False,
    )
    depot = load_depot_location(orders_df=orders)
    fleet = load_fleet_parameters()
    _, demands_arr = prepare_locations_with_depot(orders, depot)

    matrix_csv = repo_root / "optimization_engine" / "outputs" / "distance_matrix_astar.csv"
    if not matrix_csv.exists():
        print("Run `python optimization_engine/distance_matrix.py` first to generate distance matrix CSV.")
    else:
        dist_df = pd.read_csv(matrix_csv, index_col="location_id")
        baselines = run_all_baselines(
            orders_df=orders,
            distance_matrix=dist_df.to_numpy(dtype=np.float64),
            demands=demands_arr,
            vehicle_capacities=fleet["vehicle_capacities"],
            depot_index=0,
            seed=42,
            num_vehicles=fleet["num_vehicles"],
            depot_label=depot["depot_id"],
        )
        for name, res in baselines.items():
            print(
                f"[{name.upper()}] feasible={res['feasible']}, "
                f"total_distance={res['total_distance_km']} km, "
                f"vehicles_used={res['vehicles_used']}/{res['total_vehicles']}"
            )
            for r in res["vehicle_routes"]:
                print(
                    f"  {r['vehicle_id']} (cap={r['capacity']}, load={r['load']}, "
                    f"dist={r['distance_km']} km): {' -> '.join(r['route_labels'])}"
                )
