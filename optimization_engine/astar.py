"""A* (A-Star) shortest-path algorithm implemented from scratch with `heapq`.

Finds minimum-distance paths on directed NetworkX road-network graphs using
edge distances in meters and an admissible Haversine great-circle heuristic.
Returns the node sequence, total distance in meters, number of explored nodes,
and execution time.
"""

import heapq
import math
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Tuple, Union

import networkx as nx

if __package__ in (None, ""):
    _repo_root = str(Path(__file__).resolve().parent.parent)
    if _repo_root not in sys.path:
        sys.path.insert(0, _repo_root)

from optimization_engine.dijkstra import (
    NodeId,
    UnreachableNodeError,
    _iter_outgoing_edges,
    _reconstruct_path,
    _unwrap_graph,
)
from optimization_engine.haversine import haversine
from optimization_engine.road_network import RoadNetwork


def _get_node_lat_lon(graph: nx.Graph, node_id: NodeId) -> Tuple[float, float]:
    """Retrieve `(latitude, longitude)` from a road-network node's `'y'` and `'x'` attributes."""
    node_data = graph.nodes[node_id]
    if "y" not in node_data or "x" not in node_data:
        raise ValueError(
            f"Node {node_id!r} is missing geographic coordinates ('y' latitude, 'x' longitude) "
            "required for the Haversine A* heuristic."
        )
    return float(node_data["y"]), float(node_data["x"])


def _haversine_heuristic_meters(
    graph: nx.Graph,
    node_id: NodeId,
    goal_lat: float,
    goal_lon: float,
) -> float:
    """Compute the admissible straight-line heuristic h(n) in meters to the goal.

    Because the straight-line great-circle distance between two points on Earth
    is the geometric lower bound on any road path connecting them, this heuristic
    never overestimates the true remaining road distance (admissible) and obeys
    the triangle inequality (consistent).
    """
    node_lat, node_lon = _get_node_lat_lon(graph, node_id)
    return haversine(node_lat, node_lon, goal_lat, goal_lon) * 1000.0


def astar_shortest_path(
    graph_or_network: Union[nx.Graph, RoadNetwork],
    source: NodeId,
    destination: NodeId,
    weight_attr: str = "weight",
    raise_if_unreachable: bool = False,
) -> Dict[str, Any]:
    """Find the shortest road-network path using A* search from scratch.

    Algorithm cost functions:
        - g(n): Exact cumulative road-network distance (in meters) from `source`
          to node `n` along the best path discovered so far.
        - h(n): Admissible straight-line Haversine distance estimate (in meters)
          from node `n` to `destination`. Because straight-line distance never
          exceeds actual road travel distance, h(n) <= h*(n) (admissible).
        - f(n) = g(n) + h(n): Estimated total path distance (in meters) from
          `source` to `destination` passing through `n`. The `heapq` priority
          queue always expands the node with the smallest f(n).

    Args:
        graph_or_network: Directed/undirected NetworkX graph (e.g., `nx.DiGraph`)
            or `RoadNetwork` wrapper whose nodes store `'y'` (lat) and `'x'` (lon)
            and whose edges store distance in meters.
        source: Origin node ID in the graph.
        destination: Target node ID in the graph.
        weight_attr: Edge attribute storing road distance in meters (default `"weight"`,
            falling back to `"length"`).
        raise_if_unreachable: If True, raises `UnreachableNodeError` when no path
            exists instead of returning `reachable=False` with `inf` distance.

    Returns:
        Dictionary containing:
            - `reachable` (bool): Whether a directed path exists.
            - `path` (List[NodeId]): Ordered node IDs from `source` to `destination`
              (empty list if unreachable).
            - `total_distance_m` (float): Total shortest path distance in meters
              (`math.inf` if unreachable).
            - `explored_nodes` (int): Number of nodes popped and expanded from the open set.
            - `execution_time_s` (float): Wall-clock runtime in seconds.
            - `execution_time_ms` (float): Wall-clock runtime in milliseconds.

    Raises:
        ValueError: If `source` or `destination` is missing from the graph, lacks
            geographic coordinates, or an edge has an invalid weight.
        UnreachableNodeError: If `raise_if_unreachable=True` and no path exists.
    """
    graph = _unwrap_graph(graph_or_network)

    if source not in graph:
        raise ValueError(f"Source node {source!r} does not exist in the road graph.")
    if destination not in graph:
        raise ValueError(
            f"Destination node {destination!r} does not exist in the road graph."
        )

    # Validate coordinates on source and destination before starting search.
    _get_node_lat_lon(graph, source)
    goal_lat, goal_lon = _get_node_lat_lon(graph, destination)

    start_time = time.perf_counter()

    # Fast path when origin and destination coincide.
    if source == destination:
        elapsed_s = time.perf_counter() - start_time
        return {
            "reachable": True,
            "path": [source],
            "total_distance_m": 0.0,
            "explored_nodes": 1,
            "execution_time_s": elapsed_s,
            "execution_time_ms": elapsed_s * 1000.0,
        }

    # g_scores[n] = g(n): exact known shortest distance (meters) from `source` to `n`.
    g_scores: Dict[NodeId, float] = {source: 0.0}
    # Cache h(n) per node to avoid redundant Haversine evaluations.
    h_cache: Dict[NodeId, float] = {
        source: _haversine_heuristic_meters(graph, source, goal_lat, goal_lon)
    }
    # Parent pointers to reconstruct the optimal node sequence.
    predecessors: Dict[NodeId, NodeId] = {}
    # Closed set tracks nodes already expanded with their optimal cost.
    closed: set[NodeId] = set()

    # f(source) = g(source) + h(source) = 0 + h(source).
    initial_f = g_scores[source] + h_cache[source]
    counter = 0
    # Open priority queue stores `(f(n), tie_breaker, g(n), node_id)`.
    open_heap: List[Tuple[float, int, float, NodeId]] = [
        (initial_f, counter, 0.0, source)
    ]

    found = False
    while open_heap:
        _, _, current_g, current_node = heapq.heappop(open_heap)

        # Skip stale entries if a node was already expanded or superseded by a better g(n).
        if current_node in closed or current_g > g_scores.get(current_node, math.inf):
            continue

        closed.add(current_node)

        # Because h(destination) == 0 and h is admissible, popping `destination`
        # guarantees we have found the minimum-distance path.
        if current_node == destination:
            found = True
            break

        # Explore outgoing directed road edges from `current_node`.
        for neighbor, edge_weight_m in _iter_outgoing_edges(graph, current_node, weight_attr):
            if neighbor in closed:
                continue

            # Candidate path cost g(neighbor) = g(current_node) + edge_weight_m.
            tentative_g = current_g + edge_weight_m
            if tentative_g < g_scores.get(neighbor, math.inf):
                g_scores[neighbor] = tentative_g
                predecessors[neighbor] = current_node

                # Compute admissible Haversine estimate h(neighbor) toward destination.
                if neighbor not in h_cache:
                    h_cache[neighbor] = _haversine_heuristic_meters(
                        graph, neighbor, goal_lat, goal_lon
                    )

                # Total estimated cost f(neighbor) = g(neighbor) + h(neighbor).
                f_score = tentative_g + h_cache[neighbor]
                counter += 1
                heapq.heappush(open_heap, (f_score, counter, tentative_g, neighbor))

    elapsed_s = time.perf_counter() - start_time
    explored_count = len(closed)

    if not found:
        if raise_if_unreachable:
            raise UnreachableNodeError(
                f"Destination node {destination!r} is unreachable from source node {source!r}."
            )
        return {
            "reachable": False,
            "path": [],
            "total_distance_m": math.inf,
            "explored_nodes": explored_count,
            "execution_time_s": elapsed_s,
            "execution_time_ms": elapsed_s * 1000.0,
        }

    path = _reconstruct_path(predecessors, source, destination)
    return {
        "reachable": True,
        "path": path,
        "total_distance_m": float(g_scores[destination]),
        "explored_nodes": explored_count,
        "execution_time_s": elapsed_s,
        "execution_time_ms": elapsed_s * 1000.0,
    }


if __name__ == "__main__":
    from optimization_engine.dijkstra import dijkstra_shortest_path
    from optimization_engine.road_network import (
        DEFAULT_CACHE_DIR,
        find_nearest_node,
        load_cached_graph,
    )

    cached_files = sorted(DEFAULT_CACHE_DIR.glob("*.graphml"))
    if not cached_files:
        print("No cached .graphml road network found in data/cache/.")
    else:
        road_graph = load_cached_graph(cached_files[0])
        src_node = find_nearest_node(road_graph, 12.9352, 77.6245)
        dst_node = find_nearest_node(road_graph, 12.9420, 77.6320)

        d_res = dijkstra_shortest_path(road_graph, src_node, dst_node)
        a_res = astar_shortest_path(road_graph, src_node, dst_node)

        print(
            f"Dijkstra {src_node} -> {dst_node}: "
            f"dist={d_res['total_distance_m']:.2f} m, "
            f"explored={d_res['explored_nodes']}, "
            f"time={d_res['execution_time_ms']:.3f} ms"
        )
        print(
            f"A*       {src_node} -> {dst_node}: "
            f"dist={a_res['total_distance_m']:.2f} m, "
            f"explored={a_res['explored_nodes']}, "
            f"time={a_res['execution_time_ms']:.3f} ms"
        )
