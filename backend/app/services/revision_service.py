import uuid
import json
from datetime import datetime, timezone
from typing import Optional, List, Dict, Any
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from app.database.models import ManualCorrection


def snapshot_plot_geometry(plot) -> Dict[str, Any]:
    """Capture every field needed to restore an authoritative plot boundary."""
    geometry = plot.geometry
    if geometry is None:
        return {
            "geometry_exists": False,
            "plot_status": plot.status,
            "plot_confidence": plot.confidence_overall,
        }
    return {
        "geometry_exists": True,
        "pixel_coordinates": json.loads(geometry.pixel_coordinates_json or "null"),
        "real_world_coordinates": json.loads(geometry.real_world_coordinates_json or "null"),
        "real_world_unit": geometry.real_world_unit,
        "geom_type": geometry.geom_type,
        "source": geometry.source,
        "confidence": geometry.confidence,
        "scale_factor_px_per_m": geometry.scale_factor_px_per_m,
        "bounding_box": json.loads(geometry.bounding_box_json or "null"),
        "calculated_area_m2": geometry.calculated_area_m2,
        "is_convex": geometry.is_convex,
        "is_closed": geometry.is_closed,
        "plot_status": plot.status,
        "plot_confidence": plot.confidence_overall,
    }


async def restore_plot_geometry_state(db: AsyncSession, plot, state: Dict[str, Any] | None) -> None:
    """Restore a snapshot and remove geometry when the saved state had none."""
    from app.database.models import Geometry

    state = state or {}
    existed = state.get(
        "geometry_exists",
        state.get("pixel_coordinates") is not None or state.get("real_world_coordinates") is not None,
    )
    if not existed:
        if plot.geometry is not None:
            await db.delete(plot.geometry)
            plot.geometry = None
        plot.status = state.get("plot_status", "uncertain")
        plot.confidence_overall = state.get("plot_confidence")
        return

    if plot.geometry is None:
        plot.geometry = Geometry(id=str(uuid.uuid4()), plot_id=plot.id)
        db.add(plot.geometry)
    geometry = plot.geometry
    geometry.pixel_coordinates_json = json.dumps(state.get("pixel_coordinates")) if state.get("pixel_coordinates") is not None else None
    geometry.real_world_coordinates_json = json.dumps(state.get("real_world_coordinates")) if state.get("real_world_coordinates") is not None else None
    geometry.real_world_unit = state.get("real_world_unit")
    geometry.geom_type = state.get("geom_type")
    geometry.source = state.get("source")
    geometry.confidence = state.get("confidence")
    geometry.scale_factor_px_per_m = state.get("scale_factor_px_per_m")
    geometry.bounding_box_json = json.dumps(state.get("bounding_box")) if state.get("bounding_box") is not None else None
    geometry.calculated_area_m2 = state.get("calculated_area_m2")
    geometry.is_convex = state.get("is_convex")
    geometry.is_closed = state.get("is_closed")
    plot.status = state.get("plot_status", plot.status)
    plot.confidence_overall = state.get("plot_confidence")


async def _load_analysis_plots(db: AsyncSession, analysis_id: str):
    from app.database.models import Plot

    result = await db.execute(
        select(Plot)
        .where(Plot.analysis_id == analysis_id)
        .options(
            selectinload(Plot.geometry),
            selectinload(Plot.measurements),
            selectinload(Plot.validation),
        )
    )
    return list(result.scalars().all())


async def _revalidate_analysis_geometry(db: AsyncSession, analysis_id: str) -> None:
    from app.services.calibration_service import apply_calibration
    from app.services.validation_service import revalidate_persisted_plots

    await apply_calibration(analysis_id, db)
    revalidate_persisted_plots(await _load_analysis_plots(db, analysis_id))

async def add_revision(
    db: AsyncSession,
    analysis_id: str,
    object_id: str,
    object_type: str,
    operation: str,
    previous_state: Optional[Dict[str, Any]],
    new_state: Dict[str, Any],
    note: Optional[str] = None,
    affected_objects: Optional[List[str]] = None,
    correction_source: str = "user"
) -> ManualCorrection:
    # Truncate the redo branch if we are making a new correction while some are undone
    undone = await db.execute(select(ManualCorrection).where(ManualCorrection.analysis_id == analysis_id, ManualCorrection.is_undone == True))
    for u in undone.scalars().all():
        await db.delete(u)

    result = await db.execute(
        select(func.max(ManualCorrection.revision_number)).where(ManualCorrection.analysis_id == analysis_id)
    )
    max_rev = result.scalar()
    next_rev = 1 if max_rev is None else max_rev + 1

    correction = ManualCorrection(
        id=str(uuid.uuid4()),
        plot_id=object_id if object_type == "plot" else None,
        analysis_id=analysis_id,
        object_id=object_id,
        object_type=object_type,
        operation=operation,
        revision_number=next_rev,
        is_undone=False,
        correction_source=correction_source,
        affected_objects_json=json.dumps(affected_objects) if affected_objects else None,
        corrected_at=datetime.now(timezone.utc),
        previous_geometry_json=json.dumps(previous_state) if previous_state else None,
        new_geometry_json=json.dumps(new_state),
        note=note
    )
    
    db.add(correction)
    return correction

async def get_revision_history(db: AsyncSession, analysis_id: str) -> List[ManualCorrection]:
    result = await db.execute(
        select(ManualCorrection)
        .where(ManualCorrection.analysis_id == analysis_id)
        .order_by(ManualCorrection.revision_number.desc())
    )
    return list(result.scalars().all())

async def undo_revision(db: AsyncSession, analysis_id: str) -> Optional[ManualCorrection]:
    # Find the latest revision that is NOT undone
    result = await db.execute(
        select(ManualCorrection)
        .where(ManualCorrection.analysis_id == analysis_id, ManualCorrection.is_undone == False)
        .order_by(ManualCorrection.revision_number.desc())
        .limit(1)
    )
    rev = result.scalar_one_or_none()
    if not rev:
        return None

    await _apply_revision_state(db, analysis_id, rev, rev.previous_geometry_json)

    rev.is_undone = True
    await db.flush()

    await _revalidate_analysis_geometry(db, analysis_id)
    
    return rev

async def redo_revision(db: AsyncSession, analysis_id: str) -> Optional[ManualCorrection]:
    # Find the earliest revision that IS undone
    result = await db.execute(
        select(ManualCorrection)
        .where(ManualCorrection.analysis_id == analysis_id, ManualCorrection.is_undone == True)
        .order_by(ManualCorrection.revision_number.asc())
        .limit(1)
    )
    rev = result.scalar_one_or_none()
    if not rev:
        return None

    await _apply_revision_state(db, analysis_id, rev, rev.new_geometry_json)

    rev.is_undone = False
    await db.flush()

    await _revalidate_analysis_geometry(db, analysis_id)
    
    return rev


async def _apply_revision_state(
    db: AsyncSession,
    analysis_id: str,
    revision: ManualCorrection,
    raw_state: str | None,
) -> None:
    """Apply an auditable prior or next revision state without partial restores."""
    if not raw_state:
        return
    try:
        state = json.loads(raw_state)
    except (TypeError, ValueError):
        return

    if revision.object_type == "plot":
        plots = {plot.id: plot for plot in await _load_analysis_plots(db, analysis_id)}
        if revision.operation == "topology_update":
            for plot_id, geometry_state in (state.get("plots") or {}).items():
                plot = plots.get(plot_id)
                if plot:
                    await restore_plot_geometry_state(db, plot, geometry_state)
        else:
            plot = plots.get(revision.object_id)
            if not plot:
                return
            if revision.operation in {"geometry_update", "topology_propagation"}:
                await restore_plot_geometry_state(db, plot, state)
            elif revision.operation == "metadata_update":
                plot.plot_number = state.get("plot_number")
                plot.status = state.get("status", plot.status)
        return

    if revision.object_type == "feature":
        from app.database.models import SurveyFeature

        feature = await db.get(SurveyFeature, revision.object_id)
        if feature is None:
            return
        feature.feature_type = state.get("feature_type", feature.feature_type)
        feature.label = state.get("label")
        feature.geometry_json = json.dumps(state.get("geometry")) if state.get("geometry") is not None else None
        feature.review_status = state.get("review_status", feature.review_status)
        feature.review_required = bool(state.get("review_required", feature.review_required))
        feature.warning = state.get("warning")
        feature.source = state.get("source", feature.source)
