#!/usr/bin/env python3
"""Reproducible CLI tool to configure the Cloudflare R2 bucket and sync .rd5 + .pmtiles data."""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SEGMENTS_DIR = REPO_ROOT / "data" / "segments4"
MAP_TILES_DIR = REPO_ROOT / "web" / "map-tiles"
CYCLE_REFS_BIN = REPO_ROOT / "data" / "cycle_refs.bin"
PMTILES_CLI = REPO_ROOT / "tools" / "pmtiles"

DEFAULT_BUCKET = "gbrouter"
DEFAULT_DOMAIN = "tiles.surita.dev"
DEFAULT_ZONE_ID = os.environ.get("CLOUDFLARE_ZONE_ID", "")
BROUTER_SEGMENTS_URL = "https://brouter.de/brouter/segments4"

# Must stay aligned with UK_SEGMENTS in web/src/segment-cache.ts
UK_SEGMENTS = [
    "E0_N50",
    "W5_N50",
    "W5_N55",
    "W5_N60",
    "W10_N50",
    "W10_N55",
    "W15_N50",
]

# Must stay aligned with R2_RD5_SEGMENT_SET in web/src/worker.ts
EUROPE_SEGMENTS = [
    "E0_N35", "E0_N40", "E0_N45", "E0_N55", "E0_N60",
    "E5_N35", "E5_N40", "E5_N45", "E5_N50", "E5_N55", "E5_N60",
    "E10_N35", "E10_N40", "E10_N45", "E10_N50", "E10_N55", "E10_N60", "E10_N65",
    "E15_N35", "E15_N40", "E15_N45", "E15_N50", "E15_N55", "E15_N60", "E15_N65", "E15_N70",
    "E20_N35", "E20_N40", "E20_N45", "E20_N50", "E20_N55", "E20_N60", "E20_N65", "E20_N70",
    "E25_N35", "E25_N40", "E25_N45", "E25_N50", "E25_N55", "E25_N60", "E25_N65", "E25_N70",
    "E30_N35", "E30_N40", "E30_N45", "E30_N50", "E30_N55", "E30_N60", "E30_N65", "E30_N70",
    "W5_N35", "W5_N40", "W5_N45",
    "W10_N35", "W10_N40", "W10_N45", "W10_N60", "W10_N70",
    "W15_N25", "W15_N60", "W15_N65",
    "W20_N25", "W20_N30", "W20_N60", "W20_N65", "W20_N70",
    "W25_N60", "W25_N65", "W25_N70",
    "W30_N35",
]

SAO_PAULO_RD5_SEGMENTS = [
    "W45_S25", "W50_S20", "W50_S25", "W50_S30", "W55_S20", "W55_S25",
]

# Must stay aligned with R2_PMTILES_SEGMENT_BOUNDS in web/src/segment-cache.ts
SAO_PAULO_PMTILES_SEGMENTS = [
    "W50_S25", "W55_S25", "W50_S20", "W55_S20",
]

ALL_RD5_SEGMENTS = UK_SEGMENTS + EUROPE_SEGMENTS + SAO_PAULO_RD5_SEGMENTS
ALL_PMTILES_SEGMENTS = UK_SEGMENTS + SAO_PAULO_PMTILES_SEGMENTS

CORS_RULES = {
    "rules": [
        {
            "allowed": {
                "origins": [
                    "https://router.surita.dev",
                    "http://localhost:3000",
                    "https://localhost:3000",
                    "https://localhost",
                    "capacitor://localhost",
                ],
                "methods": ["GET", "HEAD"],
                "headers": ["*"],
            },
            "exposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges", "ETag"],
            "maxAgeSeconds": 86400,
        }
    ]
}

MULTIPART_WORKER_JS = """export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const key = url.searchParams.get("key");
    const action = url.searchParams.get("action");
    if (!key) return new Response("Missing key", { status: 400 });

    if (action === "create") {
      const contentType = url.searchParams.get("type") || "application/octet-stream";
      const mpu = await env.BUCKET.createMultipartUpload(key, {
        httpMetadata: { contentType },
      });
      return Response.json({ uploadId: mpu.uploadId, key: mpu.key });
    }
    if (action === "part") {
      const uploadId = url.searchParams.get("uploadId");
      const partNumber = Number(url.searchParams.get("partNumber"));
      const mpu = env.BUCKET.resumeMultipartUpload(key, uploadId);
      const part = await mpu.uploadPart(partNumber, req.body);
      return Response.json(part);
    }
    if (action === "complete") {
      const uploadId = url.searchParams.get("uploadId");
      const parts = await req.json();
      const mpu = env.BUCKET.resumeMultipartUpload(key, uploadId);
      const obj = await mpu.complete(parts);
      return Response.json({ key: obj.key, size: obj.size, etag: obj.httpEtag });
    }
    return new Response("Unknown action", { status: 400 });
  }
};
"""


def wrangler_cmd(*args: str):
    exe = shutil.which("wrangler")
    if exe:
        return [exe, *args]
    return ["npx", "--yes", "wrangler", *args]


def run(cmd, **kwargs):
    print(f"$ {' '.join(str(c) for c in cmd)}", flush=True)
    subprocess.run(cmd, check=True, **kwargs)


def parse_segment_bbox(segment_id: str):
    m = re.match(r"^([EW])(\d+)_([NS])(\d+)$", segment_id)
    if not m:
        raise ValueError(f"Invalid segment ID: {segment_id}")
    min_lon = -int(m.group(2)) if m.group(1) == "W" else int(m.group(2))
    min_lat = -int(m.group(4)) if m.group(3) == "S" else int(m.group(4))
    return min_lon, min_lat, min_lon + 5, min_lat + 5


def download_file_with_retry(url: str, dest: Path, timeout: int = 180, attempts: int = 3):
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f"{dest.name}.tmp")
    for attempt in range(1, attempts + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "rsrouter-r2-sync"})
            with urllib.request.urlopen(req, timeout=timeout) as resp, open(tmp, "wb") as out:
                shutil.copyfileobj(resp, out)
            if tmp.stat().st_size == 0:
                raise RuntimeError(f"Empty response from {url}")
            tmp.replace(dest)
            return
        except Exception:
            tmp.unlink(missing_ok=True)
            if attempt == attempts:
                raise
            time.sleep(2 * attempt)


def latest_openfreemap_build_url() -> str:
    req = urllib.request.Request(
        "https://btrfs.openfreemap.com/files.txt",
        headers={"User-Agent": "rsrouter-r2-sync"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        lines = resp.read().decode("utf-8").splitlines()
    pmtiles_lines = [line.strip() for line in lines if line.strip().endswith("/tiles.pmtiles")]
    if not pmtiles_lines:
        raise RuntimeError("No tiles.pmtiles entry found in https://btrfs.openfreemap.com/files.txt")
    return f"https://btrfs.openfreemap.com/{pmtiles_lines[-1]}"


def ensure_cycle_refs(domain: str, refresh: bool = False):
    if refresh:
        run([sys.executable, str(REPO_ROOT / "tools" / "fetch_cycle_refs.py"), str(CYCLE_REFS_BIN)])
        return
    if CYCLE_REFS_BIN.exists():
        return
    url = f"https://{domain}/map-tiles/cycle_refs.bin"
    print(f"Downloading cached cycle_refs.bin from {url} -> {CYCLE_REFS_BIN}...", flush=True)
    download_file_with_retry(url, CYCLE_REFS_BIN, timeout=60)


def build_cycle_routes_pmtiles(domain: str, refresh_refs: bool = False, allow_partial: bool = False):
    MAP_TILES_DIR.mkdir(parents=True, exist_ok=True)
    if not allow_partial:
        missing = [seg for seg in ALL_RD5_SEGMENTS if not (SEGMENTS_DIR / f"{seg}.rd5").exists()]
        if missing:
            preview = ", ".join(missing[:8])
            suffix = " ..." if len(missing) > 8 else ""
            raise RuntimeError(
                f"Refusing to build partial cycle_routes.pmtiles: missing {len(missing)} of "
                f"{len(ALL_RD5_SEGMENTS)} .rd5 segments in {SEGMENTS_DIR} ({preview}{suffix}). "
                f"Pass --allow-partial-cycle-routes to override."
            )
    ensure_cycle_refs(domain, refresh=refresh_refs)
    run(
        [
            "cargo",
            "run",
            "--release",
            "--features",
            "cli",
            "--manifest-path",
            str(REPO_ROOT / "crates" / "route-tools" / "Cargo.toml"),
            "--bin",
            "build_cycle_tiles",
            "--",
            str(SEGMENTS_DIR),
            str(REPO_ROOT / "profiles" / "lookups.dat"),
            str(MAP_TILES_DIR / "cycle_routes.pmtiles"),
        ],
        cwd=REPO_ROOT,
    )


def download_rd5_segments(segments, workers: int = 4):
    SEGMENTS_DIR.mkdir(parents=True, exist_ok=True)

    def fetch_one(seg: str):
        dest = SEGMENTS_DIR / f"{seg}.rd5"
        url = f"{BROUTER_SEGMENTS_URL}/{seg}.rd5"
        print(f"Downloading {url} -> {dest}...", flush=True)
        download_file_with_retry(url, dest, timeout=180)

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futures = [pool.submit(fetch_one, seg) for seg in segments]
        for fut in as_completed(futures):
            fut.result()


def extract_pmtiles_segments(segments, planet_url: str):
    if not PMTILES_CLI.exists():
        raise FileNotFoundError(f"pmtiles CLI not found at {PMTILES_CLI}")
    MAP_TILES_DIR.mkdir(parents=True, exist_ok=True)
    for seg in segments:
        out_path = MAP_TILES_DIR / f"{seg}.pmtiles"
        tmp_path = MAP_TILES_DIR / f"{seg}.pmtiles.tmp"
        bbox = ",".join(str(x) for x in parse_segment_bbox(seg))
        print(f"Extracting {seg}.pmtiles (bbox={bbox}) from {planet_url}...", flush=True)
        run([
            str(PMTILES_CLI),
            "extract",
            planet_url,
            str(tmp_path),
            f"--bbox={bbox}",
            "--maxzoom=14",
        ])
        tmp_path.rename(out_path)


def setup_bucket(bucket: str, domain: str, zone_id: str):
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf:
        json.dump(CORS_RULES, tf, indent=2)
        cors_file = tf.name
    try:
        run(wrangler_cmd("r2", "bucket", "cors", "set", bucket, "--file", cors_file, "-y"))
    finally:
        os.unlink(cors_file)

    if zone_id:
        subprocess.run(
            wrangler_cmd("r2", "bucket", "domain", "add", bucket, "--domain", domain, "--zone-id", zone_id, "-y"),
            check=False,
        )
    subprocess.run(wrangler_cmd("r2", "bucket", "dev-url", "disable", bucket, "-y"), check=False)


def upload_small_file(bucket: str, key: str, filepath: Path, content_type: str, attempts: int = 3):
    cmd = wrangler_cmd(
        "r2",
        "object",
        "put",
        f"{bucket}/{key}",
        "--file",
        str(filepath),
        "--content-type",
        content_type,
        "--remote",
    )
    for attempt in range(1, attempts + 1):
        try:
            run(cmd)
            return
        except subprocess.CalledProcessError:
            if attempt == attempts:
                raise
            time.sleep(2 * attempt)


def upload_large_files_via_worker(bucket: str, files_to_upload):
    if not files_to_upload:
        return
    worker_host = "upload-tmp.surita.dev"
    edge_ip = "104.21.28.92"
    base_url = f"https://{worker_host}"
    chunk_size = 50 * 1024 * 1024  # 50 MiB

    with tempfile.TemporaryDirectory() as tmpdir:
        worker_js = Path(tmpdir) / "worker.js"
        wrangler_toml = Path(tmpdir) / "wrangler.toml"
        worker_js.write_text(MULTIPART_WORKER_JS)
        wrangler_toml.write_text(
            f'name = "gbrouter-uploader-tmp"\n'
            f'main = "{worker_js}"\n'
            f'compatibility_date = "2024-10-01"\n'
            f'routes = [{{ pattern = "{worker_host}", custom_domain = true }}]\n\n'
            f'[[r2_buckets]]\n'
            f'binding = "BUCKET"\n'
            f'bucket_name = "{bucket}"\n'
        )
        run(wrangler_cmd("deploy", "-c", str(wrangler_toml)))
        time.sleep(6)
        try:
            for key, filepath, content_type in files_to_upload:
                size_mb = filepath.stat().st_size / (1024 * 1024)
                print(f"Multipart uploading {key} ({size_mb:.1f} MiB)...", flush=True)
                create_cmd = [
                    "curl", "-sf", "--retry", "8", "--retry-all-errors", "--retry-delay", "2",
                    "--resolve", f"{worker_host}:443:{edge_ip}",
                    "-X", "POST",
                    f"{base_url}/?action=create&key={urllib.parse.quote(key)}&type={urllib.parse.quote(content_type)}",
                ]
                upload_id = json.loads(subprocess.check_output(create_cmd).decode())["uploadId"]
                parts = []
                with open(filepath, "rb") as f:
                    part_num = 1
                    while True:
                        chunk = f.read(chunk_size)
                        if not chunk:
                            break
                        part_file = Path(tmpdir) / f"part_{part_num}.bin"
                        part_file.write_bytes(chunk)
                        try:
                            print(f"  Part {part_num} ({len(chunk) / (1024 * 1024):.1f} MiB)...", flush=True)
                            part_url = (
                                f"{base_url}/?action=part&key={urllib.parse.quote(key)}"
                                f"&uploadId={urllib.parse.quote(upload_id)}&partNumber={part_num}"
                            )
                            part_out = subprocess.check_output([
                                "curl", "-sf", "--retry", "8", "--retry-all-errors", "--retry-delay", "2",
                                "--resolve", f"{worker_host}:443:{edge_ip}",
                                "-X", "PUT",
                                "--data-binary", f"@{part_file}",
                                "-H", "Content-Type: application/octet-stream",
                                part_url,
                            ])
                            parts.append(json.loads(part_out.decode()))
                        finally:
                            part_file.unlink(missing_ok=True)
                        part_num += 1

                comp_url = (
                    f"{base_url}/?action=complete&key={urllib.parse.quote(key)}"
                    f"&uploadId={urllib.parse.quote(upload_id)}"
                )
                subprocess.check_output([
                    "curl", "-sf", "--retry", "8", "--retry-all-errors", "--retry-delay", "2",
                    "--resolve", f"{worker_host}:443:{edge_ip}",
                    "-X", "POST",
                    "-H", "Content-Type: application/json",
                    "-d", json.dumps(parts),
                    comp_url,
                ])
                print(f"Completed {key}.", flush=True)
        finally:
            subprocess.run(wrangler_cmd("delete", "-c", str(wrangler_toml), "--force"), check=False)


def upload_files(
    bucket: str,
    rd5_segments,
    pmtiles_segments,
    upload_rd5: bool,
    upload_pmtiles: bool,
    upload_cycle_routes: bool,
    upload_cycle_refs: bool,
    workers: int = 4,
):
    max_single_put = 290 * 1024 * 1024  # 290 MiB
    small_queue = []
    large_queue = []

    def enqueue(key: str, fp: Path, content_type: str):
        if not fp.exists():
            return
        if fp.stat().st_size > max_single_put:
            large_queue.append((key, fp, content_type))
        else:
            small_queue.append((key, fp, content_type))

    if upload_rd5:
        for seg in rd5_segments:
            enqueue(f"segments4/{seg}.rd5", SEGMENTS_DIR / f"{seg}.rd5", "application/octet-stream")

    if upload_cycle_routes:
        enqueue(
            "map-tiles/cycle_routes.pmtiles",
            MAP_TILES_DIR / "cycle_routes.pmtiles",
            "application/vnd.pmtiles",
        )

    if upload_cycle_refs:
        enqueue("map-tiles/cycle_refs.bin", CYCLE_REFS_BIN, "application/octet-stream")

    if upload_pmtiles:
        for seg in pmtiles_segments:
            enqueue(f"map-tiles/{seg}.pmtiles", MAP_TILES_DIR / f"{seg}.pmtiles", "application/vnd.pmtiles")

    if len(small_queue) > 1 and not shutil.which("wrangler"):
        run(wrangler_cmd("--version"))

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futures = [
            pool.submit(upload_small_file, bucket, key, fp, content_type)
            for key, fp, content_type in small_queue
        ]
        for fut in as_completed(futures):
            fut.result()

    upload_large_files_via_worker(bucket, large_queue)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bucket", default=DEFAULT_BUCKET)
    parser.add_argument("--domain", default=DEFAULT_DOMAIN)
    parser.add_argument("--zone-id", default=DEFAULT_ZONE_ID)
    parser.add_argument(
        "--segments",
        nargs="*",
        default=None,
        help="Explicit segment IDs to sync (defaults to all UK + Europe + Sao Paulo .rd5, and UK + Sao Paulo .pmtiles).",
    )
    parser.add_argument("--setup-bucket", action="store_true", help="Configure R2 CORS, custom domain, and disable r2.dev.")
    parser.add_argument("--rd5", action="store_true", help="Download latest .rd5 segments from brouter.de and upload to R2.")
    parser.add_argument("--pmtiles", action="store_true", help="Extract latest .pmtiles from OpenFreeMap planet build and upload to R2.")
    parser.add_argument("--cycle-routes", action="store_true", help="Build and upload map-tiles/cycle_routes.pmtiles.")
    parser.add_argument("--refresh-cycle-refs", action="store_true", help="Re-fetch data/cycle_refs.bin from Overpass and upload to R2.")
    parser.add_argument(
        "--allow-partial-cycle-routes",
        action="store_true",
        help="Allow rebuilding cycle_routes.pmtiles without all expected .rd5 segments present.",
    )
    parser.add_argument("--upload-only", action="store_true", help="Upload already-present local files without downloading/extracting.")
    parser.add_argument("--planet-url", default=None, help="Explicit OpenFreeMap planet .pmtiles URL (defaults to latest build).")
    parser.add_argument("--workers", type=int, default=4, help="Parallel worker count for downloads and uploads.")
    args = parser.parse_args()

    if args.setup_bucket:
        setup_bucket(args.bucket, args.domain, args.zone_id)

    explicit_action = (
        args.rd5
        or args.pmtiles
        or args.cycle_routes
        or args.refresh_cycle_refs
        or args.setup_bucket
    )
    do_rd5 = args.rd5 or not explicit_action
    do_pmtiles = args.pmtiles
    rd5_segments = args.segments if args.segments is not None else ALL_RD5_SEGMENTS
    pmtiles_segments = args.segments if args.segments is not None else ALL_PMTILES_SEGMENTS
    full_rd5_sync = do_rd5 and set(ALL_RD5_SEGMENTS).issubset(set(rd5_segments))
    do_cycle_routes = args.cycle_routes or full_rd5_sync
    do_cycle_refs_upload = args.refresh_cycle_refs

    if not args.upload_only:
        if do_rd5:
            download_rd5_segments(rd5_segments, workers=args.workers)
        if args.refresh_cycle_refs and not do_cycle_routes:
            ensure_cycle_refs(args.domain, refresh=True)
        if do_cycle_routes:
            build_cycle_routes_pmtiles(
                args.domain,
                refresh_refs=args.refresh_cycle_refs,
                allow_partial=args.allow_partial_cycle_routes,
            )
        if do_pmtiles:
            planet = args.planet_url or latest_openfreemap_build_url()
            extract_pmtiles_segments(pmtiles_segments, planet)

    if do_rd5 or do_pmtiles or do_cycle_routes or do_cycle_refs_upload:
        upload_files(
            args.bucket,
            rd5_segments,
            pmtiles_segments,
            do_rd5,
            do_pmtiles,
            do_cycle_routes,
            do_cycle_refs_upload,
            workers=args.workers,
        )


if __name__ == "__main__":
    main()
