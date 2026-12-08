"""
Mathematical validation service (Phase 8).

Validates extracted measurements against each other:
    - Stated area vs. calculated area (length × width)
    - Stated area vs. geometry-derived area
    - Dimension consistency

Validation statuses:
    valid   — all checks pass within tolerance
    warning — minor discrepancy detected (< 5%)
    error   — significant discrepancy (>= 5%)
    unknown — insufficient data to validate

RULES:
- Never silently change stated values.
- Never hide discrepancies.
- Always report both values when they conflict.
- Tolerance is applied for rounding differences.
"""

from __future__ import annotations

import logging
import json
from typing import Any, Dict, List, Optional, Tuple

log = logging.getLogger(__name__)
from app.config import settings


def validate_measurements(
    length_m: Optional[float],
    width_m: Optional[float],
    stated_area_m2: Optional[float],
    geometry_area_m2: Optional[float],
) -> Dict[str, Any]:
    """
    Validate all available measurements against each other.

    Args:
        length_m: Observed length in metres.
        width_m: Observed width in metres.
        stated_area_m2: Area explicitly stated in the survey.
        geometry_area_m2: Area calculated from polygon geometry.

    Returns:
        Dict with:
            status: "valid" | "warning" | "error" | "unknown"
            warnings: list of warning strings
            area_match: bool or None
            dimension_match: bool or None
            area_discrepancy_pct: float or None
            calculated_area_m2: float or None (from l × w)
    """
    from app.utils.math_utils import calculate_area_discrepancy_pct

    warnings: List[str] = []
    dimension_area = length_m * width_m if length_m is not None and width_m is not None else None
    comparison_area = dimension_area if dimension_area is not None else geometry_area_m2
    discrepancy = None
    area_match = None
    geometry_consistent = None
    dimension_discrepancy = None

    if stated_area_m2 is not None and comparison_area is not None:
        discrepancy = calculate_area_discrepancy_pct(stated_area_m2, comparison_area)
        area_match = discrepancy <= settings.area_tolerance_pct
        if not area_match:
            severity = "warning" if discrepancy < settings.area_error_threshold_pct else "error"
            warnings.append(
                f"Area discrepancy: stated={stated_area_m2:.2f} m², "
                f"calculated={comparison_area:.2f} m² ({discrepancy:.1f}% difference). [{severity}]"
            )

    if geometry_area_m2 is not None and dimension_area is not None:
        geometry_discrepancy = calculate_area_discrepancy_pct(dimension_area, geometry_area_m2)
        dimension_discrepancy = geometry_discrepancy
        geometry_consistent = geometry_discrepancy <= settings.area_tolerance_pct
        if not geometry_consistent:
            warnings.append(
                f"Geometry area differs from the dimension product by {geometry_discrepancy:.1f}%."
            )

    if not warnings and (comparison_area is not None or geometry_area_m2 is not None):
        status = "valid"
    elif any("[error]" in warning for warning in warnings):
        status = "error"
    elif warnings:
        status = "warning"
    else:
        status = "unknown"

    return {
        "status": status,
        "warnings": warnings,
        "area_match": area_match,
        "dimension_match": area_match if dimension_area is not None and stated_area_m2 is not None else None,
        "geometry_consistent": geometry_consistent,
        "area_discrepancy_pct": discrepancy,
        "dimension_discrepancy_pct": dimension_discrepancy,
        "calculated_area_m2": comparison_area,
    }


def _coordinates_for_topology(plot) -> tuple[list[list[float]] | None, str | None]:
    geometry = getattr(plot, "geometry", None)
    if not geometry:
        return None, None
    raw = geometry.pixel_coordinates_json or geometry.real_world_coordinates_json
    space = "image_pixels" if geometry.pixel_coordinates_json else "survey_coordinates"
    if not raw:
        return None, space
    try:
        coordinates = json.loads(raw)
        if not isinstance(coordinates, list):
            return None, space
        return [[float(point[0]), float(point[1])] for point in coordinates], space
    except (TypeError, ValueError, IndexError):
        return None, space


def revalidate_persisted_plots(plots: list) -> None:
    """Refresh validation after manual geometry changes, undo, or redo.

    This uses stored geometry only. It never changes a boundary or fills an
    unknown measurement in an attempt to make a check pass.
    """
    from app.database.models import Validation
    from app.services.geometry_service import _topology_for_polygon

    for plot in plots:
        points, coordinate_space = _coordinates_for_topology(plot)
        peers: list[tuple[str, list[list[float]]]] = []
        for other in plots:
            if other is plot:
                continue
            other_points, other_space = _coordinates_for_topology(other)
            if other_points and other_space == coordinate_space:
                peers.append((other.plot_number or other.id, other_points))

        topology = _topology_for_polygon(points, peers)
        measurement = getattr(plot, "measurements", None)
        geometry = getattr(plot, "geometry", None)
        checks = validate_measurements(
            length_m=measurement.length_m if measurement else None,
            width_m=measurement.width_m if measurement else None,
            stated_area_m2=measurement.stated_area_m2 if measurement else None,
            geometry_area_m2=geometry.calculated_area_m2 if geometry else None,
        )
        warnings = list(checks["warnings"])
        has_error = checks["status"] == "error"
        if not points:
            warnings.append("Plot boundary is not available; review required before relying on this plot geometry.")
        if topology["geometry_valid"]["status"] == "fail":
            warnings.append("Plot polygon is invalid or self-intersecting.")
            has_error = True
        if topology["overlaps"]["status"] == "fail":
            warnings.append("Plot polygon overlaps another reconstructed plot.")
            has_error = True
        if plot.status == "uncertain":
            warnings.append("Plot association remains uncertain and requires review.")

        validation = getattr(plot, "validation", None)
        if validation is None:
            validation = Validation(plot_id=plot.id)
            plot.validation = validation
        validation.status = "error" if has_error else ("warning" if warnings else checks["status"])
        validation.warnings_json = json.dumps(list(dict.fromkeys(warnings)), ensure_ascii=False)
        validation.area_match = checks["area_match"]
        validation.dimension_match = checks["dimension_match"]
        validation.geometry_consistent = checks["geometry_consistent"]
        validation.area_discrepancy_pct = checks["area_discrepancy_pct"]
        validation.dimension_discrepancy_pct = checks["dimension_discrepancy_pct"]
        try:
            details = json.loads(validation.details_json or "{}")
            if not isinstance(details, dict):
                details = {}
        except (TypeError, ValueError):
            details = {}
        details.update({
            "topology": topology,
            "coordinate_space": coordinate_space,
            "calculated_area_m2": geometry.calculated_area_m2 if geometry else None,
        })
        validation.details_json = json.dumps(details, ensure_ascii=False)
