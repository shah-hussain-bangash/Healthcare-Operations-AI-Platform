"""Regenerate the exact titled inventory from the repository's requirements PDF."""

import json
import re
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parent.parent
source = root / "docs/healthcare-ai-capabilities-490.pdf"
output = root / "public/capabilities.json"
raw = subprocess.check_output(["pdftotext", "-layout", str(source), "-"], text=True)
entries = []
for page, content in enumerate(raw.split("\f"), start=1):
    for line in content.splitlines():
        match = re.fullmatch(r"\s*(\d+)\.\s+(.+?)\s*", line)
        if match:
            entries.append({"id": int(match[1]), "title": match[2], "page": page})
        elif line.strip():
            raise ValueError(f"Unexpected PDF line on page {page}: {line}")

if [entry["id"] for entry in entries] != list(range(1, 491)):
    raise ValueError("Expected capability IDs 1 through 490 exactly once")

output.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
