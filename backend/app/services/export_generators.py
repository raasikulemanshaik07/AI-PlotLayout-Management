import json
import math
import ezdxf
import io
from html import escape
from datetime import datetime, timezone
from fpdf import FPDF
from PIL import Image, ImageDraw, ImageFont

from app.database.models import AnalysisResult, Plot, SurveyFeature


def _get_coordinate_mode(analysis: AnalysisResult) -> str:
    calib = analysis.calibration
    if calib and calib.status in ("auto_calibrated", "manual") and calib.scale_factor_px_per_m:
        return "LOCAL SURVEY SPACE - METERS"
    return "IMAGE SPACE"


def _feature_geom_type(feature: SurveyFeature) -> str:
    if not feature.geometry_json:
        return "Point"
    try:
        gdict = json.loads(feature.geometry_json)
        return str(gdict.get("type") or "Point")
    except Exception:
        return "Point"


def _is_manual_plot(plot: Plot) -> bool:
    if plot.status == "manual":
        return True
    if plot.geometry and plot.geometry.source == "manual":
        return True
    return False


def _get_export_coords(geom_or_feature, mode, calib) -> list:
    """Return a list of [x,y] coordinates appropriate for the export mode."""
    if geom_or_feature is None:
        return []
    if hasattr(geom_or_feature, "real_world_coordinates_json"): # Plot Geometry
        if mode == "LOCAL SURVEY SPACE - METERS":
            coords_str = geom_or_feature.real_world_coordinates_json
            if coords_str:
                return json.loads(coords_str)
        # fallback or image space
        coords_str = geom_or_feature.pixel_coordinates_json
        if coords_str:
            return json.loads(coords_str)
        return []

    if hasattr(geom_or_feature, "geometry_json"): # SurveyFeature
        coords_str = geom_or_feature.geometry_json
        if not coords_str:
            return []
        try:
            geom_dict = json.loads(coords_str)
        except Exception:
            return []
            
        if "coordinates" not in geom_dict:
            return []
            
        coords = geom_dict["coordinates"]
        
        # Flatter it to simple list of points
        if geom_dict.get("type") == "Point":
            pts = [coords]
        elif geom_dict.get("type") == "Polygon":
            pts = coords[0] if coords else []
        elif geom_dict.get("type") == "LineString":
            pts = coords
        else:
            return []

        if mode == "LOCAL SURVEY SPACE - METERS" and calib and calib.scale_factor_px_per_m:
            ox = calib.origin_x_px or 0.0
            oy = calib.origin_y_px or 0.0
            scale = calib.scale_factor_px_per_m
            pts = [[(pt[0] - ox) / scale, -(pt[1] - oy) / scale] for pt in pts]
            
        return pts
    return []


def _collect_render_items(
    analysis: AnalysisResult,
    mode: str,
    calib,
    *,
    include_ai: bool = True,
    include_manual: bool = True,
    include_features: bool = True,
):
    all_x: list[float] = []
    all_y: list[float] = []
    plots_data: list[tuple[Plot, list, bool]] = []
    features_data: list[tuple[SurveyFeature, str, list]] = []

    for plot in analysis.plots:
        if not plot.geometry:
            continue
        is_manual = _is_manual_plot(plot)
        if is_manual and not include_manual:
            continue
        if not is_manual and not include_ai:
            continue
        coords = _get_export_coords(plot.geometry, mode, calib)
        if coords and len(coords) >= 3:
            for x, y in coords:
                all_x.append(float(x))
                all_y.append(float(y))
            plots_data.append((plot, coords, is_manual))

    if include_features:
        for feature in analysis.features:
            if feature.review_status == "rejected":
                continue
            coords = _get_export_coords(feature, mode, calib)
            if coords:
                gtype = _feature_geom_type(feature)
                for x, y in coords:
                    all_x.append(float(x))
                    all_y.append(float(y))
                features_data.append((feature, gtype, coords))

    return plots_data, features_data, all_x, all_y


def _load_pil_font(size: int):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def generate_svg(
    analysis: AnalysisResult,
    *,
    include_ai: bool = True,
    include_manual: bool = True,
    include_features: bool = True,
    include_labels: bool = True,
) -> str:
    mode = _get_coordinate_mode(analysis)
    calib = analysis.calibration
    plots_data, features_data, all_x, all_y = _collect_render_items(
        analysis,
        mode,
        calib,
        include_ai=include_ai,
        include_manual=include_manual,
        include_features=include_features,
    )

    if not all_x:
        return '<svg xmlns="http://www.w3.org/2000/svg"><text x="10" y="20">No geometry found.</text></svg>'

    flip_y = mode == "LOCAL SURVEY SPACE - METERS"
    mapped_y = [(-y if flip_y else y) for y in all_y]
    min_x, max_x = min(all_x), max(all_x)
    min_y, max_y = min(mapped_y), max(mapped_y)

    def sy(y: float) -> float:
        return -y if flip_y else y

    width = max(max_x - min_x, 1.0)
    height = max(max_y - min_y, 1.0)

    padding = max(width, height) * 0.1
    vb_x = min_x - padding
    vb_y = min_y - padding
    vb_w = width + padding * 2
    vb_h = height + padding * 2
    font_size = max(width, height) * 0.02

    svg = '<?xml version="1.0" encoding="UTF-8"?>\n'
    svg += f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb_x} {vb_y} {vb_w} {vb_h}">\n'
    svg += f'    <desc>Survey ID: {analysis.id} | Coordinate Mode: {mode}</desc>\n'
    svg += f'    <rect x="{vb_x}" y="{vb_y}" width="{vb_w}" height="{vb_h}" fill="#fbf9f3"/>\n'

    # Draw features (roads, waterways, etc.)
    for feature, gtype, coords in features_data:
        if gtype == "Polygon" and len(coords) >= 3:
            pts_str = " ".join(f"{pt[0]},{sy(pt[1])}" for pt in coords)
            fill = "#ede8dc" if feature.feature_type == "road" else "#e2efe8"
            stroke = "#b89f6d" if feature.feature_type == "road" else "#4b7b6b"
            svg += f'    <polygon points="{pts_str}" fill="{fill}" stroke="{stroke}" stroke-width="{font_size * 0.12}"/>\n'
        elif gtype == "LineString" and len(coords) >= 2:
            pts_str = " ".join(f"{pt[0]},{sy(pt[1])}" for pt in coords)
            stroke = "#b89f6d" if feature.feature_type == "road" else "#2f7ca3"
            svg += f'    <polyline points="{pts_str}" fill="none" stroke="{stroke}" stroke-width="{font_size * 0.35}" stroke-linecap="round" stroke-linejoin="round"/>\n'
        elif len(coords) >= 1:
            svg += f'    <circle cx="{coords[0][0]}" cy="{sy(coords[0][1])}" r="{font_size * 0.25}" fill="#c48a3a"/>\n'

        if include_labels:
            cx = sum(p[0] for p in coords) / len(coords)
            cy = sum(sy(p[1]) for p in coords) / len(coords)
            svg += f'    <text x="{cx}" y="{cy}" text-anchor="middle" font-family="sans-serif" font-size="{font_size * 0.72}" fill="#475569">{escape(str(feature.label or feature.feature_type))}</text>\n'

    # Draw plots (both AI-detected and manual)
    for plot, coords, is_manual in plots_data:
        pts_str = " ".join(f"{pt[0]},{sy(pt[1])}" for pt in coords)
        fill_color = "#fef3c7" if is_manual else "#e6f2ec"
        stroke_color = "#166534" if is_manual else "#2b6b59"
        dash = f' stroke-dasharray="{font_size * 0.3} {font_size * 0.2}"' if plot.status == "uncertain" else ""
        svg += f'    <polygon points="{pts_str}" fill="{fill_color}" fill-opacity="0.72" stroke="{stroke_color}" stroke-width="{font_size * 0.16}"{dash}/>\n'

        if include_labels:
            cx = sum(p[0] for p in coords) / len(coords)
            cy = sum(sy(p[1]) for p in coords) / len(coords)
            svg += f'    <text x="{cx}" y="{cy}" text-anchor="middle" font-family="sans-serif" font-size="{font_size * 0.95}" font-weight="bold" fill="#17332a">PLOT {escape(str(plot.plot_number or ""))}</text>\n'
            if plot.measurements:
                dims = []
                if plot.measurements.length_m:
                    dims.append(str(plot.measurements.length_m))
                if plot.measurements.width_m:
                    dims.append(str(plot.measurements.width_m))
                if dims:
                    dim_str = " x ".join(dims) + (" m" if mode != "IMAGE SPACE" else " units")
                    svg += f'    <text x="{cx}" y="{cy + font_size * 1.1}" text-anchor="middle" font-family="sans-serif" font-size="{font_size * 0.6}" fill="#355248">{dim_str}</text>\n'

    # North arrow
    north_arrow_angle = None
    for plot in analysis.plots:
        if plot.boundaries and plot.boundaries.north_arrow_detected and plot.boundaries.north_arrow_angle_deg is not None:
            north_arrow_angle = plot.boundaries.north_arrow_angle_deg
            break

    if north_arrow_angle is not None:
        nx = max_x - padding * 0.4
        ny = min_y + padding * 0.4
        arrow_len = font_size * 2.6
        svg += f'    <g transform="translate({nx}, {ny}) rotate({north_arrow_angle})">\n'
        svg += f'        <line x1="0" y1="{arrow_len}" x2="0" y2="-{arrow_len}" stroke="#2b6b59" stroke-width="{font_size * 0.2}"/>\n'
        svg += f'        <polygon points="-{font_size * 0.45},-{arrow_len * 0.55} 0,-{arrow_len} {font_size * 0.45},-{arrow_len * 0.55}" fill="#2b6b59"/>\n'
        svg += f'        <text x="0" y="-{arrow_len * 1.2}" text-anchor="middle" font-family="sans-serif" font-size="{font_size}" fill="#2b6b59">N</text>\n'
        svg += '    </g>\n'

    svg += f'    <text x="{min_x}" y="{max_y + padding * 0.55}" font-family="sans-serif" font-size="{font_size * 0.9}" font-weight="bold" fill="#17332a">AI PLOT LAYOUT · SURVEY STUDIO</text>\n'
    svg += f'    <text x="{min_x}" y="{max_y + padding * 0.55 + font_size * 1.3}" font-family="sans-serif" font-size="{font_size * 0.65}" fill="#475569">Coordinate Mode: {mode} · Plots: {len(plots_data)}</text>\n'
    svg += '</svg>'
    return svg


def generate_png(
    analysis: AnalysisResult,
    *,
    include_ai: bool = True,
    include_manual: bool = True,
    include_features: bool = True,
    include_labels: bool = True,
    width: int = 2000,
) -> bytes:
    """Render a crisp high-resolution PNG survey plan including AI-detected & manual plots."""
    mode = _get_coordinate_mode(analysis)
    calib = analysis.calibration
    plots_data, features_data, all_x, all_y = _collect_render_items(
        analysis,
        mode,
        calib,
        include_ai=include_ai,
        include_manual=include_manual,
        include_features=include_features,
    )

    out_w = max(800, min(4000, int(width)))
    out_h = int(round(out_w * 0.7))
    img = Image.new("RGB", (out_w, out_h), (251, 249, 243))
    draw = ImageDraw.Draw(img, "RGBA")

    # Subtle cartographic grid
    step = max(40, out_w // 40)
    for gx in range(0, out_w, step):
        color = (224, 219, 206) if (gx // step) % 5 == 0 else (238, 234, 224)
        draw.line([(gx, 80), (gx, out_h - 60)], fill=color, width=1)
    for gy in range(80, out_h - 60, step):
        color = (224, 219, 206) if ((gy - 80) // step) % 5 == 0 else (238, 234, 224)
        draw.line([(0, gy), (out_w, gy)], fill=color, width=1)

    font_title = _load_pil_font(max(20, out_w // 68))
    font_sub = _load_pil_font(max(13, out_w // 115))
    font_plot = _load_pil_font(max(15, out_w // 100))
    font_small = _load_pil_font(max(12, out_w // 130))

    # Top header bar
    draw.rectangle([(0, 0), (out_w, 78)], fill=(31, 56, 48))
    draw.text((28, 16), "AI PLOT LAYOUT — SURVEY STUDIO", fill=(244, 241, 232), font=font_title)
    draw.text(
        (28, 48),
        f"Survey {analysis.id[:8]}  |  {mode}  |  {len(plots_data)} Plot(s)  |  {len(features_data)} Feature(s)",
        fill=(182, 216, 198),
        font=font_sub,
    )

    if all_x and all_y:
        flip_y = mode == "LOCAL SURVEY SPACE - METERS"
        mapped_y = [(-y if flip_y else y) for y in all_y]
        min_x, max_x = min(all_x), max(all_x)
        min_y, max_y = min(mapped_y), max(mapped_y)
        span_x = max(max_x - min_x, 1.0)
        span_y = max(max_y - min_y, 1.0)

        pad_x = 80
        top_y = 105
        bot_y = out_h - 85
        avail_w = out_w - pad_x * 2
        avail_h = bot_y - top_y
        scale = min(avail_w / span_x, avail_h / span_y) * 0.92
        off_x = pad_x + (avail_w - span_x * scale) / 2
        off_y = top_y + (avail_h - span_y * scale) / 2

        def tx(x: float) -> float:
            return off_x + (x - min_x) * scale

        def ty(y: float) -> float:
            yy = -y if flip_y else y
            return off_y + (yy - min_y) * scale

        # 1. Draw features (roads, canals, parks, etc.)
        for feature, gtype, coords in features_data:
            pts = [(tx(pt[0]), ty(pt[1])) for pt in coords]
            is_road = feature.feature_type == "road"
            if gtype == "Polygon" and len(pts) >= 3:
                fill_rgba = (232, 224, 206, 210) if is_road else (206, 229, 219, 180)
                outline_rgba = (168, 138, 86, 255) if is_road else (68, 125, 107, 255)
                draw.polygon(pts, fill=fill_rgba, outline=outline_rgba, width=2)
            elif gtype == "LineString" and len(pts) >= 2:
                line_rgba = (168, 138, 86, 235) if is_road else (52, 132, 173, 235)
                draw.line(pts, fill=line_rgba, width=max(4, out_w // 280))
            elif len(pts) >= 1:
                cx, cy = pts[0]
                r = max(5, out_w // 260)
                draw.ellipse([(cx - r, cy - r), (cx + r, cy + r)], fill=(196, 138, 58, 230), outline=(255, 255, 255, 255))

            if include_labels and pts:
                cx = sum(p[0] for p in pts) / len(pts)
                cy = sum(p[1] for p in pts) / len(pts)
                lbl = str(feature.label or feature.feature_type).strip()
                draw.text((cx, cy), lbl, fill=(72, 85, 80), font=font_small, anchor="mm")

        # 2. Draw ALL plots (both AI-detected and manual)
        for plot, coords, is_manual in plots_data:
            pts = [(tx(pt[0]), ty(pt[1])) for pt in coords]
            if is_manual:
                fill_rgba = (235, 214, 152, 155)
                stroke_rgba = (22, 101, 52, 255)
            elif plot.status == "uncertain":
                fill_rgba = (254, 243, 199, 115)
                stroke_rgba = (196, 128, 42, 255)
            else:
                fill_rgba = (212, 234, 222, 165)
                stroke_rgba = (43, 107, 89, 255)

            draw.polygon(pts, fill=fill_rgba, outline=stroke_rgba, width=max(3, out_w // 500))

            if include_labels:
                cx = sum(p[0] for p in pts) / len(pts)
                cy = sum(p[1] for p in pts) / len(pts)
                title_txt = f"PLOT {plot.plot_number}" if plot.plot_number else "PLOT"
                draw.text((cx, cy - 8), title_txt, fill=(23, 51, 42), font=font_plot, anchor="mm")

                if plot.measurements:
                    dims = []
                    if plot.measurements.length_m:
                        dims.append(f"{plot.measurements.length_m:g}")
                    if plot.measurements.width_m:
                        dims.append(f"{plot.measurements.width_m:g}")
                    if dims:
                        dim_txt = " x ".join(dims) + (" m" if mode != "IMAGE SPACE" else " units")
                        draw.text((cx, cy + 12), dim_txt, fill=(53, 82, 72), font=font_small, anchor="mm")

    # Legend & footer bar
    draw.rectangle([(0, out_h - 58), (out_w, out_h)], fill=(244, 241, 232))
    draw.line([(0, out_h - 58), (out_w, out_h - 58)], fill=(214, 209, 196), width=2)
    draw.rectangle([(28, out_h - 38), (48, out_h - 22)], fill=(212, 234, 222), outline=(43, 107, 89), width=2)
    draw.text((56, out_h - 37), "AI-Detected Plot", fill=(35, 55, 48), font=font_small)
    draw.rectangle([(210, out_h - 38), (230, out_h - 22)], fill=(235, 214, 152), outline=(22, 101, 52), width=2)
    draw.text((238, out_h - 37), "Manually Edited Plot", fill=(35, 55, 48), font=font_small)
    draw.rectangle([(410, out_h - 38), (430, out_h - 22)], fill=(232, 224, 206), outline=(168, 138, 86), width=2)
    draw.text((438, out_h - 37), "Road / Site Feature", fill=(35, 55, 48), font=font_small)
    draw.text(
        (out_w - 28, out_h - 30),
        f"Generated {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}",
        fill=(100, 110, 105),
        font=font_small,
        anchor="rm",
    )

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def generate_pdf(
    analysis: AnalysisResult,
    *,
    include_ai: bool = True,
    include_manual: bool = True,
    include_features: bool = True,
    include_labels: bool = True,
) -> bytes:
    mode = _get_coordinate_mode(analysis)
    calib = analysis.calibration
    plots_data, features_data, all_x, all_y = _collect_render_items(
        analysis,
        mode,
        calib,
        include_ai=include_ai,
        include_manual=include_manual,
        include_features=include_features,
    )

    pdf = FPDF(orientation="landscape", unit="mm", format="A4")
    pdf.add_page()

    pdf.set_font("helvetica", "B", 14)
    pdf.set_text_color(23, 51, 42)
    pdf.cell(0, 8, "AI PLOT LAYOUT - DIGITAL SURVEY RECONSTRUCTION", align="C")
    pdf.ln(9)

    pdf.set_font("helvetica", "", 9)
    pdf.set_text_color(71, 85, 105)
    pdf.cell(110, 5, f"Survey ID: {analysis.id}")
    pdf.cell(110, 5, f"Generated: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')}")
    pdf.ln(5)
    pdf.cell(110, 5, f"Coordinate Mode: {mode}")
    pdf.cell(110, 5, f"Exported Plots: {len(plots_data)}  |  Features: {len(features_data)}")
    pdf.ln(8)

    # Cartographic drawing box
    draw_x, draw_y, draw_w, draw_h = 15, 34, 267, 142
    pdf.set_fill_color(251, 249, 243)
    pdf.set_draw_color(200, 195, 182)
    pdf.rect(draw_x, draw_y, draw_w, draw_h, style="DF")

    if all_x and all_y:
        flip_y = mode == "LOCAL SURVEY SPACE - METERS"
        mapped_y = [(-y if flip_y else y) for y in all_y]
        min_x, max_x = min(all_x), max(all_x)
        min_y, max_y = min(mapped_y), max(mapped_y)
        w = max(max_x - min_x, 1.0)
        h = max(max_y - min_y, 1.0)

        scale = min((draw_w - 18) / w, (draw_h - 18) / h)
        off_x = draw_x + 9 + ((draw_w - 18) - (w * scale)) / 2
        off_y = draw_y + 9 + ((draw_h - 18) - (h * scale)) / 2

        def px(x: float) -> float:
            return off_x + (x - min_x) * scale

        def py(y: float) -> float:
            yy = -y if flip_y else y
            return off_y + (yy - min_y) * scale

        # 1. Draw features
        for feature, gtype, coords in features_data:
            is_road = feature.feature_type == "road"
            if gtype == "Polygon" and len(coords) >= 3:
                pdf.set_draw_color(168, 138, 86) if is_road else pdf.set_draw_color(68, 125, 107)
                pdf.set_fill_color(232, 224, 206) if is_road else pdf.set_fill_color(206, 229, 219)
                pts = [(px(pt[0]), py(pt[1])) for pt in coords]
                pdf.polygon(pts, style="DF")
            elif gtype == "LineString" and len(coords) >= 2:
                pdf.set_draw_color(168, 138, 86) if is_road else pdf.set_draw_color(52, 132, 173)
                pdf.set_line_width(0.8)
                for idx in range(len(coords) - 1):
                    pdf.line(px(coords[idx][0]), py(coords[idx][1]), px(coords[idx + 1][0]), py(coords[idx + 1][1]))
                pdf.set_line_width(0.2)

            if include_labels:
                cx = sum(p[0] for p in coords) / len(coords)
                cy = sum(p[1] for p in coords) / len(coords)
                pdf.set_text_color(71, 85, 105)
                pdf.set_font("helvetica", "", 7)
                label = str(feature.label or feature.feature_type)
                pdf.text(px(cx) - pdf.get_string_width(label) / 2, py(cy), label)

        # 2. Draw ALL plots (both AI-detected and manual)
        for plot, coords, is_manual in plots_data:
            if is_manual:
                pdf.set_fill_color(246, 232, 185)
                pdf.set_draw_color(22, 101, 52)
            else:
                pdf.set_fill_color(220, 238, 228)
                pdf.set_draw_color(43, 107, 89)
            pdf.set_line_width(0.45 if is_manual else 0.35)
            pts = [(px(pt[0]), py(pt[1])) for pt in coords]
            pdf.polygon(pts, style="DF")

            if include_labels:
                cx = sum(p[0] for p in coords) / len(coords)
                cy = sum(p[1] for p in coords) / len(coords)
                pdf.set_text_color(23, 51, 42)
                pdf.set_font("helvetica", "B", 8)
                t = f"PLOT {plot.plot_number or ''}".strip()
                pdf.text(px(cx) - pdf.get_string_width(t) / 2, py(cy), t)

                if plot.measurements:
                    dims = []
                    if plot.measurements.length_m:
                        dims.append(str(plot.measurements.length_m))
                    if plot.measurements.width_m:
                        dims.append(str(plot.measurements.width_m))
                    if dims:
                        dim_str = " x ".join(dims) + (" m" if mode != "IMAGE SPACE" else " units")
                        pdf.set_font("helvetica", "", 6)
                        pdf.text(px(cx) - pdf.get_string_width(dim_str) / 2, py(cy) + 3.5, dim_str)

        north_arrow_angle = None
        for plot in analysis.plots:
            if plot.boundaries and plot.boundaries.north_arrow_detected and plot.boundaries.north_arrow_angle_deg is not None:
                north_arrow_angle = plot.boundaries.north_arrow_angle_deg
                break
        if north_arrow_angle is not None:
            nx = draw_x + draw_w - 14
            ny = draw_y + 12
            pdf.set_text_color(43, 107, 89)
            pdf.set_font("helvetica", "B", 10)
            pdf.text(nx, ny, "N ^")

    pdf.set_y(180)
    pdf.set_text_color(23, 51, 42)
    pdf.set_font("helvetica", "B", 9)
    pdf.cell(0, 5, "Validation & Export Summary", new_x="LMARGIN", new_y="NEXT")

    pdf.set_font("helvetica", "", 8)
    pdf.set_text_color(71, 85, 105)
    manual_plots = sum(1 for _, _, m in plots_data if m)
    ai_plots = len(plots_data) - manual_plots
    error_plots = sum(1 for p in analysis.plots if p.validation and p.validation.status == "error")
    pdf.cell(
        0,
        5,
        f"AI-Detected Plots: {ai_plots} | Manually Edited Plots: {manual_plots} | Total Exported: {len(plots_data)} | Validation Warnings/Errors: {error_plots}",
        new_x="LMARGIN",
        new_y="NEXT",
    )

    return bytes(pdf.output())

def generate_geojson(analysis: AnalysisResult) -> dict:
    mode = _get_coordinate_mode(analysis)
    calib = analysis.calibration
    features = []
    
    for plot in analysis.plots:
        coords = _get_export_coords(plot.geometry, mode, calib)
        if coords and len(coords) >= 3:
            closed = coords + [coords[0]] if coords[0] != coords[-1] else coords
            features.append({
                "type": "Feature",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [closed]
                },
                "properties": {
                    "feature_class": "PLOT",
                    "plot_number": plot.plot_number,
                    "stated_area": plot.measurements.stated_area_m2 if plot.measurements else None,
                    "calculated_area": plot.geometry.calculated_area_m2 if plot.geometry else None,
                    "status": plot.status,
                    "review_status": "MANUALLY_CORRECTED" if plot.status == "manual" else ("CONFIRMED" if plot.status == "detected" else "REVIEW_REQUIRED")
                }
            })
            
    for feature in analysis.features:
        if feature.review_status == "rejected":
            continue
        coords = _get_export_coords(feature, mode, calib)
        if coords:
            geom_type = "Point"
            if feature.geometry_json:
                try:
                    gdict = json.loads(feature.geometry_json)
                    geom_type = gdict.get("type", "Point")
                except:
                    pass
            
            if geom_type == "Polygon" and len(coords) >= 3:
                closed = coords + [coords[0]] if coords[0] != coords[-1] else coords
                geom_obj = {"type": "Polygon", "coordinates": [closed]}
            elif geom_type == "LineString" and len(coords) >= 2:
                geom_obj = {"type": "LineString", "coordinates": coords}
            else:
                geom_obj = {"type": "Point", "coordinates": coords[0]}
                
            features.append({
                "type": "Feature",
                "geometry": geom_obj,
                "properties": {
                    "feature_class": str(feature.feature_type).upper(),
                    "label": feature.label,
                    "review_status": str(feature.review_status).upper()
                }
            })
            
    return {
        "type": "FeatureCollection",
        "metadata": {
            "coordinate_mode": mode,
            "survey_id": analysis.id,
            "revision": len(analysis.plots[0].corrections) if analysis.plots and analysis.plots[0].corrections else 0
        },
        "features": features
    }

def generate_dxf(analysis: AnalysisResult) -> bytes:
    mode = _get_coordinate_mode(analysis)
    calib = analysis.calibration
    doc = ezdxf.new('R2010')
    if mode == "LOCAL SURVEY SPACE - METERS":
        doc.header['$INSUNITS'] = 6  # Meters
        
    doc.layers.add("PLOTS", color=5)  # Blue
    doc.layers.add("ROADS", color=2)  # Yellow
    doc.layers.add("LABELS", color=7) # White/Black
    doc.layers.add("DIMENSIONS", color=3)
    doc.layers.add("NORTH_ARROW", color=1) # Red
    
    msp = doc.modelspace()
    
    for plot in analysis.plots:
        coords = _get_export_coords(plot.geometry, mode, calib)
        if coords and len(coords) >= 3:
            msp.add_lwpolyline(coords, close=True, dxfattribs={'layer': 'PLOTS'})
            cx = sum(p[0] for p in coords) / len(coords)
            cy = sum(p[1] for p in coords) / len(coords)
            height = max(0.5, (max(p[0] for p in coords)-min(p[0] for p in coords))*0.05)
            msp.add_text(f"PLOT {plot.plot_number or ''}", dxfattribs={
                'layer': 'LABELS', 'height': height
            }).set_placement((cx, cy), align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
            
            if plot.measurements:
                dims = []
                if plot.measurements.length_m: dims.append(str(plot.measurements.length_m))
                if plot.measurements.width_m: dims.append(str(plot.measurements.width_m))
                if dims:
                    dim_str = " x ".join(dims) + (f" m" if mode != "IMAGE SPACE" else "")
                    msp.add_text(dim_str, dxfattribs={
                        'layer': 'DIMENSIONS', 'height': height * 0.6
                    }).set_placement((cx, cy - height*1.2), align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
            
    for feature in analysis.features:
        if feature.review_status == "rejected":
            continue
        coords = _get_export_coords(feature, mode, calib)
        if coords:
            layer_name = "ROADS" if feature.feature_type == "road" else str(feature.feature_type).upper()
            if layer_name not in doc.layers:
                doc.layers.add(layer_name, color=3)
                
            geom_type = "Point"
            if feature.geometry_json:
                try:
                    gdict = json.loads(feature.geometry_json)
                    geom_type = gdict.get("type", "Point")
                except:
                    pass
            
            if geom_type == "Polygon" and len(coords) >= 3:
                msp.add_lwpolyline(coords, close=True, dxfattribs={'layer': layer_name})
            elif geom_type == "LineString" and len(coords) >= 2:
                msp.add_lwpolyline(coords, close=False, dxfattribs={'layer': layer_name})
            
            cx = sum(p[0] for p in coords) / len(coords)
            cy = sum(p[1] for p in coords) / len(coords)
            
            height = 1.0
            if len(coords) >= 2:
                height = max(0.5, (max(p[0] for p in coords)-min(p[0] for p in coords))*0.05)
            
            msp.add_text(str(feature.label or feature.feature_type), dxfattribs={
                'layer': 'LABELS', 'height': height
            }).set_placement((cx, cy), align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
            
    north_arrow_angle = None
    for plot in analysis.plots:
        if plot.boundaries and plot.boundaries.north_arrow_detected and plot.boundaries.north_arrow_angle_deg is not None:
            north_arrow_angle = plot.boundaries.north_arrow_angle_deg
            break
    if north_arrow_angle is not None:
        msp.add_text(f"N (Angle: {north_arrow_angle} deg)", dxfattribs={
            'layer': 'NORTH_ARROW', 'height': 2.0
        }).set_placement((0, 0), align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)

    out = io.StringIO()
    doc.write(out)
    return out.getvalue().encode('utf-8')
