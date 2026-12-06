# Last-Mile Delivery Route Optimization System

> **Project Status:** 🚧 **Initial Setup / Under Active Development**  
> This repository is currently in its foundational stage. The architecture, deliverables, and module structure outlined below reflect the planned system design and ongoing development roadmap.

---

## Table of Contents

- [Project Overview](#project-overview)
- [Project Objectives](#project-objectives)
- [System Architecture](#system-architecture)
- [Algorithmic & Mathematical Foundations](#algorithmic--mathematical-foundations)
- [Key Features & User Roles](#key-features--user-roles)
- [Project Deliverables](#project-deliverables)
- [Technology Stack](#technology-stack)
- [Expected Repository Structure](#expected-repository-structure)
- [Team Structure & Responsibilities](#team-structure--responsibilities)
- [Installation Instructions (Windows)](#installation-instructions-windows)
- [Execution Instructions](#execution-instructions)
- [Screenshots & Demo](#screenshots--demo)
- [Future Enhancements](#future-enhancements)
- [Contributing & Version Control](#contributing--version-control)

---

## Project Overview

The **Last-Mile Delivery Route Optimization System** is designed to improve the efficiency of last-mile logistics by computing optimized delivery routes for a fleet of vehicles. Given a set of delivery orders (locations, demand/package weights) and fleet parameters (number of vehicles, depot coordinates, vehicle capacities), the system generates efficient multi-vehicle routes that minimize total travel distance and estimated travel time while respecting real-world operational constraints.

In addition to computing optimal routes with **Google OR-Tools**, the planned platform pairs a **FastAPI** backend and **React.js** web interface with **Machine Learning (Scikit-learn)** support, **Folium** interactive map visualization, and a **Cost-Benefit Analysis** module that benchmarks optimized routes against a naive routing baseline.

---

## Project Objectives

1. **Multi-Vehicle Route Optimization:** Optimize delivery routes across multiple vehicles operating from a central depot.
2. **Distance & Time Minimization:** Minimize total fleet travel distance and estimated travel time.
3. **Order-to-Vehicle Assignment:** Assign delivery orders efficiently across available vehicles in the fleet.
4. **Capacity Constraint Enforcement:** Respect individual or fleet vehicle capacity constraints when building routes.
5. **Interactive Map Visualization:** Visualize depot locations, delivery stops, and color-coded vehicle routes on an interactive map.
6. **Baseline Benchmarking:** Compare optimized routing performance against a naive baseline routing strategy.
7. **Cost-Benefit Reporting:** Generate a structured cost-benefit analysis report quantifying operational improvements.

---

## System Architecture

The system follows a modular architecture connecting the web frontend, REST API backend, data processing pipeline, machine learning module, and OR-Tools optimization engine:

```mermaid
flowchart LR
    subgraph Client["Frontend Layer"]
        FE["React.js + Tailwind CSS<br/>(Admin Dashboard & Driver Portal)"]
    end

    subgraph API["Backend Layer"]
        BE["Python + FastAPI<br/>(REST API, Auth, Orchestration)"]
    end

    subgraph Core["Processing, ML & Optimization"]
        DATA["Dataset & Data Processing<br/>(Pandas, NumPy, CSV Ingestion)"]
        ML["Machine Learning Module<br/>(Scikit-learn: Travel Time / Demand Estimation)"]
        OPT["Optimization Engine<br/>(Google OR-Tools + Haversine Distance Matrix)"]
    end

    subgraph Outputs["Generated Artifacts"]
        MAP["Interactive Folium Map<br/>(HTML Route Visualization)"]
        CBA["Cost-Benefit Analysis<br/>(Baseline vs. Optimized Report)"]
    end

    FE <-->|"HTTP / JSON API"| BE
    BE -->|"Load & Validate Orders / Fleet"| DATA
    DATA -->|"Cleaned Orders & Features"| ML
    DATA -->|"Coordinates & Capacity Constraints"| OPT
    ML -->|"Predicted Travel Times / Weights"| OPT
    OPT -->|"Optimized Sequences & Metrics"| BE
    OPT -->|"Route Coordinates"| MAP
    OPT -->|"Comparison Metrics"| CBA
    MAP -->|"Served / Embedded HTML"| FE
    CBA -->|"Analytics & Downloads"| FE
```

### Module Communication Flow

1. **Frontend (`frontend/`)** sends uploaded CSV orders, fleet configurations, and driver status updates to the **FastAPI Backend (`backend/`)**.
2. **Backend** validates inputs and delegates raw order and fleet data to the **Dataset & Data Processing** pipeline (`Pandas` / `NumPy`).
3. **Machine Learning Module (`Scikit-learn`)** consumes processed features to assist with predictive estimates (such as travel-time or delivery effort estimation) where applicable.
4. **Optimization Engine (`optimization_engine/`)** computes pairwise geographic distances via the **Haversine Formula**, solves the Capacitated Vehicle Routing Problem (**CVRP**) using **Google OR-Tools**, and evaluates a naive baseline for comparison.
5. **Outputs (`outputs/`)** store generated **Folium** interactive HTML maps and **Cost-Benefit Analysis** reports, which are exposed back to the Admin and Driver interfaces via the Backend.

---

## Algorithmic & Mathematical Foundations

### 1. Travelling Salesman Problem (TSP)
The **Travelling Salesman Problem (TSP)** seeks the shortest possible route that visits a given set of locations exactly once and returns to the starting point (depot). While TSP models a single vehicle without load limits, it forms the single-route building block of multi-vehicle routing.

### 2. Vehicle Routing Problem (VRP)
The **Vehicle Routing Problem (VRP)** generalizes the TSP to a fleet of $K$ vehicles starting and ending at a shared depot. The goal is to partition all customer delivery stops among the available vehicles and determine the visiting order for each vehicle so that every customer is served exactly once and total fleet travel cost (distance or time) is minimized.

### 3. Capacitated Vehicle Routing Problem (CVRP)
The **Capacitated Vehicle Routing Problem (CVRP)** extends VRP by introducing a real-world payload constraint: each delivery order $i$ has a demand $q_i$ (e.g., weight or parcel volume), and each vehicle $k$ has a maximum carrying capacity $Q_k$. A route is feasible only if the sum of demands assigned to vehicle $k$ does not exceed $Q_k$:

$$\sum_{i \in R_k} q_i \le Q_k \quad \forall k \in \{1, \dots, K\}$$

In this project, **Google OR-Tools** is used to model and solve the CVRP using distance matrices and capacity dimensions.

### 4. Haversine Formula
To compute realistic great-circle distances between geographic coordinates $(\phi_1, \lambda_1)$ and $(\phi_2, \lambda_2)$ (latitude and longitude in radians) on a spherical Earth of radius $R \approx 6{,}371\text{ km}$, the system uses the **Haversine Formula**:

$$a = \sin^2\left(\frac{\Delta \phi}{2}\right) + \cos(\phi_1)\cos(\phi_2)\sin^2\left(\frac{\Delta \lambda}{2}\right)$$

$$d = 2R \cdot \arcsin\left(\sqrt{a}\right)$$

where $\Delta\phi = \phi_2 - \phi_1$ and $\Delta\lambda = \lambda_2 - \lambda_1$. The resulting pairwise distance matrix serves as the cost matrix for both the naive baseline and the OR-Tools solver.

---

## Key Features & User Roles

> **Note:** All role-based workflows and UI features listed below are **planned / under development** as part of the full-stack application build.

### Admin Role (`ADMIN`)
- **Dashboard & Analytics:** Overview of fleet utilization, delivery volume, and optimization summaries.
- **Upload Delivery Orders:** Import delivery order batches (e.g., CSV files with coordinates and demand).
- **Manage Vehicles & Drivers:** Add, update, and assign vehicles and drivers within the fleet.
- **Configure Fleet Capacity:** Set vehicle counts, depot location, and capacity limits prior to optimization.
- **Run Route Optimization:** Trigger the OR-Tools solver against current orders and fleet settings.
- **View All Optimized Routes:** Inspect stop sequences and interactive Folium route maps across all vehicles.
- **View Cost-Benefit Analysis:** Compare optimized routing metrics against the naive baseline.
- **Download Reports:** Export route plans and cost-benefit reports.

### Driver Role (`DRIVER`)
- **Driver Login:** Authenticated portal for individual delivery drivers.
- **View Assigned Vehicle & Route:** Access the specific vehicle and route assigned for the active dispatch.
- **View Ordered Delivery Stops:** Follow the optimized stop-by-stop delivery sequence.
- **View Delivery Details:** Inspect customer/order details and load requirements per stop.
- **Mark Orders as Delivered:** Update delivery completion status in real time.
- **View Pending & Completed Orders:** Track remaining stops alongside completed deliveries.

---

## Project Deliverables

| # | Deliverable | Description | Status |
|---|---|---|---|
| 1 | **Optimization Engine** | Python script accepting a CSV of delivery orders and fleet parameters to generate optimized delivery sequences per vehicle using Google OR-Tools. | Planned / In Development |
| 2 | **Interactive Map** | HTML map generated with Folium displaying the depot, delivery stops, and distinct color-coded polylines for each vehicle route. | Planned / In Development |
| 3 | **Cost-Benefit Analysis** | Comparative evaluation between a naive baseline routing strategy and optimized routing, reporting total distance, vehicles used, estimated travel time, and percentage improvement. | Planned / In Development |

---

## Technology Stack

| Layer / Domain | Technologies |
|---|---|
| **Frontend** | React.js, Tailwind CSS |
| **Backend** | Python, FastAPI |
| **Optimization** | Google OR-Tools |
| **Data Processing** | Pandas, NumPy |
| **Machine Learning** | Scikit-learn |
| **Map Visualization** | Folium |
| **Distance Calculation** | Haversine Formula |
| **Version Control** | Git, GitHub |

---

## Expected Repository Structure

> **Note:** The directory layout below represents the **target repository structure**. Only `README.md` is currently present in the repository while individual modules are being developed.

```text
Route-Optimization-v1/
├── frontend/               # React.js + Tailwind CSS application (Admin & Driver portals)
├── backend/                # FastAPI server, API routes, schemas, and authentication
├── optimization_engine/    # OR-Tools CVRP solver, Haversine matrix, Folium map & baseline comparison
├── data/                   # Input CSV datasets (delivery orders & fleet parameters)
├── outputs/                # Generated Folium HTML maps and cost-benefit analysis reports
├── requirements.txt        # Python dependencies for backend, ML, and optimization engine
└── README.md               # Project documentation
```

---

## Team Structure & Responsibilities

| Team Member | Role / Domain | Primary Responsibilities |
|---|---|---|
| **Member 1** | Dataset & Data Processing | Data sourcing/preparation, CSV schema design, data cleaning, validation, and preprocessing with Pandas & NumPy. |
| **Member 2** | Machine Learning | Feature engineering and predictive modeling with Scikit-learn (e.g., travel time / demand estimation). |
| **Member 3** | Algorithm & Route Optimization | Haversine distance matrix implementation, OR-Tools CVRP modeling, naive baseline comparison, Folium map generation, and cost-benefit calculation. |
| **Member 4** | Backend Development | FastAPI REST endpoints, request/response validation, integration with ML and optimization modules, and role-based workflows. |
| **Member 5** | Frontend Development | React.js & Tailwind CSS UI implementation for Admin dashboard, route/map viewing, report downloads, and Driver delivery portal. |

---

## Installation Instructions (Windows)

Follow the steps below to set up the project environment on **Windows** (using PowerShell or Command Prompt).

### Prerequisites

- **Git:** [Download Git for Windows](https://git-scm.com/download/win)
- **Python 3.10+:** [Download Python for Windows](https://www.python.org/downloads/windows/) *(check "Add Python to PATH" during installation)*
- **Node.js (LTS) & npm:** [Download Node.js](https://nodejs.org/) *(required once `frontend/` is added)*

### 1. Clone the Repository

```powershell
git clone https://github.com/akshayvarma-19/Route-Optimization-v1.git
cd Route-Optimization-v1
```

### 2. Set Up Python Virtual Environment & Dependencies

Once `requirements.txt` is added to the repository, create and activate a virtual environment:

```powershell
python -m venv venv
.\venv\Scripts\Activate.ps1
```

> **Tip:** If PowerShell blocks script execution, run `Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser` once, or activate using Command Prompt (`venv\Scripts\activate.bat`).

Install the Python dependencies:

```powershell
pip install --upgrade pip
pip install -r requirements.txt
```

### 3. Set Up Frontend Dependencies

Once the `frontend/` directory is added to the repository:

```powershell
cd frontend
npm install
cd ..
```

---

## Execution Instructions

> **Note:** The commands below reflect the planned execution workflow once the corresponding modules (`optimization_engine/`, `backend/`, and `frontend/`) are committed to the repository.

### 1. Run the Optimization Engine (Standalone Script)

```powershell
.\venv\Scripts\Activate.ps1
python optimization_engine/<optimizer_script>.py
```
*(Replace `<optimizer_script>.py` with the final entry-point script name once implemented.)*  
Expected outputs (interactive Folium `.html` map and cost-benefit summary) will be written to `outputs/`.

### 2. Run the FastAPI Backend Server

```powershell
.\venv\Scripts\Activate.ps1
uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
```
Once running, interactive API documentation will be available at `http://127.0.0.1:8000/docs`.

### 3. Run the React Frontend

In a separate PowerShell terminal:

```powershell
cd frontend
npm start
```
*(Or `npm run dev` if configured with Vite.)*

---

## Screenshots & Demo

> **Placeholders:** Screenshots, generated Folium map previews, and demo links will be added here as modules are completed.

- **Live Demo URL:** `[Add Deployed Application Link Here]`
- **Video Walkthrough:** `[Add Demo Video Link Here]`

| View | Preview |
|---|---|
| Admin Dashboard | `[Add Admin Dashboard Screenshot Here]` |
| Interactive Folium Route Map | `[Add Folium Map Screenshot Here]` |
| Cost-Benefit Analysis Report | `[Add Cost-Benefit Analysis Screenshot Here]` |
| Driver Delivery Portal | `[Add Driver Portal Screenshot Here]` |

---

## Future Enhancements

- **Time Windows (VRPTW):** Support customer-specified delivery time windows and service durations at each stop.
- **Live Traffic & Road Network Routing:** Integrate road-network distance/duration APIs (e.g., OSRM or OpenRouteService) for real-time traffic-aware routing alongside Haversine estimates.
- **Dynamic Order Insertion:** Allow real-time re-optimization when urgent or last-minute orders arrive mid-shift.
- **Multi-Depot Support:** Extend the solver to handle multiple fulfillment hubs and regional depots.
- **Live GPS Driver Tracking:** Stream real-time driver coordinates to the Admin dashboard for live ETA updates.
- **Automated PDF/CSV Report Exports:** Provide downloadable executive summaries and driver manifests directly from the UI.

---

## Contributing & Version Control

1. Create a feature branch from `main`:
   ```powershell
   git checkout -b feature/<module-or-feature-name>
   ```
2. Commit your changes with clear, descriptive messages:
   ```powershell
   git add .
   git commit -m "Describe your change concisely"
   ```
3. Push your branch and open a Pull Request on GitHub for review.
