"""Non-destructive, conservative preprocessing for survey images."""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path

import cv2
import numpy as np

from app.config import settings

log = logging.getLogger(__name__)


async def preprocess_image(input_path: str, analysis_id: str) -> str:
    """Write a contrast-normalized grayscale copy in the original image frame.

    All OCR and geometry coordinates are persisted in original-image pixels.
    Rotation is deliberately not applied here: a deskewed raster without an
    inverse transform would silently misregister detected boundaries in the
    annotation, editor, and vector redraw.
    """

    def process() -> str:
        image = cv2.imread(str(input_path), cv2.IMREAD_COLOR)
        if image is None:
            raise ValueError("The uploaded image could not be decoded.")
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        # Edge-preserving bilateral denoise suppresses paper/JPEG speckle in flat
        # fills without blurring crisp plot boundaries or small plot digits.
        denoised = cv2.bilateralFilter(gray, d=5, sigmaColor=25, sigmaSpace=25)
        # Local contrast enhancement is gentle and preserves pixel dimensions,
        # so all OCR/CV coordinates still refer to the original image frame.
        enhanced = cv2.createCLAHE(clipLimit=1.8, tileGridSize=(8, 8)).apply(denoised)

        output_dir = settings.resolved_output_dir
        output_dir.mkdir(parents=True, exist_ok=True)
        path = output_dir / f"preprocessed_{analysis_id}.png"
        if not cv2.imwrite(str(path), enhanced):
            raise OSError("Could not save the preprocessed image.")
        return str(path.resolve())

    return await asyncio.to_thread(process)
