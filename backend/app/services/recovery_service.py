"""Evidence-backed recovery of candidates missed by the primary plot association.

This pass never invents boundaries.  It only reuses valid OpenCV polygons that
were persisted during the first pass, and marks non-OCR-confirmed results as
uncertain for review instead of counting them as confirmed parcels.
"""

from __future__ import annotations

import json
import math
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.database.models import AnalysisResult, CVCandidate, Geometry, Plot, Validation
from app.services.geometry_service import _bbox_iou, _point_in_polygon, _polygons_overlap, _repair_polygon


def _candidate_group(rows: list[dict]) -> list[list[dict]]:
    groups: list[list[dict]] = []
    for row in rows:
        for group in groups:
            if _bbox_iou(row["points"], group[0]["points"]) >= 0.74:
                group.append(row)
                break
        else:
            groups.append([row])
    return groups


async def recover_missed_plots(
    analysis_id: str,
    page_size: tuple[int, int],
    ocr_results: list[dict],
    db: AsyncSession,
) -> dict[str, int]:
    """Attach overlooked OCR labels and retain strongly corroborated unlabeled regions.

    A recovery candidate needs either an unassigned visible plot label or at
    least two independent raster strategies agreeing on the same valid region.
    It is deliberately stored as ``uncertain`` and has a review explanation.
    """
    analysis = (await db.execute(
        select(AnalysisResult).where(AnalysisResult.id == analysis_id).options(
            selectinload(AnalysisResult.plots).selectinload(Plot.geometry),
            selectinload(AnalysisResult.plots).selectinload(Plot.validation),
        )
    )).scalar_one_or_none()
    if not analysis:
        return {"label_recovered": 0, "unlabeled_candidates": 0}
    width, height = page_size
    page_area = max(float(width * height), 1.0)
    rows = (await db.execute(select(CVCandidate).where(CVCandidate.analysis_id == analysis_id))).scalars().all()
    candidates: list[dict] = []
    for row in rows:
        try:
            points = _repair_polygon(json.loads(row.pixel_coordinates_json or "[]"))
        except (TypeError, ValueError):
            points = None
        if not points:
            continue
        area_ratio = abs(sum(points[i][0] * points[(i + 1) % len(points)][1] - points[(i + 1) % len(points)][0] * points[i][1] for i in range(len(points)))) / 2 / page_area
        if not 0.0003 <= area_ratio <= 0.40:
            continue
        candidates.append({"row": row, "points": points, "area_ratio": area_ratio})

    existing = [plot for plot in analysis.plots if plot.geometry and plot.geometry.pixel_coordinates_json]
    existing_polygons: list[list[list[float]]] = []
    for plot in existing:
        try:
            points = json.loads(plot.geometry.pixel_coordinates_json)
        except (TypeError, ValueError):
            continue
        if isinstance(points, list):
            existing_polygons.append(points)

    unassigned = [plot for plot in analysis.plots if not plot.geometry or not plot.geometry.pixel_coordinates_json]
    label_centers: dict[str, list[float]] = {}
    for item in ocr_results:
        text = str(item.get("text") or "").strip()
        center = item.get("center")
        if not text or not isinstance(center, (list, tuple)) or len(center) < 2:
            continue
        for plot in unassigned:
            if plot.plot_number and text.casefold() in {plot.plot_number.casefold(), f"plot {plot.plot_number}".casefold()}:
                label_centers[plot.id] = [float(center[0]), float(center[1])]

    recovered_labels = 0
    recovered_unlabeled = 0
    used_plot_ids: set[str] = set()
    for group in _candidate_group(candidates):
        # Independent masks must agree; a single noisy contour is not enough
        # unless there is a visible, previously unassociated plot label inside.
        sources = {str(item["row"].candidate_type or "") for item in group}
        representative = max(group, key=lambda item: (len(sources), item["area_ratio"]))
        points = representative["points"]
        if any(_polygons_overlap(points, polygon) or _bbox_iou(points, polygon) >= 0.74 for polygon in existing_polygons):
            continue
        contained = [plot for plot in unassigned if plot.id in label_centers and _point_in_polygon(label_centers[plot.id], points)]
        contained = [plot for plot in contained if plot.id not in used_plot_ids]
        if len(contained) > 1:
            continue  # merged layout candidate; preserve CV inventory only.
        if not contained and len(sources) < 2:
            continue
        # Reject regions containing road wording unless an actual plot label is
        # independently inside; a road must not become an unlabeled parcel.
        road_inside = any(
            any(token in str(item.get("text") or "").casefold() for token in ("road", "canal", "river", "railway"))
            and isinstance(item.get("center"), (list, tuple))
            and len(item["center"]) >= 2
            and _point_in_polygon([float(item["center"][0]), float(item["center"][1])], points)
            for item in ocr_results
        )
        if road_inside and not contained:
            continue

        plot = contained[0] if contained else Plot(
            id=str(uuid.uuid4()), analysis_id=analysis_id, plot_number=None,
            plot_number_source=None, plot_number_confidence=None, is_target=False,
            status="uncertain", confidence_overall=None,
        )
        if not contained:
            db.add(plot)
        confidence = min(0.70, 0.42 + 0.12 * len(sources) + (0.10 if contained else 0.0))
        geometry = plot.geometry or Geometry(id=str(uuid.uuid4()), plot_id=plot.id)
        geometry.geom_type = "Polygon"
        geometry.source = "recovery_multi_evidence"
        geometry.confidence = confidence
        geometry.pixel_coordinates_json = json.dumps(points)
        geometry.is_closed = True
        geometry.is_convex = bool(representative["row"].is_convex)
        geometry.calculated_area_m2 = None
        validation = plot.validation or Validation(id=str(uuid.uuid4()), plot_id=plot.id)
        validation.status = "warning"
        validation.warnings_json = json.dumps([
            "Recovered after primary association from valid image geometry.",
            "Boundary requires human review before it is treated as a confirmed plot.",
        ])
        if plot.geometry is None:
            db.add(geometry)
        if plot.validation is None:
            db.add(validation)
        plot.geometry = geometry
        plot.validation = validation
        existing_polygons.append(points)
        representative["row"].evidence_score = confidence
        representative["row"].selected = True
        if contained:
            used_plot_ids.add(plot.id)
            recovered_labels += 1
        else:
            recovered_unlabeled += 1

    await db.flush()
    return {"label_recovered": recovered_labels, "unlabeled_candidates": recovered_unlabeled}
