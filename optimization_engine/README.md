# Optimization Engine (`optimization_engine/`)

The **Optimization Engine** implements the graph algorithms, road-network distance matrix pipeline, **Google OR-Tools** Capacitated Vehicle Routing Problem (**CVRP**) solver, naive routing baselines, cost-benefit analysis, and **Folium** interactive route visualization for the **Last-Mile Delivery Route Optimization System**.

---

## Directory Structure

```text
optimization_engine/
├── data/
│   ├── cache/                             # Cached OpenStreetMap .graphml road networks
│   └── sample_orders.csv                  # 20 sample Bengaluru delivery orders (total demand: 288)
├── outputs/
│   ├── distance_matrix_astar.csv          # N x N road-network distance matrix (km) via A*
│   ├── distance_matrix_dijkstra.csv       # N x N road-network distance matrix (km) via Dijkstra
│   ├── distance_matrix_stats_astar.json   # A* query, node-exploration, and timing stats
│   ├── distance_matrix_stats_dijkstra.json# Dijkstra query, node-exploration, and timing stats
│   ├── distance_matrix_comparison.csv     # Side-by-side Dijkstra vs. A* matrix metrics
│   ├── optimized_routes.csv               # Ordered stop-by-stop vehicle assignments
│   ├── cost_analysis_report.csv           # Baseline vs. OR-Tools cost-benefit comparison
│   └── optimized_routes_map.html          # Interactive Folium map along actual road paths
├── data_processor.py                      # CSV loading, validation, depot/fleet parameter loading
├── haversine.py                           # Straight-line great-circle distance (R = 6371 km)
├── road_network.py                        # OSMnx driving road network download, DiGraph & caching
├── dijkstra.py                            # From-scratch Dijkstra shortest path using heapq
├── astar.py                               # From-scratch A* shortest path using heapq & Haversine h(n)
├── distance_matrix.py                     # N x N kilometer matrix builder (Dijkstra or A*)
├── optimizer.py                           # Google OR-Tools CVRP solver (RoutingModel)
├── baseline.py                            # Sequential and fixed-seed random naive baselines
├── cost_analysis.py                       # Distance, vehicle, time, and cost reduction analysis
├── map_generator.py                       # Interactive Folium map using actual road coordinates
├── main.py                                # Central CLI and end-to-end pipeline orchestrator
└── README.md                              # Module documentation
```

---

## Installation Instructions (Windows)

From the repository root, create and activate a Python virtual environment (Python 3.10+):

```powershell
python -m venv venv
.\venv\Scripts\Activate.ps1
```

Install the required Python packages used by the optimization engine:

```powershell
pip install --upgrade pip
pip install pandas numpy osmnx networkx ortools folium
```

---

## Execution Instructions

### Run the Complete Pipeline

From **inside `optimization_engine/`**:

```powershell
cd optimization_engine
python main.py
```

Or from the **repository root**:

```powershell
python optimization_engine/main.py
```

### Configurable CLI Options

```powershell
# Use Dijkstra instead of A* (default: astar)
python optimization_engine/main.py --algorithm dijkstra

# Choose baseline strategy: sequential, random, or both (default: both)
python optimization_engine/main.py --baseline sequential --seed 42

# Specify custom orders CSV, output directory, or OR-Tools solver time limit
python optimization_engine/main.py --orders optimization_engine/data/sample_orders.csv --output-dir optimization_engine/outputs --time-limit 5

# Force re-downloading the OpenStreetMap road network instead of reading local cache
python optimization_engine/main.py --force-refresh-graph
```

### Run Individual Modules

Each module can also be executed directly from the repository root for standalone checks:

```powershell
python optimization_engine/data_processor.py
python optimization_engine/haversine.py
python optimization_engine/road_network.py
python optimization_engine/dijkstra.py
python optimization_engine/astar.py
python optimization_engine/distance_matrix.py
python optimization_engine/optimizer.py
python optimization_engine/baseline.py
python optimization_engine/cost_analysis.py
python optimization_engine/map_generator.py
```

---

## Sample Dataset & Configuration

- **Orders (`data/sample_orders.csv`):** 20 delivery orders in Bengaluru, India with unique `order_id`s (`ORD-001`–`ORD-020`), `latitude`, `longitude`, `package_demand` (total: `288`), and `delivery_priority` (`High`, `Medium`, `Low`).
- **Depot (`DEPOT_CONFIG` in `main.py`):** `DEPOT-BLR-01` at `(12.9352, 77.6245)` (Koramangala, Bengaluru), kept separate from the delivery orders DataFrame.
- **Fleet (`FLEET_CONFIG` in `main.py`):** `4` vehicles with `[100, 100, 100, 100]` capacity (`400` total capacity), `average_speed_kmph = 28.0`, and `cost_per_km = 12.0`.
- **Road Region (`REGION_CONFIG` in `main.py` / `DEFAULT_REGION_CONFIG` in `road_network.py`):** Configurable by `place_name`, `bbox` `(west, south, east, north)`, or `center_point` + `dist_meters`. Defaults to a `1000 m` driving network around the Koramangala depot (`972` nodes, `2465` directed edges) cached locally in `data/cache/`.

---

## Algorithm Explanations

### 1. Haversine Formula (`haversine.py`)
Computes straight-line spherical Earth distance using $R = 6371\text{ km}$:

$$a = \sin^2\left(\frac{\Delta\phi}{2}\right) + \cos(\phi_1)\cos(\phi_2)\sin^2\left(\frac{\Delta\lambda}{2}\right), \quad d = 2R\arcsin(\sqrt{a})$$

Haversine is a straight-line estimate—**not** actual road-network distance—and is used as an admissible heuristic in A\*.

### 2. OpenStreetMap Directed Road Network (`road_network.py`)
Downloads drivable roads (`network_type="drive"`) via **OSMnx**, isolates the largest strongly connected component, converts parallel edges into a weighted directed NetworkX graph (`nx.DiGraph`) with distances stored in meters (`weight` and `length`), and caches the GraphML file locally in `data/cache/` so subsequent runs work offline without re-downloading.

### 3. Dijkstra's Algorithm (`dijkstra.py`)
Implemented from scratch using Python's `heapq` min-heap priority queue over directed outgoing edges weighted in meters. It settles nodes in ascending order of exact cumulative distance from `source` and stops early once `destination` is settled. In `distance_matrix.py`, single-source multi-target Dijkstra computes all pairwise distances from each unique snapped node in a single pass.

### 4. A\* Search (`astar.py`)
Implemented from scratch using `heapq` ordered by:

$$f(n) = g(n) + h(n)$$

where:
- **$g(n)$** is the exact cumulative road-network distance (in meters) from `source` to node $n$,
- **$h(n)$** is the straight-line Haversine distance (in meters) from $n$ to `destination` (admissible because straight-line distance never exceeds true road distance),
- **$f(n)$** estimates total source-to-destination distance through $n$.

Both Dijkstra and A\* produce identical shortest road-network distances on the same directed graph while A\* focuses exploration toward the destination.

### 5. Capacitated Vehicle Routing Problem (`optimizer.py`)
Uses **Google OR-Tools** (`RoutingIndexManager`, `RoutingModel`) with:
- Integer-scaled meter distance transit callback (`km * 1000`) as the fleet distance minimization objective.
- Unary demand callback + `AddDimensionWithVehicleCapacity` enforcing heterogeneous or uniform vehicle capacities.
- `FirstSolutionStrategy.PATH_CHEAPEST_ARC` combined with `LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH`.
- Exact single-visit coverage per delivery order, depot start/return per vehicle, and graceful infeasibility handling.

### 6. Naive Baselines & Cost-Benefit Analysis (`baseline.py`, `cost_analysis.py`)
Compares OR-Tools routes against two capacity-respecting baselines using the exact same distance matrix and fleet:
- **Sequential baseline:** Assigns orders in CSV row order.
- **Random baseline:** Assigns orders in a reproducible shuffled order (`seed=42`).

Distance reduction percentage is computed as:

$$\text{Distance Reduction (\%)} = \frac{\text{Baseline Distance} - \text{Optimized Distance}}{\text{Baseline Distance}} \times 100$$

---

## Output Descriptions (`outputs/`)

| File | Description |
|---|---|
| `distance_matrix_<algo>.csv` | Labeled $(N \times N)$ road-network distance matrix in kilometers (`DEPOT-BLR-01` at index 0, followed by `ORD-001`–`ORD-020`), with zero diagonal. |
| `distance_matrix_stats_<algo>.json` | Query counts, avoided redundant searches, explored nodes, execution time, and distance statistics for `astar` or `dijkstra`. |
| `distance_matrix_comparison.csv` | Combined comparison table of Dijkstra vs. A\* matrix computation metrics. |
| `optimized_routes.csv` | Stop-by-stop delivery manifest listing `vehicle_id`, `stop_sequence`, `order_id`, coordinates, demand, priority, vehicle load/capacity, and route distance. |
| `cost_analysis_report.csv` | Comparison table of total distance, vehicles used, average distance per vehicle, estimated travel time, operating cost, and percentage improvements. |
| `optimized_routes_map.html` | Interactive Folium map with depot marker, order popups, per-vehicle color-coded road-network polylines, layer toggles, and a floating route summary legend. |

---

## Verified Sample Run Summary

Running `python main.py` on `data/sample_orders.csv` (20 orders, total demand `288`, `4` vehicles × `100` capacity) against the cached Koramangala road network (`972` nodes, `2465` directed edges) produced:
- **Distance Matrix (`21x21`):** `0.000000000 km` max difference between Dijkstra (`66.64 ms`, `11` queries, `10,638` explored nodes) and A\* (`247.94 ms`, `110` queries, `24,544` explored nodes).
- **OR-Tools CVRP:** `14.7802 km` total distance across `3/4` vehicles used (`VEH-2`: `4.5304 km`, load `94/100`; `VEH-3`: `6.3663 km`, load `100/100`; `VEH-4`: `3.8835 km`, load `94/100`).
- **Sequential Baseline:** `35.5048 km` across `4/4` vehicles (`58.37%` distance reduction and `1` fewer vehicle with OR-Tools).
- **Random Baseline (`seed=42`):** `42.5149 km` across `4/4` vehicles (`65.24%` distance reduction and `1` fewer vehicle with OR-Tools).
