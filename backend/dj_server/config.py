from __future__ import annotations

import os
import shutil
from dataclasses import dataclass
from pathlib import Path

SUPPORTED_EXTENSIONS: tuple[str, ...] = (".mp3", ".wav", ".m4a", ".flac", ".ogg")

DEFAULT_CPU_THREADS = 3


@dataclass(frozen=True)
class Settings:
    """Runtime configuration for the local DJ backend."""

    cache_dir: Path
    upload_dir: Path
    music_dirs: list[Path]
    cpu_threads: int


def configure_ffmpeg(bin_dir: Path) -> Path | None:
    """Ensure an `ffmpeg` executable is discoverable on PATH via imageio-ffmpeg."""
    existing = shutil.which("ffmpeg")
    if existing:
        return Path(existing)

    try:
        import imageio_ffmpeg

        src_exe = Path(imageio_ffmpeg.get_ffmpeg_exe())
    except Exception:
        return None

    if not src_exe.exists():
        return None

    bin_dir.mkdir(parents=True, exist_ok=True)
    exe_name = "ffmpeg.exe" if os.name == "nt" else "ffmpeg"
    target_exe = bin_dir / exe_name

    if not target_exe.exists():
        try:
            os.link(src_exe, target_exe)
        except OSError:
            shutil.copy2(src_exe, target_exe)

    os.environ.setdefault("IMAGEIO_FFMPEG_EXE", str(src_exe))
    os.environ.setdefault("FFMPEG_BINARY", str(target_exe))

    current_path = os.environ.get("PATH", "")
    bin_str = str(bin_dir)
    path_parts = current_path.split(os.pathsep) if current_path else []
    if bin_str not in path_parts:
        os.environ["PATH"] = f"{bin_str}{os.pathsep}{current_path}" if current_path else bin_str

    return target_exe


def configure_cpu_threads(cpu_threads: int) -> None:
    """Throttle CPU thread env vars for background audio/ML processing."""
    threads_str = str(max(1, cpu_threads))
    os.environ.setdefault("TORCH_NUM_THREADS", threads_str)
    os.environ.setdefault("OMP_NUM_THREADS", threads_str)


def get_settings() -> Settings:
    """Build and initialize backend Settings from environment and defaults."""
    project_root = Path(__file__).resolve().parents[2]
    cache_dir = Path(os.environ.get("DJ_CACHE_DIR", str(project_root / ".djcache"))).resolve()
    upload_dir = Path(os.environ.get("DJ_UPLOAD_DIR", str(cache_dir / "uploads"))).resolve()

    raw_music_dirs = os.environ.get("DJ_MUSIC_DIRS", "").strip()
    if raw_music_dirs:
        music_dirs = [Path(p).expanduser().resolve() for p in raw_music_dirs.split(os.pathsep) if p.strip()]
    else:
        music_dirs = [(Path.home() / "Music").resolve()]

    raw_threads = os.environ.get("DJ_CPU_THREADS", str(DEFAULT_CPU_THREADS))
    try:
        cpu_threads = max(1, int(raw_threads))
    except ValueError:
        cpu_threads = DEFAULT_CPU_THREADS

    cache_dir.mkdir(parents=True, exist_ok=True)
    upload_dir.mkdir(parents=True, exist_ok=True)
    configure_cpu_threads(cpu_threads)
    configure_ffmpeg(cache_dir / "bin")

    return Settings(
        cache_dir=cache_dir,
        upload_dir=upload_dir,
        music_dirs=music_dirs,
        cpu_threads=cpu_threads,
    )
