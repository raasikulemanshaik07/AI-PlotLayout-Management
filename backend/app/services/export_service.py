import json
import io
import math
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Tuple
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from sqlalchemy import select
from fastapi import HTTPException

from app.database.models import AnalysisResult, Plot, SurveyFeature
from app.services.geometry_service import _valid_polygon

def _dist(p1, p2):
    return math.hypot(p1[0] - p2[0], p1[1] - p2[1])

def _proper_intersection(a, b, c, d):
    # Returns true if line segments ab and cd intersect
    def ccw(A, B, C):
        return (C[1] - A[1]) * (B[0] - A[0]) > (B[1] - A[1]) * (C[0] - A[0])
    return ccw(a, c, d) != ccw(b, c, d) and ccw(a, b, c) != ccw(a, b, d)

def _has_self_intersection(polygon: List[Tuple[float, float]]) -> bool:
    # Use the exact same finite-edge validity predicate used when candidates
    # are reconstructed. Divergent geometry checks previously allowed a plot
    # through reconstruction and then blocked its export as a false positive.
    return not _valid_polygon(polygon)

def validate_export(analysis: AnalysisResult) -> Dict[str, Any]:
    errors = []
    warnings = []
    
    plots = analysis.plots
    exportable_geometry = False
    for plot in plots:
        geom = plot.geometry
        if not geom:
            continue
        
        coords_str = geom.real_world_coordinates_json or geom.pixel_coordinates_json
        if coords_str:
            try:
                coords = json.loads(coords_str)
            except (TypeError, ValueError):
                errors.append(f"Plot {plot.plot_number or plot.id} has unreadable geometry data.")
                continue
            if len(coords) < 3:
                errors.append(f"Plot {plot.plot_number or plot.id} has invalid geometry (< 3 points).")
            else:
                if _has_self_intersection(coords):
                    errors.append(f"Plot {plot.plot_number or plot.id} has self-intersecting geometry.")
                else:
                    exportable_geometry = True
                    
        if plot.validation and plot.validation.status == "error":
            warnings.append(f"Plot {plot.plot_number or plot.id} has dimension/topology validation warnings.")
        elif plot.validation and plot.validation.status == "warning":
            warnings.append(f"Plot {plot.plot_number or plot.id} has dimension validation warnings.")
            
        if plot.status == "uncertain" or plot.status == "rejected":
            warnings.append(f"Plot {plot.plot_number or plot.id} is marked as {plot.status}.")

    for feature in analysis.features:
        if feature.review_status == "rejected":
            continue
        if feature.review_required and feature.review_status != "confirmed" and feature.review_status != "manually_corrected":
            warnings.append(f"Feature {feature.feature_type} ({feature.label or 'unlabeled'}) requires review.")
        if feature.geometry_json:
            try:
                geometry = json.loads(feature.geometry_json)
                coordinates = geometry.get("coordinates") if isinstance(geometry, dict) else None
                if coordinates is not None:
                    exportable_geometry = True
            except (TypeError, ValueError):
                warnings.append(f"Feature {feature.feature_type} ({feature.label or 'unlabeled'}) has unreadable geometry and was skipped.")

    if not exportable_geometry:
        errors.append("No valid vector geometry is available for export.")

    if errors:
        return {"status": "blocked", "reasons": errors, "warnings": warnings}
    elif warnings:
        return {"status": "warning", "reasons": warnings, "warnings": warnings}
    return {"status": "ready", "reasons": [], "warnings": []}

async def fetch_authoritative_survey(analysis_id: str, db: AsyncSession) -> AnalysisResult:
    result = await db.execute(
        select(AnalysisResult)
        .where(AnalysisResult.id == analysis_id)
        .options(
            selectinload(AnalysisResult.plots).selectinload(Plot.geometry),
            selectinload(AnalysisResult.plots).selectinload(Plot.measurements),
            selectinload(AnalysisResult.plots).selectinload(Plot.boundaries),
            selectinload(AnalysisResult.plots).selectinload(Plot.validation),
            selectinload(AnalysisResult.plots).selectinload(Plot.corrections),
            selectinload(AnalysisResult.features),
            selectinload(AnalysisResult.calibration),
            selectinload(AnalysisResult.document),
        )
    )
    analysis = result.scalar_one_or_none()
    if not analysis:
        # Check if the identifier passed is a plot id
        plot_result = await db.execute(select(Plot).where(Plot.id == analysis_id))
        plot = plot_result.scalar_one_or_none()
        if plot:
            return await fetch_authoritative_survey(plot.analysis_id, db)
        raise HTTPException(status_code=404, detail="Analysis not found")
    return analysis
