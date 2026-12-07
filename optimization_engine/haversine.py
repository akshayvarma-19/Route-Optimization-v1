"""Haversine great-circle distance utilities.

Computes straight-line spherical Earth distances in kilometers between
geographic coordinate pairs using Earth's mean radius (6371.0 km).

Important:
    Haversine distance is a straight-line (great-circle) estimate over a
    spherical Earth model, NOT actual road-network travel distance.
"""

import math
from typing import Union

import numpy as np

# Mean Earth radius in kilometers.
EARTH_RADIUS_KM: float = 6371.0

CoordinateValue = Union[int, float]


def _validate_coordinate_pair(lat: CoordinateValue, lon: CoordinateValue, label: str = "point") -> tuple[float, float]:
    """Validate and convert a (latitude, longitude) pair to finite floats.

    Raises:
        ValueError: If either value is a boolean, non-numeric, non-finite,
            or outside valid geographic bounds (lat in [-90, 90], lon in [-180, 180]).
    """
    if isinstance(lat, bool) or isinstance(lon, bool):
        raise ValueError(f"Invalid coordinates for {label}: boolean values are not allowed.")

    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except (TypeError, ValueError) as exc:
        raise ValueError(
            f"Invalid coordinates for {label}: latitude ({lat!r}) and longitude ({lon!r}) must be numeric."
        ) from exc

    if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
        raise ValueError(
            f"Invalid coordinates for {label}: latitude ({lat_f}) and longitude ({lon_f}) must be finite."
        )

    if not (-90.0 <= lat_f <= 90.0):
        raise ValueError(
            f"Invalid latitude for {label} ({lat_f}): must be within [-90, 90] degrees."
        )

    if not (-180.0 <= lon_f <= 180.0):
        raise ValueError(
            f"Invalid longitude for {label} ({lon_f}): must be within [-180, 180] degrees."
        )

    return lat_f, lon_f


def haversine(
    lat1: CoordinateValue,
    lon1: CoordinateValue,
    lat2: CoordinateValue,
    lon2: CoordinateValue,
) -> float:
    """Calculate the straight-line great-circle distance in kilometers between two coordinates.

    Note:
        This computes the straight-line spherical Earth distance using Earth's
        mean radius (6371 km) and does NOT account for road networks, turn
        restrictions, or elevation changes.

    Args:
        lat1: Latitude of the origin point in decimal degrees [-90, 90].
        lon1: Longitude of the origin point in decimal degrees [-180, 180].
        lat2: Latitude of the destination point in decimal degrees [-90, 90].
        lon2: Longitude of the destination point in decimal degrees [-180, 180].

    Returns:
        Straight-line distance between the two points in kilometers.

    Raises:
        ValueError: If any coordinate is non-numeric, non-finite, or out of range.
    """
    lat1_f, lon1_f = _validate_coordinate_pair(lat1, lon1, label="point 1")
    lat2_f, lon2_f = _validate_coordinate_pair(lat2, lon2, label="point 2")

    # Fast path for identical coordinates.
    if lat1_f == lat2_f and lon1_f == lon2_f:
        return 0.0

    # Convert decimal degrees to radians for trigonometric evaluation.
    phi1 = math.radians(lat1_f)
    phi2 = math.radians(lat2_f)
    dphi = math.radians(lat2_f - lat1_f)
    dlambda = math.radians(lon2_f - lon1_f)

    # Apply the Haversine formula:
    # a = sin^2(dphi / 2) + cos(phi1) * cos(phi2) * sin^2(dlambda / 2)
    sin_dphi_half = math.sin(dphi / 2.0)
    sin_dlambda_half = math.sin(dlambda / 2.0)
    a = (sin_dphi_half * sin_dphi_half) + (
        math.cos(phi1) * math.cos(phi2) * sin_dlambda_half * sin_dlambda_half
    )

    # Clamp `a` to [0.0, 1.0] to prevent floating-point rounding errors at antipodes.
    a_clamped = min(1.0, max(0.0, a))
    central_angle = 2.0 * math.asin(math.sqrt(a_clamped))

    return EARTH_RADIUS_KM * central_angle


# Alias preserved for modules referencing `haversine_distance`.
haversine_distance = haversine


def pairwise_haversine_matrix(coordinates: np.ndarray) -> np.ndarray:
    """Compute an (N, N) pairwise straight-line Haversine distance matrix in kilometers.

    Note:
        Produces straight-line great-circle estimates, not road-network distances.

    Args:
        coordinates: Array-like of shape (N, 2) containing [latitude, longitude] rows.

    Returns:
        Symmetric float64 NumPy array of shape (N, N) with distances in kilometers
        and zero diagonal.

    Raises:
        ValueError: If `coordinates` does not have shape (N, 2) or contains invalid values.
    """
    coords = np.asarray(coordinates, dtype=np.float64)
    if coords.ndim != 2 or coords.shape[1] != 2:
        raise ValueError(
            f"Expected 'coordinates' of shape (N, 2), got shape {coords.shape}."
        )
    if coords.shape[0] == 0:
        return np.empty((0, 0), dtype=np.float64)

    if not np.all(np.isfinite(coords)):
        raise ValueError("All coordinates must be finite numbers.")
    if np.any((coords[:, 0] < -90.0) | (coords[:, 0] > 90.0)):
        raise ValueError("All latitudes must be within [-90, 90] degrees.")
    if np.any((coords[:, 1] < -180.0) | (coords[:, 1] > 180.0)):
        raise ValueError("All longitudes must be within [-180, 180] degrees.")

    # Vectorized degree-to-radian conversion and pairwise differences.
    lat_rad = np.radians(coords[:, 0])[:, np.newaxis]
    lon_rad = np.radians(coords[:, 1])[:, np.newaxis]
    dlat = lat_rad - lat_rad.T
    dlon = lon_rad - lon_rad.T

    a = (
        np.sin(dlat / 2.0) ** 2
        + np.cos(lat_rad) * np.cos(lat_rad.T) * (np.sin(dlon / 2.0) ** 2)
    )
    a_clamped = np.clip(a, 0.0, 1.0)
    matrix = EARTH_RADIUS_KM * 2.0 * np.arcsin(np.sqrt(a_clamped))
    np.fill_diagonal(matrix, 0.0)

    return matrix


if __name__ == "__main__":
    # Sample Bengaluru coordinates: Koramangala Depot -> Indiranagar & Whitefield
    depot = (12.9352, 77.6245)
    indiranagar = (12.9784, 77.6408)
    whitefield = (12.9698, 77.7500)

    d_ind = haversine(*depot, *indiranagar)
    d_wht = haversine(*depot, *whitefield)
    print(f"Straight-line Haversine (Depot -> Indiranagar): {d_ind:.3f} km")
    print(f"Straight-line Haversine (Depot -> Whitefield):  {d_wht:.3f} km")
