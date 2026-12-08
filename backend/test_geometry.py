import asyncio
import json
from app.database.engine import AsyncSessionLocal
from app.database.models import AnalysisResult, Plot
from app.services.geometry_service import reconstruct_geometry
from sqlalchemy import select

async def main():
    async with AsyncSessionLocal() as db:
        # Get the latest analysis
        result = await db.execute(select(AnalysisResult).limit(1))
        analysis = result.scalar_one_or_none()
        if not analysis:
            print("No analysis found")
            return
            
        print(f"Testing geometry reconstruction for analysis {analysis.id}")
        fusion_result = json.loads(analysis.fusion_json)
        
        # Clear existing geometries to avoid duplicate/leftover data issues? 
        # reconstruct_geometry handles updating existing ones, but let's just let it run.
        
        res = await reconstruct_geometry(analysis.id, fusion_result, db)
        await db.commit()
        print("Reconstruction complete!")
        print("Summary:", res)

if __name__ == "__main__":
    asyncio.run(main())
