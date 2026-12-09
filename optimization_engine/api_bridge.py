"""JSON stdin/stdout bridge connecting the Node.js backend to OR-Tools CVRP and ML ETA."""

import json
import sys
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np

if __package__ in (None, ""):
    _repo_root = str(Path(__file__).resolve().parent.parent)
    if _repo_root not in sys.path:
        sys.path.insert(0, _repo_root)

from optimization_engine.env_config import REPO_ROOT, get_env_bool, get_env_float, get_env_str
from optimization_engine.haversine import pairwise_haversine_matrix
from optimization_engine.optimizer import solve_cvrp


def _load_ml_model() -> Optional[Any]:
    if not get_env_bool("ML_ENABLED", True):
        return None
    rel = get_env_str("ML_MODEL_PATH", "ML/models/random_forest_model.joblib")
    model_path = Path(rel) if Path(rel).is_absolute() else (REPO_ROOT / rel)
    if not model_path.exists():
        return None
    try:
        import joblib

        return joblib.load(model_path)
    except Exception:
        return None


def _predict_minutes(model: Optional[Any], distance_km: float, speed_kmph: float) -> float:
    if distance_km <= 0:
        return 0.0
    if model is not None:
        try:
            import pandas as pd

            pred = model.predict(pd.DataFrame([[distance_km]], columns=["distance_km"]))
            mins = float(pred[0])
            if np.isfinite(mins) and mins > 0:
                return mins
        except Exception:
            pass
    return (distance_km / max(speed_kmph, 1.0)) * 60.0


def run_dispatch(payload: Dict[str, Any]) -> Dict[str, Any]:
    depot = payload["depot"]
    orders: List[Dict[str, Any]] = payload.get("orders") or []
    drivers: List[Dict[str, Any]] = payload.get("drivers") or []
    speed_kmph = float(payload.get("average_speed_kmph") or get_env_float("OPT_AVERAGE_SPEED_KMPH", 28.0))
    time_limit = float(payload.get("time_limit_seconds") or get_env_float("OPT_TIME_LIMIT_SEC", 5.0))

    if not orders or not drivers:
        return {
            "assignments": {},
            "unassigned": [o["id"] for o in orders],
            "routes": {},
            "engine": "ortools",
        }

    # Filter out orders missing coordinates so solver stays valid.
    routable = [o for o in orders if o.get("lat") is not None and o.get("lng") is not None]
    missing_coords = [o["id"] for o in orders if o.get("lat") is None or o.get("lng") is None]
    if not routable:
        return {
            "assignments": {},
            "unassigned": missing_coords,
            "routes": {},
            "engine": "ortools",
        }

    coords = np.array(
        [[float(depot["lat"]), float(depot["lng"])]]
        + [[float(o["lat"]), float(o["lng"])] for o in routable],
        dtype=np.float64,
    )
    # Apply mild 1.25 road-tortuosity factor to great-circle estimates for fast API dispatch.
    dist_matrix = pairwise_haversine_matrix(coords) * 1.25
    demands = [0] + [max(1, int(round(float(o.get("load") or 1)))) for o in routable]
    capacities = [max(1, int(round(float(d.get("room") or 100)))) for d in drivers]
    order_ids = [str(o["id"]) for o in routable]

    result = solve_cvrp(
        distance_matrix=dist_matrix,
        demands=demands,
        vehicle_capacities=capacities,
        order_ids=order_ids,
        num_vehicles=len(drivers),
        depot_index=0,
        depot_label="DEPOT",
        time_limit_seconds=time_limit,
        raise_if_infeasible=False,
    )

    if not result.get("feasible"):
        return {
            "assignments": {},
            "unassigned": [o["id"] for o in orders],
            "routes": {},
            "engine": "ortools",
            "reason": result.get("reason") or "Infeasible CVRP assignment.",
        }

    ml_model = _load_ml_model()
    start_dt = datetime.now().replace(hour=9, minute=0, second=0, microsecond=0)
    assignments: Dict[str, List[str]] = {}
    routes_meta: Dict[str, Dict[str, Any]] = {}
    assigned_ids = set()

    for idx, vr in enumerate(result.get("vehicle_routes", [])):
        if not vr.get("used"):
            continue
        drv = drivers[idx]
        drv_id = str(drv["id"])
        drv_speed = float(drv.get("speed_kmph") or speed_kmph)
        route_indices: List[int] = vr.get("route_indices") or []
        stop_order_ids: List[str] = vr.get("order_ids") or []
        if not stop_order_ids:
            continue

        assignments[drv_id] = stop_order_ids
        assigned_ids.update(stop_order_ids)

        cur_dt = start_dt
        stops_out: List[Dict[str, Any]] = []
        total_mins = 0.0
        for seq_num, pos in enumerate(range(1, len(route_indices) - 1), start=1):
            prev_node = route_indices[pos - 1]
            cur_node = route_indices[pos]
            leg_km = float(dist_matrix[prev_node, cur_node])
            leg_mins = _predict_minutes(ml_model, leg_km, drv_speed) + 6.0  # +6m service stop
            total_mins += leg_mins
            cur_dt = cur_dt + timedelta(minutes=leg_mins)
            stops_out.append(
                {
                    "order_id": stop_order_ids[seq_num - 1],
                    "seq": seq_num,
                    "eta": cur_dt.strftime("%H:%M"),
                    "leg_distance_km": round(leg_km, 3),
                    "leg_minutes": round(leg_mins, 1),
                }
            )

        # Return to depot
        if len(route_indices) >= 2:
            ret_km = float(dist_matrix[route_indices[-2], route_indices[-1]])
            ret_mins = _predict_minutes(ml_model, ret_km, drv_speed)
            total_mins += ret_mins
            cur_dt = cur_dt + timedelta(minutes=ret_mins)

        routes_meta[drv_id] = {
            "distance_km": round(float(vr.get("distance_km") or 0.0), 2),
            "duration_hours": round(total_mins / 60.0, 2),
            "load_kg": int(vr.get("load") or 0),
            "eta_depot": cur_dt.strftime("%H:%M"),
            "stops": stops_out,
        }

    unassigned = [o["id"] for o in orders if o["id"] not in assigned_ids]
    return {
        "assignments": assignments,
        "unassigned": unassigned,
        "routes": routes_meta,
        "engine": "ortools+ml" if ml_model is not None else "ortools",
    }


def main() -> None:
    raw = sys.stdin.read()
    payload = json.loads(raw) if raw.strip() else {}
    out = run_dispatch(payload)
    sys.stdout.write(json.dumps(out))


if __name__ == "__main__":
    main()
