"""
Geometry correction routes.

POST /api/geometry/{plot_id}/correct — submit a manual geometry correction
GET  /api/geometry/{plot_id}         — retrieve current geometry for a plot
GET  /api/geometry/{plot_id}/history — retrieve correction history
"""

import json
import math
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.database.engine import get_db
from app.database.models import Geometry, ManualCorrection, Measurement, Plot, Validation
from app.config import settings
from app.schemas.correction import ManualCorrectionCreate, ManualCorrectionResponse
from app.schemas.geometry import GeometryCorrectionResponse, GeometrySchema
from app.utils.math_utils import (
    area_m2_to_hectares, calculate_polygon_area, compute_bounding_box, is_polygon_convex,
)
from app.services.geometry_service import _polygons_overlap, _valid_polygon

router = APIRouter()


def _distance(a: list[float], b: list[float]) -> float:
    return math.hypot(float(a[0]) - float(b[0]), float(a[1]) - float(b[1]))


def _propagate_exact_shared_edges(
    old_points: list[list[float]],
    new_points: list[list[float]],
    other_points: list[list[float]],
    tolerance: float = 2.0,
) -> list[list[float]]:
    """Move a neighbour only when it shares an entire observed edge.

    A nearby vertex alone is not enough evidence for a shared boundary. This
    deliberately leaves uncertain neighbouring geometry unchanged for review.
    """
    updated = [[float(x), float(y)] for x, y in other_points]
    if len(old_points) != len(new_points) or len(old_points) < 2 or len(updated) < 2:
        return updated
    for index, old_start in enumerate(old_points):
        old_end = old_points[(index + 1) % len(old_points)]
        new_start = new_points[index]
        new_end = new_points[(index + 1) % len(new_points)]
        if _distance(old_start, new_start) <= 0.1 and _distance(old_end, new_end) <= 0.1:
            continue
        for other_index, other_start in enumerate(other_points):
            next_index = (other_index + 1) % len(other_points)
            other_end = other_points[next_index]
            same_direction = _distance(old_start, other_start) <= tolerance and _distance(old_end, other_end) <= tolerance
            reverse_direction = _distance(old_start, other_end) <= tolerance and _distance(old_end, other_start) <= tolerance
            if same_direction:
                updated[other_index] = [float(new_start[0]), float(new_start[1])]
                updated[next_index] = [float(new_end[0]), float(new_end[1])]
            elif reverse_direction:
                updated[other_index] = [float(new_end[0]), float(new_end[1])]
                updated[next_index] = [float(new_start[0]), float(new_start[1])]
    return updated


@router.post(
    "/geometry/{plot_id}/correct",
    response_model=GeometryCorrectionResponse,
    status_code=status.HTTP_200_OK,
    summary="Submit manual geometry correction",
    description=(
        "Submit a user-corrected polygon for a plot. "
        "The previous geometry is preserved in the correction history. "
        "The geometry source is set to 'manual'. "
        "Area and bounding box are recalculated from the new coordinates."
    ),
)
async def correct_geometry(
    plot_id: str,
    correction: ManualCorrectionCreate,
    db: AsyncSession = Depends(get_db),
) -> GeometryCorrectionResponse:
    """Apply a manual geometry correction to a plot."""

    # ── Verify plot exists ─────────────────────────────────────────────────────
    result = await db.execute(
        select(Plot)
        .where(Plot.id == plot_id)
        .options(
            selectinload(Plot.geometry),
            selectinload(Plot.measurements),
            selectinload(Plot.validation),
        )
    )
    plot = result.scalar_one_or_none()
    if not plot:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Plot '{plot_id}' not found.",
        )

    # ── Preserve every affected geometry before any mutation ───────────────────
    from app.services.revision_service import add_revision, snapshot_plot_geometry

    previous_states = {plot.id: snapshot_plot_geometry(plot)}
    coords = correction.real_world_coordinates or correction.pixel_coordinates
    if not coords:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Invalid polygon coordinates.")
    coords = [[float(p[0]), float(p[1])] for p in coords]
    poly_error = _validate_polygon(coords)
    if poly_error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=poly_error)
    if not _valid_polygon(coords):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Invalid polygon coordinates.")

    is_pixel = correction.pixel_coordinates is not None
    unit = None if is_pixel else correction.real_world_unit
    if not is_pixel and unit not in {"metres", "meters", "m", "feet", "ft"}:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                            detail="Choose metres or feet for real-world coordinates.")

    # Pixel-space geometry has pixel² area, never m². Real-world coordinates
    # produce a square-unit area, normalized to m² only when units support it.
    raw_area = calculate_polygon_area(coords)
    unit_key = (unit or "").casefold()
    area_m2 = raw_area if unit_key in {"metres", "meters", "m"} else (raw_area * 0.09290304 if unit_key in {"feet", "ft"} else None)
    real_bbox = compute_bounding_box(coords) if not is_pixel else None

    others = (await db.execute(
        select(Plot).where(Plot.analysis_id == plot.analysis_id, Plot.id != plot.id)
        .options(selectinload(Plot.geometry), selectinload(Plot.measurements), selectinload(Plot.validation))
    )).scalars().all()

    proposed_pixel_geometries: dict[str, list[list[float]]] = {}
    if is_pixel:
        proposed_pixel_geometries[plot.id] = [[float(x), float(y)] for x, y in coords]
        old_points = previous_states[plot.id].get("pixel_coordinates")
        if old_points:
            for other in others:
                if not other.geometry or not other.geometry.pixel_coordinates_json:
                    continue
                try:
                    existing = json.loads(other.geometry.pixel_coordinates_json)
                except (TypeError, ValueError):
                    continue
                candidate = _propagate_exact_shared_edges(
                    old_points, coords, existing, settings.shared_edge_tolerance_px,
                )
                if candidate != existing:
                    if not _valid_polygon(candidate):
                        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                                            detail=f"Shared-boundary update would invalidate Plot {other.plot_number or other.id}.")
                    previous_states[other.id] = snapshot_plot_geometry(other)
                    proposed_pixel_geometries[other.id] = candidate

        # Overlaps are recorded as validation warnings by revalidate_persisted_plots
        # rather than blocking manual corrections, so users can fix adjacent plots one by one.

    # ── Create or update geometry ──────────────────────────────────────────────
    if plot.geometry:
        geom = plot.geometry
    else:
        geom = Geometry(id=str(uuid.uuid4()), plot_id=plot_id)
        db.add(geom)
        plot.geometry = geom

    geom.source = "manual"
    geom.real_world_coordinates_json = None if is_pixel else json.dumps(coords)
    geom.pixel_coordinates_json = json.dumps(coords) if is_pixel else None
    geom.real_world_unit = unit
    geom.bounding_box_json = json.dumps(real_bbox) if real_bbox else None
    geom.calculated_area_m2 = area_m2
    geom.is_closed = True
    geom.confidence = None  # Manual corrections don't have AI confidence
    geom.is_convex = is_polygon_convex([tuple(point) for point in coords])

    # Determine type
    geom.geom_type = _infer_geom_type(coords)

    # ── Update plot status ─────────────────────────────────────────────────────
    plot.status = "manual"
    # Propagate only exact shared edges and retain every affected plot in one
    # reversible revision.
    changed_plots = [plot]
    for other in others:
        other_points = proposed_pixel_geometries.get(other.id)
        if other_points is None:
            continue
        other.geometry.pixel_coordinates_json = json.dumps(other_points)
        other.geometry.source = "manual"
        other.geometry.confidence = None
        other.geometry.is_closed = True
        other.geometry.is_convex = is_polygon_convex([tuple(point) for point in other_points])
        other.status = "manual"
        changed_plots.append(other)

    from app.services.calibration_service import apply_calibration
    from app.services.validation_service import revalidate_persisted_plots
    await apply_calibration(plot.analysis_id, db)
    revalidate_persisted_plots([plot, *others])
    await db.flush()
    if plot.geometry:
        area_m2 = plot.geometry.calculated_area_m2

    new_states = {affected.id: snapshot_plot_geometry(affected) for affected in changed_plots}
    await add_revision(
        db=db,
        analysis_id=plot.analysis_id,
        object_id=plot.id,
        object_type="plot",
        operation="topology_update",
        previous_state={"plots": previous_states},
        new_state={"plots": new_states},
        note=correction.note or "Manual boundary correction",
        affected_objects=[affected.id for affected in changed_plots],
    )
    await db.commit()

    # ── Build response geometry ────────────────────────────────────────────────
    from app.schemas.geometry import BoundingBox
    geom_schema = GeometrySchema(
        geom_type=geom.geom_type,
        source="manual",
        confidence=None,
        real_world_coordinates=None if is_pixel else coords,
        pixel_coordinates=coords if is_pixel else None,
        real_world_unit=unit,
        bounding_box=BoundingBox(**real_bbox) if real_bbox else None,
        calculated_area_m2=area_m2,
        is_convex=geom.is_convex,
        is_closed=True,
    )

    return GeometryCorrectionResponse(
        plot_id=plot_id,
        geometry=geom_schema,
        recalculated_area_m2=area_m2,
        message=(f"Geometry corrected. Area: {area_m2:.2f} m²" if area_m2 is not None
                 else "Geometry corrected. Real-world area remains unknown without a scale."),
    )


@router.get(
    "/geometry/{plot_id}",
    response_model=GeometrySchema,
    summary="Get current geometry for a plot",
)
async def get_geometry(
    plot_id: str,
    db: AsyncSession = Depends(get_db),
) -> GeometrySchema:
    """Retrieve the current geometry for a plot."""
    result = await db.execute(
        select(Plot)
        .where(Plot.id == plot_id)
        .options(selectinload(Plot.geometry))
    )
    plot = result.scalar_one_or_none()
    if not plot:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Plot '{plot_id}' not found.",
        )

    if not plot.geometry:
        return GeometrySchema()  # All nulls — geometry not detected

    g = plot.geometry
    from app.schemas.geometry import BoundingBox
    return GeometrySchema(
        geom_type=g.geom_type,
        source=g.source,
        confidence=g.confidence,
        pixel_coordinates=json.loads(g.pixel_coordinates_json) if g.pixel_coordinates_json else None,
        real_world_coordinates=json.loads(g.real_world_coordinates_json) if g.real_world_coordinates_json else None,
        real_world_unit=g.real_world_unit,
        scale_factor_px_per_m=g.scale_factor_px_per_m,
        bounding_box=BoundingBox(**json.loads(g.bounding_box_json)) if g.bounding_box_json else None,
        calculated_area_m2=g.calculated_area_m2,
        is_convex=g.is_convex,
        is_closed=g.is_closed,
    )


@router.get(
    "/geometry/{plot_id}/history",
    summary="Get geometry correction history",
    description="Returns all manual corrections for a plot, newest first.",
)
async def get_correction_history(
    plot_id: str,
    db: AsyncSession = Depends(get_db),
):
    """Retrieve all manual corrections for a plot."""
    result = await db.execute(
        select(Plot)
        .where(Plot.id == plot_id)
        .options(selectinload(Plot.corrections))
    )
    plot = result.scalar_one_or_none()
    if not plot:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Plot '{plot_id}' not found.",
        )

    corrections = sorted(plot.corrections, key=lambda c: c.corrected_at, reverse=True)
    return {
        "plot_id": plot_id,
        "total_corrections": len(corrections),
        "corrections": [
            {
                "id": c.id,
                "corrected_at": c.corrected_at.isoformat(),
                "note": c.note,
                "previous_geometry": json.loads(c.previous_geometry_json) if c.previous_geometry_json else None,
                "new_geometry": json.loads(c.new_geometry_json),
            }
            for c in corrections
        ],
    }


def _infer_geom_type(coords: list) -> str:
    """Classify a corrected polygon without treating every quadrilateral as a rectangle."""
    n = len(coords)
    if n == 4:
        edges = []
        for i, point in enumerate(coords):
            other = coords[(i + 1) % 4]
            edges.append((other[0] - point[0], other[1] - point[1]))
        for i in range(4):
            a, b = edges[i], edges[(i + 1) % 4]
            la, lb = math.hypot(*a), math.hypot(*b)
            if not la or not lb or abs((a[0] * b[0] + a[1] * b[1]) / (la * lb)) > 0.08:
                return "Polygon"
        return "Rectangle"
    return "IrregularPolygon" if n > 4 else "Polygon"


def _validate_polygon(coords: list) -> str | None:
    if len(coords) < 3 or len(coords) > 500:
        return "A boundary must contain between 3 and 500 vertices."
    points = []
    for point in coords:
        if len(point) != 2 or not all(math.isfinite(float(value)) for value in point):
            return "Coordinates must be finite x,y pairs."
        points.append((float(point[0]), float(point[1])))
    if any(math.dist(points[i], points[(i + 1) % len(points)]) < 1e-8 for i in range(len(points))):
        return "Boundary contains duplicate adjacent vertices."
    if not calculate_polygon_area(points):
        return "Boundary area must be greater than zero."
    # Detect intersections among non-adjacent edges.
    def orient(a, b, c):
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    n = len(points)
    for i in range(n):
        a, b = points[i], points[(i + 1) % n]
        for j in range(i + 1, n):
            if j in {i, (i + 1) % n} or (j + 1) % n in {i, (i + 1) % n}:
                continue
            c, d = points[j], points[(j + 1) % n]
            if orient(a, b, c) * orient(a, b, d) < 0 and orient(c, d, a) * orient(c, d, b) < 0:
                return "Boundary edges cross. Adjust the vertices to make a simple polygon."
    return None
