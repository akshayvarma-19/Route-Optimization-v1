"""OpenStreetMap road-network graph construction and caching via OSMnx and NetworkX.

Downloads driving road networks for a configurable geographical region (bounding box,
place name, or center point + radius), converts them into a directed NetworkX graph
(`nx.DiGraph`) with edge weights stored in meters, caches the GraphML locally to
avoid repeated downloads, and supports snapping depot and delivery coordinates to
their nearest road-network nodes.
"""

import hashlib
import json
import logging
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple, Union

import networkx as nx
import numpy as np
import osmnx as ox
import requests

if __package__ in (None, ""):
    _repo_root = str(Path(__file__).resolve().parent.parent)
    if _repo_root not in sys.path:
        sys.path.insert(0, _repo_root)

from optimization_engine.data_processor import INDIA_BOUNDS
from optimization_engine.haversine import EARTH_RADIUS_KM

logger = logging.getLogger(__name__)

# Default repository-root-relative cache directory for downloaded GraphML files.
REPO_ROOT: Path = Path(__file__).resolve().parent.parent
DEFAULT_CACHE_DIR: Path = REPO_ROOT / "optimization_engine" / "data" / "cache"

# Maximum allowed single-download bounding-box span (degrees) to prevent
# accidentally downloading the entire Indian road network at once.
MAX_BBOX_SPAN_DEG: float = 2.5


class RoadNetworkError(RuntimeError):
    """Raised when downloading, loading, or querying the road-network graph fails."""


def _validate_lat_lon(
    latitude: float,
    longitude: float,
    label: str = "coordinate",
    enforce_india_bounds: bool = True,
) -> Tuple[float, float]:
    """Validate that a latitude/longitude pair is finite and within India bounds."""
    try:
        lat = float(latitude)
        lon = float(longitude)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid {label}: latitude and longitude must be numeric.") from exc

    if not (np.isfinite(lat) and np.isfinite(lon)):
        raise ValueError(f"Invalid {label}: latitude and longitude must be finite.")
    if not (-90.0 <= lat <= 90.0):
        raise ValueError(f"Invalid {label} latitude ({lat}): must be in [-90, 90].")
    if not (-180.0 <= lon <= 180.0):
        raise ValueError(f"Invalid {label} longitude ({lon}): must be in [-180, 180].")

    if enforce_india_bounds:
        if not (INDIA_BOUNDS["south"] <= lat <= INDIA_BOUNDS["north"]):
            raise ValueError(
                f"Invalid {label} latitude ({lat}): outside India territory bounds "
                f"[{INDIA_BOUNDS['south']}, {INDIA_BOUNDS['north']}]."
            )
        if not (INDIA_BOUNDS["west"] <= lon <= INDIA_BOUNDS["east"]):
            raise ValueError(
                f"Invalid {label} longitude ({lon}): outside India territory bounds "
                f"[{INDIA_BOUNDS['west']}, {INDIA_BOUNDS['east']}]."
            )

    return lat, lon


def compute_bounding_box(
    coordinates: np.ndarray,
    buffer_deg: float = 0.015,
    buffer_km: Optional[float] = None,
    enforce_india_bounds: bool = True,
) -> Tuple[float, float, float, float]:
    """Compute an OSMnx-compatible bounding box `(west, south, east, north)` around points.

    Args:
        coordinates: Array-like of shape (N, 2) with `[latitude, longitude]` rows.
        buffer_deg: Padding added on all four sides in decimal degrees (~1.6 km at 0.015 deg).
        buffer_km: Optional padding in kilometers (overrides `buffer_deg` when given).
        enforce_india_bounds: If True, validates all coordinates against `INDIA_BOUNDS`
            and clamps the buffered bounding box within India's geographical limits.

    Returns:
        Tuple `(west, south, east, north)` matching OSMnx 2.x `graph_from_bbox`.
    """
    coords = np.asarray(coordinates, dtype=np.float64)
    if coords.ndim != 2 or coords.shape[1] != 2 or coords.shape[0] == 0:
        raise ValueError("coordinates must be a non-empty (N, 2) array of [lat, lon].")
    if buffer_deg < 0:
        raise ValueError("buffer_deg must be non-negative.")

    for idx, (lat, lon) in enumerate(coords):
        _validate_lat_lon(
            lat,
            lon,
            label=f"coordinates[{idx}]",
            enforce_india_bounds=enforce_india_bounds,
        )

    if buffer_km is not None:
        if buffer_km < 0:
            raise ValueError("buffer_km must be non-negative.")
        mean_lat = float(np.mean(coords[:, 0]))
        lat_pad = float(buffer_km) / 111.0
        lon_scale = max(0.2, float(np.cos(np.radians(mean_lat))))
        lon_pad = float(buffer_km) / (111.0 * lon_scale)
    else:
        lat_pad = float(buffer_deg)
        lon_pad = float(buffer_deg)

    min_lat = INDIA_BOUNDS["south"] if enforce_india_bounds else -90.0
    max_lat = INDIA_BOUNDS["north"] if enforce_india_bounds else 90.0
    min_lon = INDIA_BOUNDS["west"] if enforce_india_bounds else -180.0
    max_lon = INDIA_BOUNDS["east"] if enforce_india_bounds else 180.0

    south = max(min_lat, float(np.min(coords[:, 0])) - lat_pad)
    north = min(max_lat, float(np.max(coords[:, 0])) + lat_pad)
    west = max(min_lon, float(np.min(coords[:, 1])) - lon_pad)
    east = min(max_lon, float(np.max(coords[:, 1])) + lon_pad)
    return (round(west, 6), round(south, 6), round(east, 6), round(north, 6))


def _build_cache_filepath(
    cache_dir: Path,
    region_descriptor: Dict[str, Any],
) -> Path:
    """Create a deterministic `.graphml` cache path for a given region configuration."""
    serialized = json.dumps(region_descriptor, sort_keys=True, default=str)
    digest = hashlib.sha256(serialized.encode("utf-8")).hexdigest()[:12]
    mode = str(region_descriptor.get("mode", "region"))
    return cache_dir / f"road_network_{mode}_{digest}.graphml"


def _convert_to_weighted_digraph(multi_graph: nx.MultiDiGraph) -> nx.DiGraph:
    """Convert an OSMnx MultiDiGraph into a weighted nx.DiGraph with meter weights.

    Keeps the largest strongly connected component (when non-empty) so routes
    between snapped nodes remain mutually reachable, collapses parallel edges by
    minimum `length`, and stores edge distance in meters under both `weight` and
    `length`.
    """
    if multi_graph.number_of_nodes() == 0 or multi_graph.number_of_edges() == 0:
        raise RoadNetworkError("Downloaded road network graph contains no nodes or edges.")

    # Restrict to the largest strongly connected component when possible so
    # shortest-path queries between any pair of snapped nodes do not fail on islands.
    try:
        connected_multi = ox.truncate.largest_component(multi_graph, strongly=True)
        if connected_multi.number_of_nodes() > 0 and connected_multi.number_of_edges() > 0:
            multi_graph = connected_multi
    except Exception as exc:  # pragma: no cover - defensive fallback
        logger.warning("Could not isolate largest strongly connected component: %s", exc)

    # Collapse parallel MultiDiGraph edges by minimizing road segment length (meters).
    digraph: nx.DiGraph = ox.convert.to_digraph(multi_graph, weight="length")

    for u, v, data in digraph.edges(data=True):
        raw_length = data.get("length")
        if raw_length is None:
            # Fallback to straight-line meters if an edge lacks a `length` attribute.
            u_data = digraph.nodes[u]
            v_data = digraph.nodes[v]
            length_m = _haversine_meters_scalar(
                float(u_data["y"]),
                float(u_data["x"]),
                float(v_data["y"]),
                float(v_data["x"]),
            )
        else:
            length_m = float(raw_length)

        data["length"] = length_m
        data["weight"] = length_m

    return digraph


def _haversine_meters_scalar(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute scalar Haversine distance in meters for edge-length fallbacks."""
    phi1, phi2 = np.radians(lat1), np.radians(lat2)
    dphi = np.radians(lat2 - lat1)
    dlambda = np.radians(lon2 - lon1)
    a = np.sin(dphi / 2.0) ** 2 + np.cos(phi1) * np.cos(phi2) * np.sin(dlambda / 2.0) ** 2
    return float(EARTH_RADIUS_KM * 1000.0 * 2.0 * np.arcsin(np.sqrt(min(1.0, max(0.0, a)))))


def download_road_network(
    place_name: Optional[str] = None,
    bbox: Optional[Tuple[float, float, float, float]] = None,
    center_point: Optional[Tuple[float, float]] = None,
    dist_meters: float = 2500.0,
    network_type: str = "drive",
    cache_dir: Optional[Union[str, Path]] = None,
    cache_filename: Optional[str] = None,
    use_cache: bool = True,
    force_refresh: bool = False,
    request_timeout: int = 60,
    enforce_india_bounds: bool = True,
    max_bbox_span_deg: float = MAX_BBOX_SPAN_DEG,
) -> nx.DiGraph:
    """Download or load from local cache an OpenStreetMap driving road network.

    Supports three mutually exclusive region selection modes:
        1. `place_name`: Geocodable region name (e.g., `"Mumbai, Maharashtra, India"`).
        2. `bbox`: Bounding box `(west, south, east, north)` in decimal degrees.
        3. `center_point` + `dist_meters`: Square/radial buffer around `(lat, lon)`.

    Args:
        place_name: Place query string passed to `ox.graph_from_place`.
        bbox: Bounding box tuple `(west, south, east, north)` passed to `ox.graph_from_bbox`.
        center_point: `(latitude, longitude)` tuple passed to `ox.graph_from_point`.
        dist_meters: Search radius in meters when using `center_point`.
        network_type: OSMnx network filter (default `"drive"` for drivable roads).
        cache_dir: Directory where `.graphml` files are cached locally.
        cache_filename: Optional explicit cache filename inside `cache_dir`.
        use_cache: If True, reuse an existing local `.graphml` cache when available.
        force_refresh: If True, bypass existing local cache and re-download from OSM.
        request_timeout: HTTP timeout in seconds for Overpass/Nominatim requests.
        enforce_india_bounds: If True, verifies coordinates/bboxes fall inside India.
        max_bbox_span_deg: Maximum allowed bbox latitude/longitude span (prevents
            attempting to download the entire Indian road network at once).

    Returns:
        Directed NetworkX graph (`nx.DiGraph`) whose edges store road distance in
        meters under both `weight` and `length`.

    Raises:
        ValueError: If region parameters are missing, conflicting, or invalid.
        RoadNetworkError: If downloading from OpenStreetMap or loading cache fails.
    """
    specified_modes = sum(
        opt is not None for opt in (place_name, bbox, center_point)
    )
    if specified_modes == 0:
        raise ValueError(
            "Specify one of `place_name`, `bbox`, or `center_point` "
            "(or pass `locations` to `build_road_graph`)."
        )
    if specified_modes > 1:
        raise ValueError("Specify only one of `place_name`, `bbox`, or `center_point`.")

    if place_name is not None:
        if not str(place_name).strip():
            raise ValueError("`place_name` cannot be empty.")
        descriptor = {"mode": "place", "place_name": str(place_name).strip(), "network_type": network_type}
    elif bbox is not None:
        if len(bbox) != 4:
            raise ValueError("`bbox` must be a 4-tuple (west, south, east, north).")
        west, south, east, north = (float(v) for v in bbox)
        if not (-180.0 <= west < east <= 180.0 and -90.0 <= south < north <= 90.0):
            raise ValueError(f"Invalid `bbox` bounds (west, south, east, north): {bbox}")
        if enforce_india_bounds and (
            south < INDIA_BOUNDS["south"]
            or north > INDIA_BOUNDS["north"]
            or west < INDIA_BOUNDS["west"]
            or east > INDIA_BOUNDS["east"]
        ):
            raise ValueError(
                f"Bounding box {bbox} extends outside India territory bounds {INDIA_BOUNDS}."
            )
        if (north - south) > max_bbox_span_deg or (east - west) > max_bbox_span_deg:
            raise RoadNetworkError(
                f"Requested bounding box span ({north - south:.3f}° lat x {east - west:.3f}° lon) "
                f"exceeds maximum {max_bbox_span_deg}° limit. Do not download the entire Indian "
                "road network at once; scope coordinates to a regional delivery area."
            )
        descriptor = {"mode": "bbox", "bbox": [west, south, east, north], "network_type": network_type}
    else:
        assert center_point is not None
        lat, lon = _validate_lat_lon(
            center_point[0],
            center_point[1],
            label="center_point",
            enforce_india_bounds=enforce_india_bounds,
        )
        if dist_meters <= 0:
            raise ValueError(f"`dist_meters` must be > 0 (got {dist_meters}).")
        center_point = (lat, lon)
        descriptor = {
            "mode": "point",
            "center_point": [lat, lon],
            "dist_meters": float(dist_meters),
            "network_type": network_type,
        }

    resolved_cache_dir = Path(cache_dir) if cache_dir is not None else DEFAULT_CACHE_DIR
    cache_path = (
        resolved_cache_dir / cache_filename
        if cache_filename is not None
        else _build_cache_filepath(resolved_cache_dir, descriptor)
    )

    # Return cached graph from local disk if available and refresh is not requested.
    if use_cache and not force_refresh and cache_path.exists():
        logger.info("Loading cached road network from '%s'.", cache_path)
        return load_cached_graph(cache_path)

    # Configure OSMnx timeout and download the MultiDiGraph from OpenStreetMap.
    prev_timeout = ox.settings.requests_timeout
    ox.settings.requests_timeout = request_timeout
    try:
        logger.info("Downloading OSM '%s' road network (%s)...", network_type, descriptor["mode"])
        if place_name is not None:
            multi_graph = ox.graph_from_place(
                place_name,
                network_type=network_type,
                simplify=True,
            )
        elif bbox is not None:
            multi_graph = ox.graph_from_bbox(
                bbox=(west, south, east, north),
                network_type=network_type,
                simplify=True,
            )
        else:
            assert center_point is not None
            multi_graph = ox.graph_from_point(
                center_point,
                dist=dist_meters,
                dist_type="bbox",
                network_type=network_type,
                simplify=True,
            )
    except (requests.exceptions.RequestException, TimeoutError, ConnectionError, OSError) as exc:
        raise RoadNetworkError(
            f"Failed to download road network from OpenStreetMap due to a network error: {exc}. "
            "Check your internet connection or provide a cached GraphML file."
        ) from exc
    except Exception as exc:
        raise RoadNetworkError(
            f"Failed to construct road network via OSMnx ({descriptor}): {exc}"
        ) from exc
    finally:
        ox.settings.requests_timeout = prev_timeout

    if multi_graph.number_of_nodes() == 0 or multi_graph.number_of_edges() == 0:
        raise RoadNetworkError(
            f"OpenStreetMap returned an empty road network for {descriptor}."
        )

    # Cache the MultiDiGraph locally as GraphML before converting to DiGraph.
    if use_cache:
        try:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            ox.save_graphml(multi_graph, filepath=cache_path)
            logger.info("Cached road network GraphML to '%s'.", cache_path)
        except OSError as exc:
            logger.warning("Unable to write road network cache '%s': %s", cache_path, exc)

    return _convert_to_weighted_digraph(multi_graph)


def load_cached_graph(graphml_path: Union[str, Path]) -> nx.DiGraph:
    """Load a locally cached `.graphml` road network file as a weighted `nx.DiGraph`."""
    path = Path(graphml_path)
    if not path.exists() or not path.is_file():
        raise FileNotFoundError(f"Cached GraphML file not found: '{path}'")

    try:
        loaded = ox.load_graphml(filepath=path)
    except Exception as exc:
        raise RoadNetworkError(
            f"Failed to load cached road network from '{path}': {exc}"
        ) from exc

    return _convert_to_weighted_digraph(loaded)


def get_graph_summary(graph: nx.DiGraph) -> Dict[str, Any]:
    """Return structural summary metrics for a road-network `nx.DiGraph`."""
    if not isinstance(graph, nx.DiGraph):
        raise TypeError("Expected an `nx.DiGraph` instance.")

    total_length_m = sum(
        float(data.get("weight", data.get("length", 0.0)))
        for _, _, data in graph.edges(data=True)
    )
    return {
        "is_directed": graph.is_directed(),
        "num_nodes": graph.number_of_nodes(),
        "num_edges": graph.number_of_edges(),
        "total_road_length_m": round(total_length_m, 2),
        "total_road_length_km": round(total_length_m / 1000.0, 3),
    }


def get_node_coordinates(graph: nx.Graph, node_id: int) -> Tuple[float, float]:
    """Return `(latitude, longitude)` for a node in the road-network graph."""
    if node_id not in graph:
        raise KeyError(f"Node ID {node_id} does not exist in the road-network graph.")
    node_data = graph.nodes[node_id]
    return float(node_data["y"]), float(node_data["x"])


def get_edge_weight(graph: nx.Graph, source_node: int, target_node: int) -> float:
    """Return road edge distance in meters between two adjacent nodes."""
    if not graph.has_edge(source_node, target_node):
        raise KeyError(f"No directed road edge from {source_node} to {target_node}.")
    edge_data = graph.get_edge_data(source_node, target_node)
    return float(edge_data.get("weight", edge_data.get("length")))


def get_neighbors(graph: nx.DiGraph, node_id: int) -> List[Tuple[int, float]]:
    """Return outgoing `(neighbor_id, distance_meters)` pairs for a road node."""
    if node_id not in graph:
        raise KeyError(f"Node ID {node_id} does not exist in the road-network graph.")
    return [
        (int(nbr), float(attrs.get("weight", attrs.get("length"))))
        for nbr, attrs in graph[node_id].items()
    ]


def find_nearest_node(
    graph: nx.Graph,
    latitude: float,
    longitude: float,
    return_distance: bool = False,
) -> Union[int, Tuple[int, float]]:
    """Find the nearest road-network node to a `(latitude, longitude)` coordinate.

    Uses `osmnx.nearest_nodes` when given a `MultiGraph`/`MultiDiGraph` (and
    optional tree dependencies are present), and falls back to vectorized
    NumPy Haversine search over `graph.nodes` so it works natively on `nx.DiGraph`.

    Args:
        graph: Road-network graph (`nx.DiGraph` or `nx.MultiDiGraph`).
        latitude: Query latitude in decimal degrees.
        longitude: Query longitude in decimal degrees.
        return_distance: If True, also return straight-line snap distance in meters.

    Returns:
        Nearest node ID, or `(node_id, distance_meters)` if `return_distance=True`.
    """
    node_ids, distances = find_nearest_nodes(
        graph=graph,
        coordinates=np.array([[latitude, longitude]], dtype=np.float64),
        return_distances=True,
    )
    if return_distance:
        return int(node_ids[0]), float(distances[0])
    return int(node_ids[0])


def find_nearest_nodes(
    graph: nx.Graph,
    coordinates: Union[np.ndarray, Sequence[Tuple[float, float]]],
    return_distances: bool = False,
) -> Union[List[int], Tuple[List[int], List[float]]]:
    """Find the nearest road-network node for each `[latitude, longitude]` coordinate.

    Args:
        graph: Road-network graph (`nx.DiGraph` or `nx.MultiDiGraph`).
        coordinates: Array or sequence of `(latitude, longitude)` pairs.
        return_distances: If True, also return snap distances in meters.

    Returns:
        List of nearest node IDs, or `(node_ids, distances_meters)` if `return_distances=True`.
    """
    if graph.number_of_nodes() == 0:
        raise RoadNetworkError("Cannot find nearest nodes on an empty graph.")

    coords = np.asarray(coordinates, dtype=np.float64)
    if coords.ndim != 2 or coords.shape[1] != 2 or coords.shape[0] == 0:
        raise ValueError("`coordinates` must be a non-empty (N, 2) array of [lat, lon].")

    for idx, (lat, lon) in enumerate(coords):
        _validate_lat_lon(lat, lon, label=f"coordinate[{idx}]")

    # Use OSMnx's nearest_nodes directly when working with a MultiDiGraph and
    # its optional tree dependencies (`scikit-learn` / `scipy`) are installed.
    if isinstance(graph, (nx.MultiGraph, nx.MultiDiGraph)):
        try:
            nn, dists = ox.distance.nearest_nodes(
                graph,
                X=coords[:, 1],
                Y=coords[:, 0],
                return_dist=True,
            )
            node_list = [int(n) for n in np.atleast_1d(nn)]
            dist_list = [float(d) for d in np.atleast_1d(dists)]
            return (node_list, dist_list) if return_distances else node_list
        except ImportError:
            logger.debug("Optional tree dependency missing for ox.nearest_nodes; using NumPy fallback.")

    # Vectorized Haversine search across all graph nodes (supports nx.DiGraph natively).
    graph_node_ids: List[int] = []
    graph_lats: List[float] = []
    graph_lons: List[float] = []
    for nid, data in graph.nodes(data=True):
        if "y" not in data or "x" not in data:
            raise RoadNetworkError(f"Graph node {nid} is missing 'x'/'y' coordinate attributes.")
        graph_node_ids.append(int(nid))
        graph_lats.append(float(data["y"]))
        graph_lons.append(float(data["x"]))

    node_lat_rad = np.radians(np.asarray(graph_lats, dtype=np.float64))[np.newaxis, :]
    node_lon_rad = np.radians(np.asarray(graph_lons, dtype=np.float64))[np.newaxis, :]
    query_lat_rad = np.radians(coords[:, 0])[:, np.newaxis]
    query_lon_rad = np.radians(coords[:, 1])[:, np.newaxis]

    dlat = query_lat_rad - node_lat_rad
    dlon = query_lon_rad - node_lon_rad
    a = np.sin(dlat / 2.0) ** 2 + np.cos(query_lat_rad) * np.cos(node_lat_rad) * (
        np.sin(dlon / 2.0) ** 2
    )
    distances_m = EARTH_RADIUS_KM * 1000.0 * 2.0 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))

    nearest_indices = np.argmin(distances_m, axis=1)
    nearest_ids = [graph_node_ids[int(i)] for i in nearest_indices]
    nearest_dists = [float(distances_m[row_i, col_i]) for row_i, col_i in enumerate(nearest_indices)]

    if return_distances:
        return nearest_ids, nearest_dists
    return nearest_ids


def find_nearest_depot_node(
    graph: nx.Graph,
    depot_config: Dict[str, Any],
    return_distance: bool = False,
) -> Union[int, Tuple[int, float]]:
    """Find the nearest road-network node for the depot configuration dictionary."""
    if "latitude" not in depot_config or "longitude" not in depot_config:
        raise ValueError("`depot_config` must contain 'latitude' and 'longitude'.")
    return find_nearest_node(
        graph,
        latitude=float(depot_config["latitude"]),
        longitude=float(depot_config["longitude"]),
        return_distance=return_distance,
    )


def find_nearest_delivery_node(
    graph: nx.Graph,
    latitude: float,
    longitude: float,
    return_distance: bool = False,
) -> Union[int, Tuple[int, float]]:
    """Find the nearest road-network node for a single delivery coordinate."""
    return find_nearest_node(
        graph,
        latitude=latitude,
        longitude=longitude,
        return_distance=return_distance,
    )


def build_road_graph(
    locations: Optional[np.ndarray] = None,
    place_name: Optional[str] = None,
    bbox: Optional[Tuple[float, float, float, float]] = None,
    center_point: Optional[Tuple[float, float]] = None,
    dist_meters: float = 2500.0,
    buffer_deg: float = 0.015,
    buffer_km: Optional[float] = None,
    network_type: str = "drive",
    cache_dir: Optional[Union[str, Path]] = None,
    use_cache: bool = True,
    force_refresh: bool = False,
    enforce_india_bounds: bool = True,
) -> nx.DiGraph:
    """High-level helper to construct or load the cached OpenStreetMap road network.

    If `locations` is provided (and neither `place_name`, `bbox`, nor `center_point`
    is explicitly passed), dynamically computes a bounding box covering all depot
    and delivery coordinates plus a geographical buffer, clamped to `INDIA_BOUNDS`.
    """
    if locations is not None and place_name is None and bbox is None and center_point is None:
        bbox = compute_bounding_box(
            locations,
            buffer_deg=buffer_deg,
            buffer_km=buffer_km,
            enforce_india_bounds=enforce_india_bounds,
        )

    return download_road_network(
        place_name=place_name,
        bbox=bbox,
        center_point=center_point,
        dist_meters=dist_meters,
        network_type=network_type,
        cache_dir=cache_dir,
        use_cache=use_cache,
        force_refresh=force_refresh,
        enforce_india_bounds=enforce_india_bounds,
    )


def snap_locations_to_nodes(
    locations: Union[np.ndarray, Iterable[Tuple[float, float]]],
    network: nx.Graph,
) -> List[int]:
    """Map each `[latitude, longitude]` coordinate (depot and orders) to its nearest node."""
    coords = np.asarray(list(locations), dtype=np.float64)
    result = find_nearest_nodes(network, coords, return_distances=False)
    assert isinstance(result, list)
    return result


class RoadNetwork:
    """Object-oriented wrapper around an OpenStreetMap `nx.DiGraph` road network.

    Provides convenient methods for downloading/caching the road network, inspecting
    nodes/edges, and snapping depot and delivery coordinates to nearest graph nodes.
    """

    def __init__(self, graph: Optional[nx.DiGraph] = None) -> None:
        self.graph: nx.DiGraph = graph if graph is not None else nx.DiGraph()

    @classmethod
    def from_osm(
        cls,
        place_name: Optional[str] = None,
        bbox: Optional[Tuple[float, float, float, float]] = None,
        center_point: Optional[Tuple[float, float]] = None,
        dist_meters: float = 2500.0,
        network_type: str = "drive",
        cache_dir: Optional[Union[str, Path]] = None,
        use_cache: bool = True,
        force_refresh: bool = False,
    ) -> "RoadNetwork":
        """Construct a `RoadNetwork` by loading from cache or downloading via OSMnx."""
        digraph = download_road_network(
            place_name=place_name,
            bbox=bbox,
            center_point=center_point,
            dist_meters=dist_meters,
            network_type=network_type,
            cache_dir=cache_dir,
            use_cache=use_cache,
            force_refresh=force_refresh,
        )
        return cls(graph=digraph)

    @classmethod
    def from_locations(
        cls,
        locations: np.ndarray,
        buffer_deg: float = 0.015,
        network_type: str = "drive",
        cache_dir: Optional[Union[str, Path]] = None,
        use_cache: bool = True,
        force_refresh: bool = False,
    ) -> "RoadNetwork":
        """Construct a `RoadNetwork` covering all depot/order coordinates."""
        digraph = build_road_graph(
            locations=locations,
            buffer_deg=buffer_deg,
            network_type=network_type,
            cache_dir=cache_dir,
            use_cache=use_cache,
            force_refresh=force_refresh,
        )
        return cls(graph=digraph)

    def get_graph(self) -> nx.DiGraph:
        """Return the underlying directed NetworkX road-network graph."""
        return self.graph

    def summary(self) -> Dict[str, Any]:
        """Return summary statistics for the road-network graph."""
        return get_graph_summary(self.graph)

    def find_nearest_node(self, latitude: float, longitude: float) -> int:
        """Return the nearest road-network node ID for a `(lat, lon)` coordinate."""
        node_id = find_nearest_node(self.graph, latitude, longitude, return_distance=False)
        assert isinstance(node_id, int)
        return node_id

    def find_nearest_depot_node(self, depot_config: Dict[str, Any]) -> int:
        """Return the nearest road-network node ID for the depot."""
        node_id = find_nearest_depot_node(self.graph, depot_config, return_distance=False)
        assert isinstance(node_id, int)
        return node_id


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    from optimization_engine.data_processor import (
        load_and_validate_orders,
        load_depot_location,
        prepare_locations_with_depot,
    )

    sample_csv = REPO_ROOT / "optimization_engine" / "data" / "sample_orders.csv"
    try:
        orders = load_and_validate_orders(sample_csv, drop_invalid=False)
        depot = load_depot_location(orders_df=orders)
        coords, _ = prepare_locations_with_depot(orders, depot)
        dyn_bbox = compute_bounding_box(coords, buffer_deg=0.015)
        print(f"Dynamic India-validated bbox from CSV: {dyn_bbox}")
        road_graph = build_road_graph(locations=coords, buffer_deg=0.015)
        print("Road network summary:", get_graph_summary(road_graph))
        depot_node, snap_dist = find_nearest_depot_node(
            road_graph, depot, return_distance=True
        )
        print(f"Nearest depot node: {depot_node} (snap distance: {snap_dist:.2f} m)")
    except RoadNetworkError as err:
        print(f"RoadNetworkError handled gracefully: {err}")
