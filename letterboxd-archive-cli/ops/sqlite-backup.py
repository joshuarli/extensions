"""Copy a live SQLite database into a new file through the online backup API."""
import os
import sqlite3
import sys

source, destination = sys.argv[1:]
staged = destination + "-new"
try:
    live = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    copy = sqlite3.connect(staged)
    live.backup(copy)
    copy.close()
    live.close()
    os.replace(staged, destination)
except BaseException:
    if os.path.exists(staged):
        os.remove(staged)
    raise
