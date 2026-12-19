from __future__ import annotations

import threading
import time
import uuid
from dataclasses import asdict, dataclass
from typing import Any


@dataclass
class GuestRequest:
    """In-memory song request submitted by a party guest."""

    id: str
    track_id: str
    title: str
    guest_name: str
    votes: int
    created_at: float

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class GuestRequestStore:
    """Thread-safe in-memory store for deduplicated, vote-sorted guest song requests."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._requests: dict[str, GuestRequest] = {}
        self._by_track: dict[str, str] = {}

    def list_requests(self) -> list[dict[str, Any]]:
        """Return all active requests sorted by votes descending, then creation time ascending."""
        with self._lock:
            ordered = sorted(
                self._requests.values(),
                key=lambda req: (-req.votes, req.created_at),
            )
            return [req.to_dict() for req in ordered]

    def add_request(self, track_id: str, title: str, guest_name: str) -> dict[str, Any]:
        """Add a guest request or increment votes if `track_id` is already queued."""
        with self._lock:
            existing_id = self._by_track.get(track_id)
            if existing_id is not None and existing_id in self._requests:
                req = self._requests[existing_id]
                req.votes += 1
                return req.to_dict()

            req_id = uuid.uuid4().hex[:12]
            clean_name = guest_name.strip() or "Guest"
            req = GuestRequest(
                id=req_id,
                track_id=track_id,
                title=title,
                guest_name=clean_name,
                votes=1,
                created_at=time.time(),
            )
            self._requests[req_id] = req
            self._by_track[track_id] = req_id
            return req.to_dict()

    def upvote(self, req_id: str) -> dict[str, Any] | None:
        """Increment vote count for `req_id`, returning None if not found."""
        with self._lock:
            req = self._requests.get(req_id)
            if req is None:
                return None
            req.votes += 1
            return req.to_dict()

    def dismiss(self, req_id: str) -> bool:
        """Remove a request from the queue, returning True if it existed."""
        with self._lock:
            req = self._requests.pop(req_id, None)
            if req is None:
                return False
            self._by_track.pop(req.track_id, None)
            return True
