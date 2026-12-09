"""Road-network distance and travel-time matrix generation.

Builds an N x N pairwise road-network distance matrix (in kilometers) covering
the depot (index 0) and all delivery locations (indices 1..N-1) using either
Dijkstra's algorithm or A* search on a directed NetworkX road graph.

Important:
    Distances are computed over actual road-network edges (not Haversine
    straight-line estimates), and redundant shortest-path computations are
    avoided via diagonal skipping, single-source multi-target Dijkstra, and
    directed node-pair memoization.
"""

import csv
import heapq
import json
import logging
import math
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union

import networkx as nx
import numpy as np
import pandas as pd

if __package__ in (None, ""):
    _repo_root = str(Path(__file__).resolve().parent.parent)
    if _repo_root not in sys.path:
        sys.path.insert(0, _repo_root)

from optimization_engine.astar import astar_shortest_path
from optimization_engine.data_processor import (
    load_and_validate_orders,
    load_depot_location,
)
from optimization_engine.dijkstra import (
    NodeId,
    UnreachableNodeError,
    _iter_outgoing_edges,
    _unwrap_graph,
)
from optimization_engine.road_network import (
    DEFAULT_CACHE_DIR,
    RoadNetwork,
    find_nearest_depot_node,
    find_nearest_nodes,
    load_cached_graph,
)

logger = logging.getLogger(__name__)

REPO_ROOT: Path = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT_DIR: Path = REPO_ROOT / "optimization_engine" / "outputs"
SUPPORTED_ALGORITHMS = ("dijkstra", "astar")


def _normalize_algorithm_name(algorithm: str) -> str:
    """Validate and normalize the shortest-path algorithm selector."""
    if not isinstance(algorithm, str):
        raise ValueError(
            f"Algorithm must be a string ('dijkstra' or 'astar'), got {type(algorithm).__name__}."
        )
    normalized = algorithm.strip().lower().replace("-", "").replace("*", "star")
    if normalized in ("dijkstra",):
        return "dijkstra"
    if normalized in ("astar", "a_star"):
        return "astar"
    raise ValueError(
        f"Unsupported road-network algorithm '{algorithm}'. "
        f"Supported options: {', '.join(SUPPORTED_ALGORITHMS)} "
        "(Haversine straight-line distance is not permitted as final road distance)."
    )


def _compute_dijkstra_node_pairs(
    graph: nx.Graph,
    unique_nodes: List[NodeId],
    weight_attr: str = "weight",
) -> Tuple[Dict[Tuple[NodeId, NodeId], float], Dict[str, Any]]:
    """Run one single-source Dijkstra pass per unique snapped node.

    Because single-source Dijkstra settles distances to ALL reachable targets in
    a single traversal, we avoid O(U^2) separate graph searches and terminate
    early as soon as every target node in `unique_nodes` has been settled.
    """
    pair_distances: Dict[Tuple[NodeId, NodeId], float] = {}
    target_set = set(unique_nodes)
    total_explored = 0
    queries_executed = 0

    t_start = time.perf_counter()
    for src in unique_nodes:
        distances: Dict[NodeId, float] = {src: 0.0}
        settled: set[NodeId] = set()
        remaining_targets = set(target_set)
        counter = 0
        pq: List[Tuple[float, int, NodeId]] = [(0.0, counter, src)]

        while pq and remaining_targets:
            current_dist, _, current_node = heapq.heappop(pq)
            if current_node in settled:
                continue

            settled.add(current_node)
            remaining_targets.discard(current_node)
            if not remaining_targets:
                break

            for neighbor, edge_weight_m in _iter_outgoing_edges(graph, current_node, weight_attr):
                if neighbor in settled:
                    continue
                candidate_dist = current_dist + edge_weight_m
                if candidate_dist < distances.get(neighbor, math.inf):
                    distances[neighbor] = candidate_dist
                    counter += 1
                    heapq.heappush(pq, (candidate_dist, counter, neighbor))

        queries_executed += 1
        total_explored += len(settled)
        for dst in unique_nodes:
            pair_distances[(src, dst)] = 0.0 if src == dst else float(distances.get(dst, math.inf))

    elapsed_s = time.perf_counter() - t_start
    return pair_distances, {
        "queries_executed": queries_executed,
        "total_explored_nodes": total_explored,
        "search_execution_time_s": elapsed_s,
    }


def _compute_astar_node_pairs(
    graph: nx.Graph,
    unique_pairs: List[Tuple[NodeId, NodeId]],
    weight_attr: str = "weight",
) -> Tuple[Dict[Tuple[NodeId, NodeId], float], Dict[str, Any]]:
    """Run A* once per unique ordered `(source_node, target_node)` pair."""
    pair_distances: Dict[Tuple[NodeId, NodeId], float] = {}
    total_explored = 0
    queries_executed = 0

    t_start = time.perf_counter()
    for src_node, dst_node in unique_pairs:
        if src_node == dst_node:
            pair_distances[(src_node, dst_node)] = 0.0
            continue

        result = astar_shortest_path(
            graph_or_network=graph,
            source=src_node,
            destination=dst_node,
            weight_attr=weight_attr,
            raise_if_unreachable=False,
        )
        pair_distances[(src_node, dst_node)] = float(result["total_distance_m"])
        total_explored += int(result["explored_nodes"])
        queries_executed += 1

    elapsed_s = time.perf_counter() - t_start
    return pair_distances, {
        "queries_executed": queries_executed,
        "total_explored_nodes": total_explored,
        "search_execution_time_s": elapsed_s,
    }


def save_distance_matrix_csv(
    distance_matrix_km: np.ndarray,
    labels: Sequence[str],
    output_csv_path: Union[str, Path],
) -> Path:
    """Save the labeled N x N kilometer distance matrix to a CSV file."""
    path = Path(output_csv_path)
    path.parent.mkdir(parents=True, exist_ok=True)

    df = pd.DataFrame(distance_matrix_km, index=list(labels), columns=list(labels))
    df.index.name = "location_id"
    df.to_csv(path, float_format="%.6f")
    logger.info("Saved %dx%d distance matrix CSV to '%s'.", len(labels), len(labels), path)
    return path


def save_computation_stats(
    stats: Dict[str, Any],
    output_stats_path: Union[str, Path],
) -> Path:
    """Persist distance-matrix computation statistics as JSON."""
    path = Path(output_stats_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        json.dump(stats, fh, indent=2)
    logger.info("Saved computation statistics to '%s'.", path)
    return path


def build_distance_matrix(
    orders_df: pd.DataFrame,
    depot_config: Dict[str, Any],
    graph_or_network: Union[nx.Graph, RoadNetwork],
    algorithm: str = "astar",
    weight_attr: str = "weight",
    output_dir: Optional[Union[str, Path]] = None,
    save_outputs: bool = True,
    raise_on_unreachable: bool = False,
) -> Dict[str, Any]:
    """Generate an N x N road-network distance matrix (km) for depot + delivery orders.

    Index 0 is always the depot (`depot_config`), and indices 1..N-1 correspond
    to the rows of `orders_df`.

    Args:
        orders_df: Validated delivery orders DataFrame (`order_id`, `latitude`, `longitude`).
        depot_config: Depot configuration dictionary with `latitude`, `longitude`,
            and optional `depot_id`.
        graph_or_network: Directed NetworkX road graph (`nx.DiGraph`) or `RoadNetwork`.
        algorithm: Shortest-path algorithm to use (`"dijkstra"` or `"astar"`).
        weight_attr: Edge attribute storing distance in meters (default `"weight"`).
        output_dir: Directory where CSV matrix and stats JSON are saved (defaults to
            `optimization_engine/outputs/`).
        save_outputs: If True, writes the CSV matrix and stats file to `output_dir`.
        raise_on_unreachable: If True, raises `UnreachableNodeError` when any ordered
            pair of snapped locations has no directed road path.

    Returns:
        Dictionary with:
            - `distance_matrix_km` (`np.ndarray`, shape `(N, N)`): Distances in km.
            - `labels` (`List[str]`): `[depot_id, order_id_1, ...]`.
            - `snapped_nodes` (`List[int]`): Nearest road-network node IDs `[depot_node, ...]`.
            - `unreachable_pairs` (`List[Tuple[str, str]]`): Unreachable `(src, dst)` labels.
            - `stats` (`Dict[str, Any]`): Runtime, explored nodes, cache reuse, distance summary.
            - `csv_path` (`Optional[Path]`): Path to saved CSV matrix (if `save_outputs=True`).
            - `stats_path` (`Optional[Path]`): Path to saved stats JSON (if `save_outputs=True`).
    """
    if orders_df.empty:
        raise ValueError("`orders_df` must contain at least one delivery order.")

    algo = _normalize_algorithm_name(algorithm)
    graph = _unwrap_graph(graph_or_network)
    if graph.number_of_nodes() == 0:
        raise ValueError("Road-network graph is empty.")

    total_start = time.perf_counter()

    # 1. Snap depot coordinate (index 0) and delivery coordinates (indices 1..N-1) separately.
    depot_label = str(depot_config.get("depot_id", "DEPOT"))
    depot_node = int(find_nearest_depot_node(graph, depot_config, return_distance=False))

    order_coords = orders_df[["latitude", "longitude"]].to_numpy(dtype=np.float64)
    order_nodes = find_nearest_nodes(graph, order_coords, return_distances=False)
    assert isinstance(order_nodes, list)

    labels: List[str] = [depot_label] + [str(oid) for oid in orders_df["order_id"].tolist()]
    snapped_nodes: List[NodeId] = [depot_node] + [int(n) for n in order_nodes]

    n_locations = len(snapped_nodes)
    unique_nodes = list(dict.fromkeys(snapped_nodes))

    # Deduplicate directed `(u, v)` node pairs so locations snapped to the same
    # road node or repeated queries never trigger redundant shortest-path searches.
    unique_offdiag_pairs: List[Tuple[NodeId, NodeId]] = list(
        dict.fromkeys(
            (snapped_nodes[i], snapped_nodes[j])
            for i in range(n_locations)
            for j in range(n_locations)
            if i != j and snapped_nodes[i] != snapped_nodes[j]
        )
    )

    if algo == "dijkstra":
        pair_dist_m, search_stats = _compute_dijkstra_node_pairs(
            graph=graph,
            unique_nodes=unique_nodes,
            weight_attr=weight_attr,
        )
    else:
        pair_dist_m, search_stats = _compute_astar_node_pairs(
            graph=graph,
            unique_pairs=unique_offdiag_pairs,
            weight_attr=weight_attr,
        )

    # Assemble N x N matrix in kilometers, ensuring diagonal entries are strictly 0.0.
    matrix_km = np.zeros((n_locations, n_locations), dtype=np.float64)
    unreachable_pairs: List[Tuple[str, str]] = []
    same_snapped_offdiag = 0

    for i in range(n_locations):
        src_node = snapped_nodes[i]
        for j in range(n_locations):
            if i == j:
                matrix_km[i, j] = 0.0
                continue

            dst_node = snapped_nodes[j]
            if src_node == dst_node:
                matrix_km[i, j] = 0.0
                same_snapped_offdiag += 1
                continue

            dist_m = pair_dist_m.get((src_node, dst_node), math.inf)
            if math.isinf(dist_m):
                matrix_km[i, j] = np.inf
                unreachable_pairs.append((labels[i], labels[j]))
            else:
                matrix_km[i, j] = dist_m / 1000.0

    np.fill_diagonal(matrix_km, 0.0)

    if unreachable_pairs:
        preview = ", ".join(f"{s}->{d}" for s, d in unreachable_pairs[:5])
        suffix = "..." if len(unreachable_pairs) > 5 else ""
        msg = (
            f"Detected {len(unreachable_pairs)} unreachable location pair(s) "
            f"using {algo}: {preview}{suffix}"
        )
        if raise_on_unreachable:
            raise UnreachableNodeError(msg)
        logger.warning(msg)

    total_elapsed_s = time.perf_counter() - total_start
    total_offdiag_pairs = n_locations * (n_locations - 1)
    finite_offdiag = matrix_km[~np.eye(n_locations, dtype=bool) & np.isfinite(matrix_km)]

    queries_executed = int(search_stats["queries_executed"])
    total_explored = int(search_stats["total_explored_nodes"])

    stats: Dict[str, Any] = {
        "algorithm": algo,
        "num_locations": n_locations,
        "num_orders": n_locations - 1,
        "unique_snapped_nodes": len(unique_nodes),
        "total_off_diagonal_pairs": total_offdiag_pairs,
        "unique_directed_node_pairs": len(unique_offdiag_pairs),
        "same_snapped_node_pairs_skipped": same_snapped_offdiag,
        "queries_executed": queries_executed,
        "avoided_redundant_queries": max(0, total_offdiag_pairs - queries_executed),
        "reachable_pairs": int(total_offdiag_pairs - len(unreachable_pairs)),
        "unreachable_pairs_count": len(unreachable_pairs),
        "total_explored_nodes": total_explored,
        "avg_explored_nodes_per_query": (
            round(total_explored / queries_executed, 2) if queries_executed > 0 else 0.0
        ),
        "search_execution_time_s": round(float(search_stats["search_execution_time_s"]), 6),
        "search_execution_time_ms": round(
            float(search_stats["search_execution_time_s"]) * 1000.0, 3
        ),
        "total_execution_time_s": round(total_elapsed_s, 6),
        "total_execution_time_ms": round(total_elapsed_s * 1000.0, 3),
        "mean_distance_km": round(float(np.mean(finite_offdiag)), 4)
        if finite_offdiag.size > 0
        else 0.0,
        "max_distance_km": round(float(np.max(finite_offdiag)), 4)
        if finite_offdiag.size > 0
        else 0.0,
    }

    csv_path: Optional[Path] = None
    stats_path: Optional[Path] = None
    if save_outputs:
        resolved_out = Path(output_dir) if output_dir is not None else DEFAULT_OUTPUT_DIR
        csv_path = save_distance_matrix_csv(
            matrix_km, labels, resolved_out / f"distance_matrix_{algo}.csv"
        )
        stats_path = save_computation_stats(
            stats, resolved_out / f"distance_matrix_stats_{algo}.json"
        )

    return {
        "distance_matrix_km": matrix_km,
        "labels": labels,
        "snapped_nodes": snapped_nodes,
        "unreachable_pairs": unreachable_pairs,
        "stats": stats,
        "csv_path": csv_path,
        "stats_path": stats_path,
    }


def compute_distance_matrix(
    coordinates: np.ndarray,
    method: str = "astar",
    network: Optional[Union[nx.Graph, RoadNetwork]] = None,
    labels: Optional[Sequence[str]] = None,
    weight_attr: str = "weight",
    output_dir: Optional[Union[str, Path]] = None,
    save_outputs: bool = False,
    raise_on_unreachable: bool = False,
) -> np.ndarray:
    """Compute an (N, N) kilometer road-network distance matrix from coordinates.

    Index 0 is treated as the depot and indices 1..N-1 as delivery locations.
    """
    if network is None:
        raise ValueError(
            "A road-network graph (`network`) is required; Haversine straight-line "
            "distance cannot substitute for road-network distances."
        )

    coords = np.asarray(coordinates, dtype=np.float64)
    if coords.ndim != 2 or coords.shape[1] != 2 or coords.shape[0] < 2:
        raise ValueError("`coordinates` must be an (N, 2) array with N >= 2 (depot + orders).")

    if labels is not None and len(labels) != coords.shape[0]:
        raise ValueError("Length of `labels` must match `coordinates`.")

    depot_label = str(labels[0]) if labels is not None else "DEPOT"
    order_labels = (
        [str(lbl) for lbl in labels[1:]]
        if labels is not None
        else [f"LOC-{i}" for i in range(1, coords.shape[0])]
    )

    depot_cfg = {
        "depot_id": depot_label,
        "latitude": float(coords[0, 0]),
        "longitude": float(coords[0, 1]),
    }
    orders_df = pd.DataFrame(
        {
            "order_id": order_labels,
            "latitude": coords[1:, 0],
            "longitude": coords[1:, 1],
        }
    )

    result = build_distance_matrix(
        orders_df=orders_df,
        depot_config=depot_cfg,
        graph_or_network=network,
        algorithm=method,
        weight_attr=weight_attr,
        output_dir=output_dir,
        save_outputs=save_outputs,
        raise_on_unreachable=raise_on_unreachable,
    )
    return result["distance_matrix_km"]


def compare_distance_algorithms(
    orders_df: pd.DataFrame,
    depot_config: Dict[str, Any],
    graph_or_network: Union[nx.Graph, RoadNetwork],
    output_dir: Optional[Union[str, Path]] = None,
    save_outputs: bool = True,
) -> Dict[str, Any]:
    """Run both Dijkstra and A* to build distance matrices and save comparison stats."""
    dijkstra_res = build_distance_matrix(
        orders_df=orders_df,
        depot_config=depot_config,
        graph_or_network=graph_or_network,
        algorithm="dijkstra",
        output_dir=output_dir,
        save_outputs=save_outputs,
    )
    astar_res = build_distance_matrix(
        orders_df=orders_df,
        depot_config=depot_config,
        graph_or_network=graph_or_network,
        algorithm="astar",
        output_dir=output_dir,
        save_outputs=save_outputs,
    )

    comparison_df = pd.DataFrame([dijkstra_res["stats"], astar_res["stats"]])
    comparison_csv_path: Optional[Path] = None
    if save_outputs:
        resolved_out = Path(output_dir) if output_dir is not None else DEFAULT_OUTPUT_DIR
        resolved_out.mkdir(parents=True, exist_ok=True)
        comparison_csv_path = resolved_out / "distance_matrix_comparison.csv"
        comparison_df.to_csv(comparison_csv_path, index=False)
        logger.info("Saved algorithm comparison CSV to '%s'.", comparison_csv_path)

    return {
        "dijkstra": dijkstra_res,
        "astar": astar_res,
        "comparison_df": comparison_df,
        "comparison_csv_path": comparison_csv_path,
    }


def compute_time_matrix(
    distance_matrix_km: np.ndarray,
    average_speed_kmph: float = 28.0,
) -> np.ndarray:
    """Convert an (N, N) kilometer distance matrix into travel time in minutes."""
    if average_speed_kmph <= 0:
        raise ValueError(f"`average_speed_kmph` must be > 0 (got {average_speed_kmph}).")
    dist_km = np.asarray(distance_matrix_km, dtype=np.float64)
    time_minutes = (dist_km / float(average_speed_kmph)) * 60.0
    np.fill_diagonal(time_minutes, 0.0)
    return time_minutes


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    sample_csv = REPO_ROOT / "optimization_engine" / "data" / "sample_orders.csv"
    cached_files = sorted(DEFAULT_CACHE_DIR.glob("*.graphml"))

    if not cached_files:
        print("No cached .graphml road network found in optimization_engine/data/cache/.")
    else:
        orders = load_and_validate_orders(sample_csv, drop_invalid=False)
        depot = load_depot_location(orders_df=orders)
        road_graph = load_cached_graph(cached_files[0])

        comparison = compare_distance_algorithms(
            orders_df=orders,
            depot_config=depot,
            graph_or_network=road_graph,
            output_dir=DEFAULT_OUTPUT_DIR,
            save_outputs=True,
        )
        print(comparison["comparison_df"].to_string(index=False))
        d_mat = comparison["dijkstra"]["distance_matrix_km"]
        a_mat = comparison["astar"]["distance_matrix_km"]
        max_diff = float(np.max(np.abs(d_mat - a_mat)))
        print(f"Max matrix difference (Dijkstra vs A*): {max_diff:.9f} km")
