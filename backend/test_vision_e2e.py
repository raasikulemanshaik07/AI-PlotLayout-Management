"""
End-to-end integration test: calls run_vision_llm via the real vision_service.
Run from the backend/ directory: python test_vision_e2e.py
"""
import asyncio
import sys
from pathlib import Path

# Make sure we import the real app package, not a stale cached one.
sys.path.insert(0, str(Path(__file__).parent))

from app.services.vision_service import run_vision_llm


async def main() -> None:
    upload_dir = Path("uploads")
    image_path: str | None = None
    if upload_dir.exists():
        for f in sorted(upload_dir.iterdir()):
            if f.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}:
                image_path = str(f)
                break

    if not image_path:
        print("ERROR: No images in uploads/ — upload a survey first.")
        sys.exit(1)

    print(f"Image: {image_path}")
    print("Calling run_vision_llm …")

    result = await run_vision_llm(image_path=image_path, document_id="e2e-test")

    if result is None:
        print("RESULT: None (LLM disabled or no API key)")
        sys.exit(1)

    print("SUCCESS")
    print(f"  model:          {result.get('model')}")
    print(f"  plots:          {len(result.get('plots', []))}")
    print(f"  features:       {len(result.get('features', []))}")
    print(f"  uncertainties:  {len(result.get('uncertain_items', []))}")
    print("\nPlots:")
    for p in result.get("plots", []):
        print(f"  plot_number={p.get('plot_number')}  confidence={p.get('confidence')}")
    print("\nFeatures:")
    for f in result.get("features", []):
        print(f"  type={f.get('type')}  label={f.get('label')}  conf={f.get('confidence')}")
    print("\nUncertain items:")
    for u in result.get("uncertain_items", []):
        print(f"  {u}")


if __name__ == "__main__":
    asyncio.run(main())
