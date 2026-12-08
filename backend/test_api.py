import sys
from pathlib import Path
import requests

if len(sys.argv) > 1:
    filepath = Path(sys.argv[1])
else:
    upload_dir = Path(__file__).parent / "uploads"
    images = sorted(
        p for p in upload_dir.glob("*")
        if p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}
    ) if upload_dir.exists() else []
    if not images:
        raise SystemExit("Pass an image path or place a sample image in backend/uploads/.")
    filepath = images[0]

# Upload
res = requests.get("http://localhost:8000/api/project")
projects = res.json()
project_id = projects[0]["id"] if projects else None

with open(filepath, "rb") as f:
    files = {"file": ("Surveyor Plot Layout.png", f, "image/png")}
    data = {"project_id": project_id} if project_id else {}
    print("Uploading...")
    res = requests.post("http://localhost:8000/api/upload", files=files, data=data)
    print(res.status_code, res.text)
    
    doc_id = res.json()["document_id"]
    
    # Analyze
    print(f"Analyzing document {doc_id}...")
    res = requests.post(f"http://localhost:8000/api/analyze/{doc_id}")
    print(res.status_code, res.text)
