"""Interactive HTML route map generator using Folium.

Visualizes optimized delivery routes on an interactive Leaflet/Folium map:
    - Central depot shown with a distinct marker.
    - Every delivery location displayed with popup metadata (Order ID, vehicle,
      stop sequence number, package demand, and delivery priority).
    - Distinct colors per vehicle route.
    - Actual road-network path coordinates extracted via Dijkstra or A*
      (including curved OSM edge geometry when available), rather than straight
      lines between stops.
    - Interactive layer controls and an on-map floating panel showing each
      vehicle's delivery sequence and distance.
"""

import html
import logging
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import folium
import networkx as nx
import numpy as np
import pandas as pd

if __package__ in (None, ""):
    _repo_root = str(Path(__file__).resolve().parent.parent)
    if _repo_root not in sys.path:
        sys.path.insert(0, _repo_root)

from optimization_engine.astar import astar_shortest_path
from optimization_engine.dijkstra import NodeId, _unwrap_graph, dijkstra_shortest_path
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
DEFAULT_MAP_PATH: Path = DEFAULT_OUTPUT_DIR / "optimized_routes_map.html"

# High-contrast palette for differentiating vehicle routes on the map.
VEHICLE_ROUTE_COLORS: Tuple[str, ...] = (
    "#1f77b4",  # Blue
    "#d62728",  # Red
    "#2ca02c",  # Green
    "#9467bd",  # Purple
    "#ff7f0e",  # Orange
    "#17becf",  # Teal
    "#8c564b",  # Brown
    "#e377c2",  # Pink
)


def _extract_edge_coords(
    graph: nx.Graph,
    u: NodeId,
    v: NodeId,
) -> List[Tuple[float, float]]:
    """Extract `(lat, lon)` coordinates along directed road edge `(u -> v)`.

    Uses Shapely edge `geometry` (if preserved from OSMnx) to follow curved
    streets accurately, falling back to straight node-to-node endpoints.
    """
    edge_data = graph.get_edge_data(u, v)
    if graph.is_multigraph() and isinstance(edge_data, dict):
        # Pick the shortest parallel edge bundle entry
        edge_data = min(
            edge_data.values(),
            key=lambda attrs: float(attrs.get("weight", attrs.get("length", float("inf")))),
        )

    if isinstance(edge_data, dict) and "geometry" in edge_data and edge_data["geometry"] is not None:
        geom = edge_data["geometry"]
        try:
            # Shapely LineString stores (lon, lat); Folium expects (lat, lon).
            return [(float(lat), float(lon)) for lon, lat in geom.coords]
        except Exception:
            pass

    u_node = graph.nodes[u]
    v_node = graph.nodes[v]
    return [
        (float(u_node["y"]), float(u_node["x"])),
        (float(v_node["y"]), float(v_node["x"])),
    ]


def _nodes_to_road_latlon_path(
    graph: nx.Graph,
    node_path: List[NodeId],
) -> List[Tuple[float, float]]:
    """Convert a sequence of road-network node IDs into continuous `(lat, lon)` points."""
    if not node_path:
        return []
    if len(node_path) == 1:
        n = graph.nodes[node_path[0]]
        return [(float(n["y"]), float(n["x"]))]

    coords: List[Tuple[float, float]] = []
    for u, v in zip(node_path[:-1], node_path[1:]):
        seg = _extract_edge_coords(graph, u, v)
        if not coords:
            coords.extend(seg)
        else:
            # Avoid duplicating the shared junction coordinate
            coords.extend(seg[1:] if seg[0] == coords[-1] else seg)
    return coords


def _compute_leg_road_coords(
    graph: nx.Graph,
    src_node: NodeId,
    dst_node: NodeId,
    algorithm: str,
    leg_cache: Dict[Tuple[NodeId, NodeId], List[Tuple[float, float]]],
) -> List[Tuple[float, float]]:
    """Find and cache road-network `(lat, lon)` polyline points for `(src_node -> dst_node)`."""
    if src_node == dst_node:
        n = graph.nodes[src_node]
        return [(float(n["y"]), float(n["x"]))]

    cache_key = (src_node, dst_node)
    if cache_key in leg_cache:
        return leg_cache[cache_key]

    if algorithm == "dijkstra":
        res = dijkstra_shortest_path(graph, src_node, dst_node, raise_if_unreachable=False)
    else:
        res = astar_shortest_path(graph, src_node, dst_node, raise_if_unreachable=False)

    if not res["reachable"] or not res["path"]:
        logger.warning(
            "Road path unreachable between nodes %s -> %s; omitting straight-line fallback.",
            src_node,
            dst_node,
        )
        leg_cache[cache_key] = []
        return []

    coords = _nodes_to_road_latlon_path(graph, res["path"])
    leg_cache[cache_key] = coords
    return coords


def _build_legend_html(
    optimization_result: Dict[str, Any],
    depot_config: Dict[str, Any],
    vehicle_color_map: Dict[str, str],
) -> str:
    """Create a floating HTML summary card listing vehicle distances and stop sequences."""
    depot_id = html.escape(str(depot_config.get("depot_id", "DEPOT")))
    total_dist = optimization_result.get("total_distance_km", 0.0)
    vehicles_used = optimization_result.get("vehicles_used", 0)
    total_vehicles = optimization_result.get("total_vehicles", 0)

    rows_html: List[str] = []
    for route in optimization_result.get("vehicle_routes", []):
        veh_id = html.escape(str(route["vehicle_id"]))
        color = vehicle_color_map.get(route["vehicle_id"], "#333333")
        dist_km = float(route.get("distance_km", 0.0))
        load = route.get("load", 0)
        cap = route.get("capacity", 0)

        if route.get("used"):
            seq_str = html.escape(" -> ".join(route.get("route_labels", [])))
            badge = f"<span style='color:#111;font-weight:600;'>{dist_km:.2f} km</span>"
        else:
            seq_str = "<em>Unused (at depot)</em>"
            badge = "<span style='color:#777;'>0.00 km</span>"

        rows_html.append(
            f"""
            <div style="margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid #eee;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span>
                  <span style="display:inline-block;width:12px;height:12px;
                        background:{color};border-radius:2px;margin-right:6px;"></span>
                  <strong>{veh_id}</strong> (Load {load}/{cap})
                </span>
                {badge}
              </div>
              <div style="font-size:11px;color:#444;margin-top:3px;word-break:break-word;">
                {seq_str}
              </div>
            </div>
            """
        )

    return f"""
    <div id="route-legend" style="
        position: fixed;
        bottom: 20px;
        left: 20px;
        z-index: 9999;
        background: rgba(255, 255, 255, 0.96);
        border: 1px solid #ccc;
        border-radius: 8px;
        padding: 12px 14px;
        max-width: 380px;
        max-height: 48vh;
        overflow-y: auto;
        box-shadow: 0 2px 10px rgba(0,0,0,0.18);
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        font-size: 12px;
        line-height: 1.4;">
      <div style="font-size:14px;font-weight:700;margin-bottom:4px;color:#111;">
        Optimized Delivery Routes
      </div>
      <div style="font-size:11px;color:#555;margin-bottom:10px;">
        Depot: <strong>{depot_id}</strong> |
        Total Distance: <strong>{float(total_dist):.2f} km</strong> |
        Vehicles Used: <strong>{vehicles_used}/{total_vehicles}</strong>
      </div>
      {''.join(rows_html)}
    </div>
    """


def generate_route_map(
    orders_df: pd.DataFrame,
    depot_config: Dict[str, Any],
    optimization_result: Dict[str, Any],
    output_html_path: Union[str, Path] = DEFAULT_MAP_PATH,
    graph_or_network: Optional[Union[nx.Graph, RoadNetwork]] = None,
    path_algorithm: str = "astar",
    precomputed_leg_paths: Optional[Dict[Tuple[NodeId, NodeId], List[NodeId]]] = None,
    tiles: str = "OpenStreetMap",
    zoom_start: int = 12,
) -> Path:
    """Render an interactive Folium HTML map displaying actual road-network routes.

    Args:
        orders_df: Validated delivery orders DataFrame (`order_id`, `latitude`,
            `longitude`, `package_demand`, `delivery_priority`).
        depot_config: Depot dictionary containing `latitude`, `longitude`, and
            optional `depot_id` / `name`.
        optimization_result: Feasible output dictionary from `optimizer.solve_cvrp`
            (or `baseline.py`).
        output_html_path: Output `.html` filepath (default
            `optimization_engine/outputs/optimized_routes_map.html`).
        graph_or_network: NetworkX road graph or `RoadNetwork` used to trace
            actual road paths via Dijkstra or A*. Required unless
            `precomputed_leg_paths` is supplied.
        path_algorithm: Shortest-path solver (`"astar"` or `"dijkstra"`) used to
            expand each route leg into road-network coordinates.
        precomputed_leg_paths: Optional mapping `(src_node, dst_node) -> [node_ids]`
            when road paths were already computed upstream.
        tiles: Folium basemap tile style (default `"OpenStreetMap"`).
        zoom_start: Initial zoom level before `fit_bounds`.

    Returns:
        `Path` to the saved HTML map file.

    Raises:
        ValueError: If `optimization_result` is infeasible, required order/depot
            fields are missing, or neither `graph_or_network` nor
            `precomputed_leg_paths` is available for road-path rendering.
    """
    if not optimization_result.get("feasible", False):
        raise ValueError(
            "Cannot generate route map for an infeasible routing result: "
            f"{optimization_result.get('reason', 'unknown reason')}"
        )

    if orders_df.empty:
        raise ValueError("`orders_df` cannot be empty.")

    algo = path_algorithm.strip().lower()
    if algo not in ("astar", "dijkstra"):
        raise ValueError("`path_algorithm` must be 'astar' or 'dijkstra'.")

    if graph_or_network is None and precomputed_leg_paths is None:
        raise ValueError(
            "A road-network graph (`graph_or_network`) or `precomputed_leg_paths` "
            "is required to draw actual road-network paths."
        )

    graph = _unwrap_graph(graph_or_network) if graph_or_network is not None else None
    if graph is not None and graph.number_of_nodes() == 0:
        raise ValueError("Road-network graph cannot be empty.")

    depot_lat = float(depot_config["latitude"])
    depot_lon = float(depot_config["longitude"])
    depot_id = str(depot_config.get("depot_id", "DEPOT"))
    depot_name = str(depot_config.get("name", "Central Depot"))

    # Initialize map centered on the depot.
    route_map = folium.Map(
        location=[depot_lat, depot_lon],
        zoom_start=zoom_start,
        tiles=tiles,
        control_scale=True,
    )

    # Index orders by `order_id` for order-independent metadata lookup.
    orders_lookup: Dict[str, Dict[str, Any]] = {
        str(row["order_id"]): dict(row)
        for _, row in orders_df.iterrows()
    }

    # Snap depot and all order coordinates to nearest road-network nodes.
    assert graph is not None
    depot_node = int(find_nearest_depot_node(graph, depot_config, return_distance=False))
    order_coords = orders_df[["latitude", "longitude"]].to_numpy(dtype=np.float64)
    snapped_order_nodes = find_nearest_nodes(graph, order_coords, return_distances=False)
    assert isinstance(snapped_order_nodes, list)

    order_node_map: Dict[str, int] = {
        str(oid): int(nid)
        for oid, nid in zip(orders_df["order_id"].tolist(), snapped_order_nodes)
    }

    # Plot the depot with a distinct marker in its own FeatureGroup.
    depot_group = folium.FeatureGroup(name=f"Depot ({depot_id})", show=True)
    depot_popup_html = (
        f"<strong>Depot: {html.escape(depot_id)}</strong><br>"
        f"{html.escape(depot_name)}<br>"
        f"Coordinates: ({depot_lat:.4f}, {depot_lon:.4f})<br>"
        f"Nearest Road Node: {depot_node}<br>"
        f"Total Fleet Distance: {float(optimization_result.get('total_distance_km', 0.0)):.2f} km"
    )
    folium.Marker(
        location=[depot_lat, depot_lon],
        popup=folium.Popup(depot_popup_html, max_width=280),
        tooltip=f"Depot: {depot_id}",
        icon=folium.Icon(color="black", icon="home", prefix="glyphicon"),
    ).add_to(depot_group)
    depot_group.add_to(route_map)

    all_points_for_bounds: List[Tuple[float, float]] = [(depot_lat, depot_lon)]
    leg_coord_cache: Dict[Tuple[NodeId, NodeId], List[Tuple[float, float]]] = {}
    vehicle_color_map: Dict[str, str] = {}
    assigned_order_ids: set[str] = set()

    # Render each vehicle route as its own toggleable FeatureGroup with unique color.
    for idx, route in enumerate(optimization_result.get("vehicle_routes", [])):
        veh_id = str(route["vehicle_id"])
        color = VEHICLE_ROUTE_COLORS[idx % len(VEHICLE_ROUTE_COLORS)]
        vehicle_color_map[veh_id] = color

        if not route.get("used", False):
            continue

        veh_dist = float(route.get("distance_km", 0.0))
        veh_load = route.get("load", 0)
        veh_cap = route.get("capacity", 0)
        route_order_ids = [str(oid) for oid in route.get("order_ids", [])]
        route_seq_str = " -> ".join(route.get("route_labels", []))

        veh_group = folium.FeatureGroup(
            name=f"{veh_id}: {veh_dist:.2f} km ({len(route_order_ids)} stops)",
            show=True,
        )

        # Build node sequence [depot_node, stop1_node, ..., stopK_node, depot_node]
        leg_nodes: List[int] = [depot_node]
        for oid in route_order_ids:
            if oid not in order_node_map:
                raise ValueError(f"Route order ID '{oid}' not found in `orders_df`.")
            leg_nodes.append(order_node_map[oid])
        leg_nodes.append(depot_node)

        # Trace each consecutive leg along actual road-network coordinates.
        full_road_coords: List[Tuple[float, float]] = []
        for u_node, v_node in zip(leg_nodes[:-1], leg_nodes[1:]):
            if precomputed_leg_paths is not None and (u_node, v_node) in precomputed_leg_paths:
                seg_coords = _nodes_to_road_latlon_path(
                    graph, precomputed_leg_paths[(u_node, v_node)]
                )
            else:
                seg_coords = _compute_leg_road_coords(
                    graph=graph,
                    src_node=u_node,
                    dst_node=v_node,
                    algorithm=algo,
                    leg_cache=leg_coord_cache,
                )

            if seg_coords:
                if not full_road_coords:
                    full_road_coords.extend(seg_coords)
                else:
                    full_road_coords.extend(
                        seg_coords[1:] if seg_coords[0] == full_road_coords[-1] else seg_coords
                    )

        if full_road_coords:
            all_points_for_bounds.extend(full_road_coords)
            route_popup_html = (
                f"<strong>{html.escape(veh_id)}</strong><br>"
                f"Distance: {veh_dist:.2f} km<br>"
                f"Load: {veh_load} / {veh_cap}<br>"
                f"Sequence: {html.escape(route_seq_str)}"
            )
            folium.PolyLine(
                locations=full_road_coords,
                color=color,
                weight=4.5,
                opacity=0.85,
                tooltip=f"{veh_id} | {veh_dist:.2f} km | {len(route_order_ids)} stops",
                popup=folium.Popup(route_popup_html, max_width=320),
            ).add_to(veh_group)

        # Plot each delivery stop along this vehicle's route with stop number & popup.
        for stop_num, oid in enumerate(route_order_ids, start=1):
            order_info = orders_lookup[oid]
            assigned_order_ids.add(oid)
            lat = float(order_info["latitude"])
            lon = float(order_info["longitude"])
            demand = order_info.get("package_demand", order_info.get("demand", "N/A"))
            priority = order_info.get("delivery_priority", order_info.get("priority", "N/A"))
            all_points_for_bounds.append((lat, lon))

            stop_popup_html = (
                f"<strong>Order ID: {html.escape(oid)}</strong><br>"
                f"Vehicle: {html.escape(veh_id)} (Stop #{stop_num})<br>"
                f"Package Demand: {html.escape(str(demand))}<br>"
                f"Priority: {html.escape(str(priority))}<br>"
                f"Coordinates: ({lat:.4f}, {lon:.4f})"
            )

            # Colored circle marker + clean stop sequence badge
            folium.CircleMarker(
                location=[lat, lon],
                radius=8,
                color="#ffffff",
                weight=2,
                fill=True,
                fill_color=color,
                fill_opacity=0.95,
                tooltip=f"{oid} | {veh_id} Stop #{stop_num}",
                popup=folium.Popup(stop_popup_html, max_width=260),
            ).add_to(veh_group)

            folium.Marker(
                location=[lat, lon],
                tooltip=f"{oid} | {veh_id} Stop #{stop_num}",
                popup=folium.Popup(stop_popup_html, max_width=260),
                icon=folium.DivIcon(
                    html=(
                        f'<div style="font-size:10px;font-weight:700;color:#fff;'
                        f'background:{color};border:1px solid #fff;border-radius:10px;'
                        f'padding:1px 5px;text-align:center;white-space:nowrap;'
                        f'box-shadow:0 1px 3px rgba(0,0,0,0.4);">'
                        f'{stop_num}</div>'
                    ),
                    icon_size=(22, 18),
                    icon_anchor=(11, 9),
                ),
            ).add_to(veh_group)

        veh_group.add_to(route_map)

    # Ensure any unassigned delivery locations in `orders_df` are still plotted clearly.
    unassigned_orders = [oid for oid in orders_lookup if oid not in assigned_order_ids]
    if unassigned_orders:
        unassigned_group = folium.FeatureGroup(name="Unassigned Orders", show=True)
        for oid in unassigned_orders:
            info = orders_lookup[oid]
            lat, lon = float(info["latitude"]), float(info["longitude"])
            all_points_for_bounds.append((lat, lon))
            folium.CircleMarker(
                location=[lat, lon],
                radius=7,
                color="#555",
                fill=True,
                fill_color="#999",
                fill_opacity=0.8,
                tooltip=f"{oid} (Unassigned)",
                popup=folium.Popup(f"<strong>Order ID: {html.escape(oid)}</strong><br>Unassigned", max_width=220),
            ).add_to(unassigned_group)
        unassigned_group.add_to(route_map)

    # Fit viewport around depot, stops, and road routes.
    if len(all_points_for_bounds) >= 2:
        lats = [p[0] for p in all_points_for_bounds]
        lons = [p[1] for p in all_points_for_bounds]
        route_map.fit_bounds([[min(lats), min(lons)], [max(lats), max(lons)]], padding=(30, 30))

    # Add floating route summary legend and interactive layer toggle.
    legend_html = _build_legend_html(optimization_result, depot_config, vehicle_color_map)
    route_map.get_root().html.add_child(folium.Element(legend_html))
    folium.LayerControl(collapsed=False).add_to(route_map)

    out_path = Path(output_html_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    route_map.save(str(out_path))
    logger.info("Saved interactive Folium route map to '%s'.", out_path)
    return out_path


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    from optimization_engine.data_processor import (
        load_and_validate_orders,
        load_depot_location,
        load_fleet_parameters,
        prepare_locations_with_depot,
    )
    from optimization_engine.optimizer import solve_cvrp

    orders = load_and_validate_orders(
        REPO_ROOT / "optimization_engine" / "data" / "sample_orders.csv",
        drop_invalid=False,
    )
    depot = load_depot_location()
    fleet = load_fleet_parameters()
    _, demands_arr = prepare_locations_with_depot(orders, depot)

    matrix_csv = DEFAULT_OUTPUT_DIR / "distance_matrix_astar.csv"
    cached_files = sorted(DEFAULT_CACHE_DIR.glob("*.graphml"))
    if not matrix_csv.exists() or not cached_files:
        print("Ensure distance_matrix_astar.csv and cached .graphml road network exist first.")
    else:
        dist_matrix = pd.read_csv(matrix_csv, index_col="location_id").to_numpy(dtype=np.float64)
        road_graph = load_cached_graph(cached_files[0])
        opt_result = solve_cvrp(
            distance_matrix=dist_matrix,
            demands=demands_arr,
            vehicle_capacities=fleet["vehicle_capacities"],
            order_ids=orders["order_id"].tolist(),
            num_vehicles=fleet["num_vehicles"],
            depot_index=0,
            depot_label=depot["depot_id"],
            time_limit_seconds=5.0,
        )
        saved_map = generate_route_map(
            orders_df=orders,
            depot_config=depot,
            optimization_result=opt_result,
            output_html_path=DEFAULT_MAP_PATH,
            graph_or_network=road_graph,
            path_algorithm="astar",
        )
        print(f"Interactive route map generated: {saved_map}")
