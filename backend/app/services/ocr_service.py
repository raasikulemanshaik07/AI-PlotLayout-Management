"""PaddleOCR adapter. Every token retains its image-space location."""

from __future__ import annotations

import asyncio
import importlib.metadata
import json
import logging
import uuid
from functools import lru_cache
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database.models import OCRResult

log = logging.getLogger(__name__)


@lru_cache(maxsize=2)
def _engine(language: str):
    """Load PaddleOCR with the constructor API used by its installed major version."""
    import os
    os.environ["FLAGS_use_mkldnn"] = "0"
    os.environ["FLAGS_enable_pir_api"] = "0"
    try:
        import paddle
        paddle.set_flags({"FLAGS_use_mkldnn": 0, "FLAGS_enable_pir_api": 0})
    except Exception:
        pass

    from paddleocr import PaddleOCR

    try:
        version = importlib.metadata.version("paddleocr")
        major = int(version.split(".", 1)[0])
    except (importlib.metadata.PackageNotFoundError, ValueError):
        version = "unknown"
        major = 2
    if major >= 3:
        # PaddleOCR 3.x removed show_log/use_angle_cls; textline orientation is
        # the replacement for the old angle classifier option.
        engine = PaddleOCR(
            lang=language,
            use_textline_orientation=True,
            text_det_limit_side_len=1920,
            text_det_unclip_ratio=1.5,
            text_det_box_thresh=0.5,
        )
    else:
        try:
            engine = PaddleOCR(
                use_angle_cls=True,
                lang=language,
                show_log=False,
                det_limit_side_len=1920,
                det_db_unclip_ratio=1.5,
                det_db_box_thresh=0.5,
                rec_batch_num=16,
            )
        except TypeError:
            engine = PaddleOCR(use_angle_cls=True, lang=language, show_log=False)
    log.info("Initialized PaddleOCR %s for language %s", version, language)
    return engine


def _iter_predictions(result: Any):
    """Normalize PaddleOCR 2.x and 3.x response shapes."""
    if not isinstance(result, (dict, list, tuple)) and hasattr(result, "json"):
        payload = result.json
        if callable(payload):
            payload = payload()
        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except json.JSONDecodeError:
                payload = None
        if isinstance(payload, dict):
            result = payload.get("res", payload)
    if isinstance(result, dict):
        texts = result.get("rec_texts")
        scores = result.get("rec_scores")
        polygons = result.get("dt_polys")
        if polygons is None:
            polygons = result.get("rec_polys")
        texts = list(texts) if texts is not None else []
        scores = list(scores) if scores is not None else []
        polygons = list(polygons) if polygons is not None else []
        for text, score, polygon in zip(texts, scores, polygons):
            yield polygon, text, score
        return
    if not isinstance(result, (list, tuple)):
        return
    # 2.x returns [ [ [polygon, (text, score)], ... ] ] for one image.
    for item in result:
        if not isinstance(item, (dict, list, tuple)) and hasattr(item, "json"):
            yield from _iter_predictions(item)
        elif isinstance(item, dict):
            yield from _iter_predictions(item)
        elif isinstance(item, (list, tuple)) and len(item) >= 2:
            polygon, recognized = item[0], item[1]
            if (isinstance(recognized, (list, tuple)) and len(recognized) >= 2
                    and isinstance(recognized[0], str)):
                yield polygon, recognized[0], recognized[1]
            else:
                yield from _iter_predictions(item)
        elif isinstance(item, (list, tuple)):
            yield from _iter_predictions(item)


async def run_ocr(
    image_path: str,
    analysis_id: str,
    db: AsyncSession,
) -> list[dict[str, Any]]:
    """Run OCR in a worker thread and persist recognized tokens in original-image pixels."""
    import cv2

    def recognize():
        engine = _engine(settings.ocr_language)
        try:
            major = int(importlib.metadata.version("paddleocr").split(".", 1)[0])
        except (importlib.metadata.PackageNotFoundError, ValueError):
            major = 2

        img = cv2.imread(str(image_path), cv2.IMREAD_COLOR)
        scale = 1.0
        target_input: Any = str(image_path)
        if img is not None:
            h, w = img.shape[:2]
            max_side = max(h, w)
            # Upscale low-resolution scans (< 1600px) so small plot digits stay crisp,
            # then map all OCR polygon coordinates cleanly back to original pixels.
            if 0 < max_side < 1600:
                scale = min(2.0, 1600.0 / float(max_side))
                target_input = cv2.resize(
                    img,
                    (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
                    interpolation=cv2.INTER_CUBIC,
                )

        if major >= 3:
            return engine.predict(target_input), scale
        try:
            return engine.ocr(target_input, cls=True), scale
        except TypeError:
            # PaddleOCR 3.x removed the old ``cls`` keyword.
            return engine.ocr(target_input), scale

    raw, scale = await asyncio.to_thread(recognize)
    output: list[dict[str, Any]] = []
    rows: list[OCRResult] = []
    seen_tokens: set[tuple[str, int, int]] = set()
    inv_scale = 1.0 / scale if scale > 0 else 1.0

    for polygon, text, score in _iter_predictions(raw):
        text = str(text).strip()
        if not text or not any(ch.isalnum() for ch in text):
            continue
        try:
            points = [[float(point[0]) * inv_scale, float(point[1]) * inv_scale] for point in polygon]
            if len(points) < 3:
                continue
            xs = [point[0] for point in points]
            ys = [point[1] for point in points]
            if not all(
                val == val and abs(val) < 1e7
                for val in (*xs, *ys)
            ):
                continue
            confidence = max(0.0, min(1.0, float(score)))
        except (TypeError, ValueError, IndexError):
            log.debug("Ignoring malformed OCR prediction")
            continue
        bbox = [min(xs), min(ys), max(xs), max(ys)]
        # Use true polygon centroid instead of axis-aligned bbox midpoint so
        # that rotated/skewed text boxes are associated with the correct plot region.
        center = [sum(xs) / len(xs), sum(ys) / len(ys)]
        dedup_key = (text.casefold(), int(round(center[0] / 4.0)), int(round(center[1] / 4.0)))
        if dedup_key in seen_tokens:
            continue
        seen_tokens.add(dedup_key)
        item = {
            "id": str(uuid.uuid4()),
            "text": text,
            "confidence": confidence,
            "bbox": bbox,
            "center": center,
        }
        rows.append(OCRResult(
            id=item["id"], analysis_id=analysis_id, text=text,
            confidence=confidence, bbox_json=json.dumps(bbox),
            center_json=json.dumps(center),
        ))
        output.append(item)
    if rows:
        db.add_all(rows)
        await db.flush()
    log.info("OCR extracted %d text tokens (scale=%.2f)", len(output), scale)
    return output
