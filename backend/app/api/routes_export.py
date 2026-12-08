"""
Export routes.

GET /api/export/{analysis_id}/svg  — export as SVG
GET /api/export/{analysis_id}/pdf  — export as PDF
GET /api/export/{analysis_id}/geojson  — export as GeoJSON
GET /api/export/{analysis_id}/dxf  — export as DXF
"""
import json
from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import JSONResponse, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.database.engine import get_db
from app.services.export_service import fetch_authoritative_survey, validate_export
from app.services.export_generators import generate_svg, generate_png, generate_pdf, generate_geojson, generate_dxf

router = APIRouter()

@router.get("/export/{analysis_id}")
async def export_generic(
    analysis_id: str,
    format: str = Query("svg", description="Format: png, svg, pdf, geojson, dxf, report"),
    db: AsyncSession = Depends(get_db),
):
    fmt = format.lower().strip()
    if fmt == "png":
        return await export_png(analysis_id, db=db)
    elif fmt == "svg":
        return await export_svg(analysis_id, db=db)
    elif fmt == "pdf":
        return await export_pdf(analysis_id, db=db)
    elif fmt == "geojson":
        return await export_geojson(analysis_id, db=db)
    elif fmt == "dxf":
        return await export_dxf(analysis_id, db=db)
    elif fmt == "status":
        return await export_status(analysis_id, db)
    elif fmt == "report":
        return await export_report(analysis_id, db)
    else:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported export format '{format}'. Supported formats: png, svg, pdf, geojson, dxf, report"
        )

@router.get("/export/{analysis_id}/status")
async def export_status(analysis_id: str, db: AsyncSession = Depends(get_db)):
    analysis = await fetch_authoritative_survey(analysis_id, db)
    return validate_export(analysis)

@router.get("/export/{analysis_id}/png")
async def export_png(
    analysis_id: str,
    include_ai: bool = Query(True),
    include_manual: bool = Query(True),
    include_features: bool = Query(True),
    include_labels: bool = Query(True),
    width: int = Query(2000, ge=800, le=4000),
    db: AsyncSession = Depends(get_db),
):
    analysis = await fetch_authoritative_survey(analysis_id, db)
    val = validate_export(analysis)
    if val["status"] == "blocked":
        raise HTTPException(status_code=400, detail="Export blocked: " + "; ".join(val["reasons"]))

    png_bytes = generate_png(
        analysis,
        include_ai=include_ai,
        include_manual=include_manual,
        include_features=include_features,
        include_labels=include_labels,
        width=width,
    )
    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={"Content-Disposition": f"attachment; filename=survey_{analysis_id}.png"},
    )

@router.get("/export/{analysis_id}/svg")
async def export_svg(
    analysis_id: str,
    include_ai: bool = Query(True),
    include_manual: bool = Query(True),
    include_features: bool = Query(True),
    include_labels: bool = Query(True),
    db: AsyncSession = Depends(get_db),
):
    analysis = await fetch_authoritative_survey(analysis_id, db)
    val = validate_export(analysis)
    if val["status"] == "blocked":
        raise HTTPException(status_code=400, detail="Export blocked: " + "; ".join(val["reasons"]))
        
    svg = generate_svg(
        analysis,
        include_ai=include_ai,
        include_manual=include_manual,
        include_features=include_features,
        include_labels=include_labels,
    )
    return Response(content=svg, media_type="image/svg+xml", headers={"Content-Disposition": f"attachment; filename=survey_{analysis_id}.svg"})

@router.get("/export/{analysis_id}/pdf")
async def export_pdf(
    analysis_id: str,
    include_ai: bool = Query(True),
    include_manual: bool = Query(True),
    include_features: bool = Query(True),
    include_labels: bool = Query(True),
    db: AsyncSession = Depends(get_db),
):
    analysis = await fetch_authoritative_survey(analysis_id, db)
    val = validate_export(analysis)
    if val["status"] == "blocked":
        raise HTTPException(status_code=400, detail="Export blocked: " + "; ".join(val["reasons"]))
        
    pdf_bytes = generate_pdf(
        analysis,
        include_ai=include_ai,
        include_manual=include_manual,
        include_features=include_features,
        include_labels=include_labels,
    )
    return Response(content=pdf_bytes, media_type="application/pdf", headers={"Content-Disposition": f"attachment; filename=survey_{analysis_id}.pdf"})

@router.get("/export/{analysis_id}/geojson")
async def export_geojson(analysis_id: str, db: AsyncSession = Depends(get_db)):
    analysis = await fetch_authoritative_survey(analysis_id, db)
    val = validate_export(analysis)
    if val["status"] == "blocked":
        raise HTTPException(status_code=400, detail="Export blocked: " + "; ".join(val["reasons"]))
        
    geojson = generate_geojson(analysis)
    return JSONResponse(content=geojson, headers={"Content-Disposition": f"attachment; filename=survey_{analysis_id}.geojson"})

@router.get("/export/{analysis_id}/dxf")
async def export_dxf(analysis_id: str, db: AsyncSession = Depends(get_db)):
    analysis = await fetch_authoritative_survey(analysis_id, db)
    val = validate_export(analysis)
    if val["status"] == "blocked":
        raise HTTPException(status_code=400, detail="Export blocked: " + "; ".join(val["reasons"]))
        
    dxf_bytes = generate_dxf(analysis)
    return Response(content=dxf_bytes, media_type="application/dxf", headers={"Content-Disposition": f"attachment; filename=survey_{analysis_id}.dxf"})

@router.get("/export/{analysis_id}/report")
async def export_report(analysis_id: str, db: AsyncSession = Depends(get_db)):
    analysis = await fetch_authoritative_survey(analysis_id, db)
    val = validate_export(analysis)
    report_data = {
        "analysis_id": analysis.id,
        "export_validation": val,
        "plots_count": len(analysis.plots),
        "features_count": len(analysis.features),
        "calibration": {
            "status": analysis.calibration.status if analysis.calibration else "uncalibrated",
            "scale_factor_px_per_m": analysis.calibration.scale_factor_px_per_m if analysis.calibration else None,
            "confidence": analysis.calibration.confidence if analysis.calibration else 0.0,
        },
        "plots": [
            {
                "id": p.id,
                "plot_number": p.plot_number,
                "status": p.status,
                "confidence": p.confidence_overall,
                "is_target": p.is_target,
                "measurements": {
                    "length_m": p.measurements.length_m if p.measurements else None,
                    "width_m": p.measurements.width_m if p.measurements else None,
                    "stated_area_m2": p.measurements.stated_area_m2 if p.measurements else None,
                    "calculated_area_m2": p.measurements.calculated_area_m2 if p.measurements else None,
                } if p.measurements else None,
                "validation": {
                    "status": p.validation.status if p.validation else "valid",
                    "warnings": json.loads(p.validation.warnings_json) if p.validation and p.validation.warnings_json else []
                } if p.validation else None,
            }
            for p in analysis.plots
        ]
    }
    return JSONResponse(
        content=report_data,
        headers={"Content-Disposition": f"attachment; filename=survey_report_{analysis.id}.json"}
    )
