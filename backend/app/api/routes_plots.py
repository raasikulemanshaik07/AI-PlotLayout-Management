import json
import uuid
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from pydantic import BaseModel, Field
from typing import Optional

from app.database.engine import get_db
from app.database.models import AnalysisResult, Geometry, Plot
from app.utils.math_utils import is_polygon_convex

router = APIRouter()

class PlotCreate(BaseModel):
    analysis_id: str
    plot_number: str = Field(..., min_length=1, max_length=80)
    pixel_coordinates: Optional[list[list[float]]] = None
    note: Optional[str] = "Manually added plot"


class PlotUpdate(BaseModel):
    plot_number: Optional[str] = None
    review_status: Optional[str] = None


@router.post("/plots", status_code=status.HTTP_201_CREATED, summary="Manually add a plot")
async def create_plot(
    payload: PlotCreate,
    db: AsyncSession = Depends(get_db),
):
    analysis = (await db.execute(
        select(AnalysisResult).where(AnalysisResult.id == payload.analysis_id)
    )).scalar_one_or_none()
    if not analysis:
        raise HTTPException(status_code=404, detail="Analysis not found.")

    plot_number = payload.plot_number.strip()
    if not plot_number:
        raise HTTPException(status_code=422, detail="Plot number cannot be empty.")

    coords: Optional[list[list[float]]] = None
    if payload.pixel_coordinates is not None:
        from app.api.routes_geometry import _infer_geom_type, _validate_polygon
        from app.services.geometry_service import _valid_polygon

        coords = [[float(p[0]), float(p[1])] for p in payload.pixel_coordinates]
        poly_error = _validate_polygon(coords)
        if poly_error:
            raise HTTPException(status_code=422, detail=poly_error)
        if not _valid_polygon(coords):
            raise HTTPException(status_code=422, detail="Invalid polygon coordinates.")

    existing_plots = (await db.execute(
        select(Plot)
        .where(Plot.analysis_id == payload.analysis_id)
        .options(selectinload(Plot.geometry), selectinload(Plot.measurements), selectinload(Plot.validation))
    )).scalars().all()

    plot = Plot(
        id=str(uuid.uuid4()),
        analysis_id=payload.analysis_id,
        plot_number=plot_number,
        is_target=len(existing_plots) == 0,
        status="manual" if coords else "uncertain",
        plot_number_source="user",
        plot_number_confidence=1.0,
        confidence_overall=None,
    )
    db.add(plot)

    if coords:
        from app.api.routes_geometry import _infer_geom_type
        geom = Geometry(
            id=str(uuid.uuid4()),
            plot_id=plot.id,
            geom_type=_infer_geom_type(coords),
            source="manual",
            pixel_coordinates_json=json.dumps(coords),
            is_closed=True,
            is_convex=is_polygon_convex([tuple(pt) for pt in coords]),
            confidence=None,
        )
        db.add(geom)
        plot.geometry = geom

    await db.flush()

    from app.services.calibration_service import apply_calibration
    from app.services.validation_service import revalidate_persisted_plots
    from app.services.revision_service import add_revision

    await apply_calibration(payload.analysis_id, db)
    revalidate_persisted_plots([plot, *existing_plots])
    await add_revision(
        db=db,
        analysis_id=payload.analysis_id,
        object_id=plot.id,
        object_type="plot",
        operation="plot_create",
        previous_state={"exists": False},
        new_state={"plot_number": plot.plot_number, "status": plot.status, "has_geometry": bool(coords)},
        note=payload.note or "Manually added plot",
    )
    await db.commit()
    return {"id": plot.id, "plot_number": plot.plot_number, "status": plot.status}

@router.patch("/plots/{plot_id}", summary="Update a plot")
async def update_plot(
    plot_id: str,
    update: PlotUpdate,
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Plot).where(Plot.id == plot_id)
    )
    plot = result.scalar_one_or_none()
    if not plot:
        raise HTTPException(status_code=404, detail="Plot not found")
        
    from app.services.revision_service import add_revision
    
    prev_state = {"plot_number": plot.plot_number, "status": plot.status}
    
    if update.plot_number is not None:
        plot.plot_number = update.plot_number
    
    if update.review_status is not None:
        plot.status = update.review_status

    await add_revision(
        db=db,
        analysis_id=plot.analysis_id,
        object_id=plot_id,
        object_type="plot",
        operation="metadata_update",
        previous_state=prev_state,
        new_state={"plot_number": plot.plot_number, "status": plot.status},
        note="Manual plot number correction"
    )
        
    await db.flush()
    return {"id": plot.id, "plot_number": plot.plot_number, "status": plot.status}


@router.delete("/plots/{plot_id}", summary="Delete a plot")
async def delete_plot(
    plot_id: str,
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(Plot).where(Plot.id == plot_id))
    plot = result.scalar_one_or_none()
    if not plot:
        raise HTTPException(status_code=404, detail="Plot not found.")

    analysis_id = plot.analysis_id
    await db.delete(plot)
    await db.flush()

    remaining = (await db.execute(
        select(Plot)
        .where(Plot.analysis_id == analysis_id)
        .options(selectinload(Plot.geometry), selectinload(Plot.measurements), selectinload(Plot.validation))
    )).scalars().all()
    if remaining:
        from app.services.validation_service import revalidate_persisted_plots
        revalidate_persisted_plots(list(remaining))

    await db.commit()
    return {"deleted": True, "id": plot_id}
