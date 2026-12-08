import asyncio
import uuid
from app.database.engine import AsyncSessionLocal
from app.database.models import Document
from app.services.pipeline import run_full_pipeline
from sqlalchemy import select

async def main():
    async with AsyncSessionLocal() as db:
        result = await db.execute(select(Document).order_by(Document.uploaded_at.desc()).limit(1))
        doc = result.scalar_one_or_none()
        if not doc:
            print("No doc found")
            return
            
        analysis_id = str(uuid.uuid4())
        print(f"Running pipeline for doc {doc.id}, analysis {analysis_id}")
        await run_full_pipeline(db, doc.id, analysis_id, target_plot_number=None)
        await db.commit()
        print(f"Finished! Analysis ID: {analysis_id}")

if __name__ == "__main__":
    asyncio.run(main())
