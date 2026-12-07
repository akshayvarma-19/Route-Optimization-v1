"""Dijkstra's shortest-path algorithm implemented from scratch with `heapq`.

Computes exact minimum-distance paths on directed NetworkX road-network graphs
using edge distances in meters as non-negative edge weights. Returns the node
sequence, total distance in meters, number of explored nodes, and execution time.
"""

import heapq
import math
import sys
import time
from pathlib import Path
from typing import Any, Dict, Hashable, Iterable, List, Optional, Tuple, Union

import networkx as nx

if __package__ in (None, ""):
    _repo_root = str(Path(__file__).resolve().parent.parent)
    if _repo_root not in sys.path:
        sys.path.insert(0, _repo_root)

from optimization_engine.road_network import RoadNetwork

NodeId = Hashable


class UnreachableNodeError(RuntimeError):
    """Raised when no directed path exists from source to destination."""


def _unwrap_graph(graph_or_network: Union[nx.Graph, RoadNetwork]) -> nx.Graph:
    """Return the underlying NetworkX graph from a `RoadNetwork` or `nx.Graph`."""
    if isinstance(graph_or_network, RoadNetwork):
        return graph_or_network.get_graph()
    if isinstance(graph_or_network, nx.Graph):
        return graph_or_network
    raise TypeError(
        f"Expected a NetworkX graph or RoadNetwork instance, got {type(graph_or_network).__name__}."
    )


def _extract_edge_weight_meters(
    edge_attrs: Dict[str, Any],
    u: NodeId,
    v: NodeId,
    weight_attr: str,
) -> float:
    """Extract and validate a non-negative edge distance in meters."""
    raw_weight = edge_attrs.get(weight_attr)
    if raw_weight is None and weight_attr != "length":
        raw_weight = edge_attrs.get("length")
    if raw_weight is None:
        raise ValueError(
            f"Directed edge ({u} -> {v}) is missing distance weight attribute "
            f"('{weight_attr}' or 'length')."
        )

    weight_m = float(raw_weight)
    if not math.isfinite(weight_m) or weight_m < 0.0:
        raise ValueError(
            f"Invalid edge weight ({weight_m}) on edge ({u} -> {v}): "
            "Dijkstra's algorithm requires finite non-negative weights."
        )
    return weight_m


def _iter_outgoing_edges(
    graph: nx.Graph,
    node: NodeId,
    weight_attr: str,
) -> Iterable[Tuple[NodeId, float]]:
    """Yield `(neighbor_id, min_distance_meters)` for outgoing edges of `node`."""
    is_multigraph = graph.is_multigraph()
    for neighbor, attr_or_bundle in graph[node].items():
        if is_multigraph:
            # For MultiDiGraph, select the shortest parallel edge to `neighbor`.
            best_weight = min(
                _extract_edge_weight_meters(edge_attrs, node, neighbor, weight_attr)
                for edge_attrs in attr_or_bundle.values()
            )
            yield neighbor, best_weight
        else:
            yield neighbor, _extract_edge_weight_meters(
                attr_or_bundle, node, neighbor, weight_attr
            )


def _reconstruct_path(
    predecessors: Dict[NodeId, NodeId],
    source: NodeId,
    destination: NodeId,
) -> List[NodeId]:
    """Walk backwards through `predecessors` from destination to source."""
    path: List[NodeId] = [destination]
    current = destination
    while current != source:
        current = predecessors[current]
        path.append(current)
    path.reverse()
    return path


def dijkstra_shortest_path(
    graph_or_network: Union[nx.Graph, RoadNetwork],
    source: NodeId,
    destination: NodeId,
    weight_attr: str = "weight",
    raise_if_unreachable: bool = False,
) -> Dict[str, Any]:
    """Find the shortest road-network path using Dijkstra's algorithm from scratch.

    Algorithm overview (min-heap priority queue via `heapq`):
        1. Initialize `distances[source] = 0.0` (all other nodes implicitly infinity)
           and push `(0.0, source)` onto the min-heap.
        2. Repeatedly pop the frontier node `u` with the smallest tentative distance.
        3. Skip stale heap entries if `u` has already been settled (`visited`),
           because a shorter path to `u` was already finalized earlier.
        4. Mark `u` as settled/explored. Stop early once `u == destination`.
        5. Relax every outgoing directed edge `(u -> v)` with weight `w`:
           if `distances[u] + w < distances[v]`, update `distances[v]`, record
           `predecessors[v] = u`, and push `(distances[v], v)` onto the heap.

    Args:
        graph_or_network: Directed/undirected NetworkX graph (e.g., `nx.DiGraph`)
            or `RoadNetwork` wrapper with edge distances in meters.
        source: Origin node ID in the graph.
        destination: Target node ID in the graph.
        weight_attr: Edge attribute storing distance in meters (default `"weight"`,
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
            - `explored_nodes` (int): Number of nodes popped and settled from the heap.
            - `execution_time_s` (float): Wall-clock runtime in seconds.
            - `execution_time_ms` (float): Wall-clock runtime in milliseconds.

    Raises:
        ValueError: If `source` or `destination` is missing from the graph, or if an
            edge has a missing/negative/non-finite weight.
        UnreachableNodeError: If `raise_if_unreachable=True` and no path exists.
    """
    graph = _unwrap_graph(graph_or_network)

    if source not in graph:
        raise ValueError(f"Source node {source!r} does not exist in the road graph.")
    if destination not in graph:
        raise ValueError(
            f"Destination node {destination!r} does not exist in the road graph."
        )

    start_time = time.perf_counter()

    # Fast path when origin and destination are the same node.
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

    # `distances` tracks the best known distance (in meters) from `source`.
    distances: Dict[NodeId, float] = {source: 0.0}
    # `predecessors` stores parent pointers for shortest-path reconstruction.
    predecessors: Dict[NodeId, NodeId] = {}
    # `settled` tracks nodes whose shortest distance has been permanently finalized.
    settled: set[NodeId] = set()

    # Priority queue storing `(tentative_distance_m, tie_breaker, node_id)`.
    # A monotonic tie-breaker avoids comparing heterogeneous node ID types.
    counter = 0
    priority_queue: List[Tuple[float, int, NodeId]] = [(0.0, counter, source)]

    found = False
    while priority_queue:
        current_dist, _, current_node = heapq.heappop(priority_queue)

        # Ignore outdated heap entries for nodes already settled with a smaller distance.
        if current_node in settled:
            continue

        # Settle `current_node`: its minimum distance from `source` is now final.
        settled.add(current_node)

        # Early exit: once destination is settled, we have the exact shortest path.
        if current_node == destination:
            found = True
            break

        # Relax all outgoing directed edges from `current_node`.
        for neighbor, edge_weight_m in _iter_outgoing_edges(graph, current_node, weight_attr):
            if neighbor in settled:
                continue

            candidate_dist = current_dist + edge_weight_m
            if candidate_dist < distances.get(neighbor, math.inf):
                distances[neighbor] = candidate_dist
                predecessors[neighbor] = current_node
                counter += 1
                heapq.heappush(priority_queue, (candidate_dist, counter, neighbor))

    elapsed_s = time.perf_counter() - start_time
    explored_count = len(settled)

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
        "total_distance_m": float(distances[destination]),
        "explored_nodes": explored_count,
        "execution_time_s": elapsed_s,
        "execution_time_ms": elapsed_s * 1000.0,
    }


def dijkstra_all_pairs(
    graph_or_network: Union[nx.Graph, RoadNetwork],
    node_ids: List[NodeId],
    weight_attr: str = "weight",
) -> Dict[Tuple[NodeId, NodeId], float]:
    """Compute shortest-path distances (in meters) between all pairs in `node_ids`.

    Runs one single-source Dijkstra search per unique node in `node_ids` and stops
    each search as soon as all target nodes in `node_ids` have been settled.

    Args:
        graph_or_network: NetworkX road graph or `RoadNetwork` wrapper.
        node_ids: List of node IDs (e.g., depot + delivery stop nodes).
        weight_attr: Edge weight attribute in meters.

    Returns:
        Dictionary mapping `(source_node, target_node)` -> `distance_meters`
        (`math.inf` for unreachable pairs).
    """
    graph = _unwrap_graph(graph_or_network)
    unique_targets = list(dict.fromkeys(node_ids))

    for nid in unique_targets:
        if nid not in graph:
            raise ValueError(f"Node {nid!r} does not exist in the road graph.")

    all_distances: Dict[Tuple[NodeId, NodeId], float] = {}
    target_set = set(unique_targets)

    for src in unique_targets:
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

        for dst in unique_targets:
            all_distances[(src, dst)] = float(distances.get(dst, math.inf))

    return all_distances


if __name__ == "__main__":
    # Smoke test on the locally cached Bengaluru Koramangala OSM road graph.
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
        src_node = find_nearest_node(road_graph, 12.9352, 77.6245)  # Koramangala depot
        dst_node = find_nearest_node(road_graph, 12.9420, 77.6320)  # Nearby Koramangala stop
        res = dijkstra_shortest_path(road_graph, src_node, dst_node)
        print(
            f"Dijkstra {src_node} -> {dst_node}: "
            f"reachable={res['reachable']}, "
            f"distance={res['total_distance_m']:.2f} m, "
            f"stops={len(res['path'])}, "
            f"explored={res['explored_nodes']}, "
            f"time={res['execution_time_ms']:.3f} ms"
        )
