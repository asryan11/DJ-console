from __future__ import annotations

import threading
import time
from pathlib import Path

from fastapi.testclient import TestClient

from dj_server.app import create_app
from dj_server.config import Settings
from dj_server.requests_store import GuestRequest, GuestRequestStore


def _make_settings(tmp_path: Path) -> Settings:
    return Settings(
        cache_dir=tmp_path / "cache",
        upload_dir=tmp_path / "uploads",
        music_dirs=[],
        cpu_threads=2,
    )


def test_guest_request_store_dedup_sorting_upvote_and_dismiss() -> None:
    store = GuestRequestStore()
    assert store.list_requests() == []

    first = store.add_request("t1", "Track One", "Alice")
    assert isinstance(first["id"], str) and first["id"]
    assert first["track_id"] == "t1"
    assert first["title"] == "Track One"
    assert first["guest_name"] == "Alice"
    assert first["votes"] == 1
    assert isinstance(first["created_at"], float)

    time.sleep(0.01)
    second = store.add_request("t2", "Track Two", "  ")
    assert second["guest_name"] == "Guest"
    assert second["votes"] == 1

    # Duplicate track_id increments votes instead of creating duplicate row
    deduped = store.add_request("t2", "Track Two", "Bob")
    assert deduped["id"] == second["id"]
    assert deduped["votes"] == 2

    # Sorted by (-votes, created_at)
    listed = store.list_requests()
    assert [item["track_id"] for item in listed] == ["t2", "t1"]

    # Upvote first track twice so it moves ahead of t2 (3 > 2)
    up1 = store.upvote(first["id"])
    assert up1 is not None and up1["votes"] == 2
    # Tie-breaker: created_at ascending -> t1 was created earlier than t2
    assert [item["track_id"] for item in store.list_requests()] == ["t1", "t2"]

    up2 = store.upvote(first["id"])
    assert up2 is not None and up2["votes"] == 3
    assert [item["track_id"] for item in store.list_requests()] == ["t1", "t2"]

    assert store.upvote("nonexistent") is None
    assert store.dismiss("nonexistent") is False
    assert store.dismiss(first["id"]) is True
    assert [item["track_id"] for item in store.list_requests()] == ["t2"]

    # Verify GuestRequest dataclass fields
    req = GuestRequest(
        id="r1",
        track_id="t1",
        title="Title",
        guest_name="DJ",
        votes=1,
        created_at=123.4,
    )
    assert req.track_id == "t1"


def test_guest_request_store_thread_safety() -> None:
    store = GuestRequestStore()
    errors: list[Exception] = []

    def worker(idx: int) -> None:
        try:
            for _ in range(25):
                store.add_request(f"track-{idx % 3}", f"Song {idx % 3}", f"Guest-{idx}")
        except Exception as exc:  # pragma: no cover
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert not errors
    listed = store.list_requests()
    assert len(listed) == 3
    assert sum(item["votes"] for item in listed) == 150


def test_guest_requests_api_endpoints(tmp_path: Path, sample_wav: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    assert isinstance(app.state.requests, GuestRequestStore)
    client = TestClient(app)

    wav_bytes = sample_wav.read_bytes()
    t1 = client.post(
        "/api/tracks/upload",
        files={"file": ("one.wav", wav_bytes, "audio/wav")},
    ).json()

    # Empty initially
    assert client.get("/api/requests").json() == []

    # Unknown track_id -> 404
    missing_track = client.post(
        "/api/requests",
        json={"track_id": "missing-id", "guest_name": "Sam"},
    )
    assert missing_track.status_code == 404

    # Create request (default guest_name)
    created = client.post("/api/requests", json={"track_id": t1["id"]})
    assert created.status_code == 200
    req = created.json()
    assert req["track_id"] == t1["id"]
    assert req["title"] == t1["title"]
    assert req["guest_name"] == "Guest"
    assert req["votes"] == 1

    # Duplicate request increments votes
    dup = client.post(
        "/api/requests",
        json={"track_id": t1["id"], "guest_name": "Priya"},
    )
    assert dup.status_code == 200
    assert dup.json()["id"] == req["id"]
    assert dup.json()["votes"] == 2

    # Upvote endpoint
    upvoted = client.post(f"/api/requests/{req['id']}/upvote")
    assert upvoted.status_code == 200
    assert upvoted.json()["votes"] == 3

    assert client.post("/api/requests/missing-req/upvote").status_code == 404

    # List endpoint
    listed = client.get("/api/requests")
    assert listed.status_code == 200
    assert len(listed.json()) == 1
    assert listed.json()[0]["votes"] == 3

    # Dismiss endpoint
    dismissed = client.delete(f"/api/requests/{req['id']}")
    assert dismissed.status_code == 200
    assert dismissed.json() == {"dismissed": True}
    assert client.get("/api/requests").json() == []

    assert client.delete(f"/api/requests/{req['id']}").status_code == 404
