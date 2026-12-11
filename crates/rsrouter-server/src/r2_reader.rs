//! HTTP Range-backed [`Rd5SegmentReader`] that caches 1°×1° RD5 squares on local disk.

use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{self, Error, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use brouter_rs::rd5::rd5_slice::Rd5SegmentReader;

const HEADER_LEN: usize = 200;
const MAX_FETCH_ATTEMPTS: usize = 3;
const MAX_SQUARE_BYTES: u64 = 256 * 1024 * 1024;

type CachedTrailer = Arc<Mutex<Option<(u64, Vec<u8>)>>>;

#[derive(Clone, Debug)]
struct SegmentMeta {
    total_len: u64,
    header: [u8; HEADER_LEN],
    file_index: [u64; 25],
    trailer: CachedTrailer,
}

impl SegmentMeta {
    fn square_for_range(&self, start: u64, end: u64) -> Option<(usize, u64, u64)> {
        if start < HEADER_LEN as u64 || end > self.file_index[24] || start >= end {
            return None;
        }
        let mut sq_start = HEADER_LEN as u64;
        for (idx, &sq_end) in self.file_index.iter().enumerate() {
            if sq_start < sq_end && start >= sq_start && end <= sq_end {
                return Some((idx, sq_start, sq_end));
            }
            sq_start = sq_end;
        }
        None
    }
}

struct CachedSquare {
    file: Arc<File>,
    path: PathBuf,
    size: u64,
}

struct SquareDiskCache {
    max_bytes: u64,
    total_bytes: u64,
    entries: HashMap<String, CachedSquare>,
    order: VecDeque<String>,
}

impl SquareDiskCache {
    fn new(max_bytes: u64) -> Self {
        Self {
            max_bytes,
            total_bytes: 0,
            entries: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn touch(&mut self, key: &str) {
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            self.order.remove(pos);
            self.order.push_back(key.to_string());
        }
    }

    fn get(&mut self, key: &str, expected_size: u64) -> Option<Arc<File>> {
        let size_matches = self
            .entries
            .get(key)
            .map(|e| e.size == expected_size)
            .unwrap_or(false);
        if !size_matches {
            return None;
        }
        self.touch(key);
        self.entries.get(key).map(|e| Arc::clone(&e.file))
    }

    fn insert(&mut self, key: String, file: Arc<File>, path: PathBuf, size: u64) {
        if let Some(old) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.size);
            if let Some(pos) = self.order.iter().position(|k| k == &key) {
                self.order.remove(pos);
            }
        }
        self.total_bytes = self.total_bytes.saturating_add(size);
        self.entries
            .insert(key.clone(), CachedSquare { file, path, size });
        self.order.push_back(key.clone());
        self.evict_over_budget(&key);
    }

    fn evict_over_budget(&mut self, protected_key: &str) {
        if self.max_bytes == 0 {
            return;
        }
        while self.total_bytes > self.max_bytes && self.order.len() > 1 {
            let Some(victim_key) = self.order.pop_front() else {
                break;
            };
            if victim_key == protected_key {
                self.order.push_back(victim_key);
                break;
            }
            if let Some(removed) = self.entries.remove(&victim_key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.size);
                let _ = fs::remove_file(&removed.path);
            }
        }
    }
}

/// [`Rd5SegmentReader`] backed by an HTTP server supporting `Range` requests (such as Cloudflare R2).
///
/// Fetches the 200-byte segment header once per segment, then caches each touched 1°×1° square
/// as a local file under `cache_dir` with LRU disk eviction.
pub struct R2SquareSegmentReader {
    base_url: String,
    cache_dir: PathBuf,
    agent: ureq::Agent,
    segments: RwLock<HashMap<String, Option<Arc<SegmentMeta>>>>,
    segment_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    square_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    disk_cache: Mutex<SquareDiskCache>,
    tmp_seq: AtomicU64,
}

impl R2SquareSegmentReader {
    pub fn new<P: AsRef<Path>>(
        base_url: impl Into<String>,
        cache_dir: P,
        max_cache_bytes: u64,
    ) -> io::Result<Self> {
        let cache_dir = cache_dir.as_ref().to_path_buf();
        fs::create_dir_all(&cache_dir)?;

        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();

        let config = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(60)))
            .max_redirects(0)
            .http_status_as_error(false)
            .build();
        let agent = ureq::Agent::new_with_config(config);

        let mut disk_cache = SquareDiskCache::new(max_cache_bytes);
        load_existing_squares(&cache_dir, &mut disk_cache)?;

        Ok(Self {
            base_url: base_url.into().trim_end_matches('/').to_string(),
            cache_dir,
            agent,
            segments: RwLock::new(HashMap::new()),
            segment_locks: Mutex::new(HashMap::new()),
            square_locks: Mutex::new(HashMap::new()),
            disk_cache: Mutex::new(disk_cache),
            tmp_seq: AtomicU64::new(1),
        })
    }

    pub(crate) fn is_valid_segment_name(name: &str) -> bool {
        let Some((lon_part, lat_part)) = name.split_once('_') else {
            return false;
        };
        let (Some(lon_dir), Some(lat_dir)) =
            (lon_part.as_bytes().first(), lat_part.as_bytes().first())
        else {
            return false;
        };
        if !matches!(lon_dir, b'E' | b'W') || !matches!(lat_dir, b'N' | b'S') {
            return false;
        }
        let Ok(lon_val) = lon_part[1..].parse::<u16>() else {
            return false;
        };
        let Ok(lat_val) = lat_part[1..].parse::<u16>() else {
            return false;
        };
        // Reject leading zeros like E05_N50 (except exact E0 / N0).
        if lon_part[1..] != lon_val.to_string() || lat_part[1..] != lat_val.to_string() {
            return false;
        }
        lon_val % 5 == 0
            && lat_val % 5 == 0
            && lon_val <= 180
            && lat_val <= 90
            && !(*lon_dir == b'W' && lon_val == 0)
            && !(*lat_dir == b'S' && lat_val == 0)
    }

    fn segment_url(&self, segment_name: &str) -> String {
        format!("{}/{segment_name}.rd5", self.base_url)
    }

    fn lock_for_segment(&self, segment_name: &str) -> Arc<Mutex<()>> {
        let mut locks = self.segment_locks.lock().unwrap_or_else(|e| e.into_inner());
        Arc::clone(
            locks
                .entry(segment_name.to_string())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    }

    fn lock_for_square(&self, square_key: &str) -> Arc<Mutex<()>> {
        let mut locks = self.square_locks.lock().unwrap_or_else(|e| e.into_inner());
        Arc::clone(
            locks
                .entry(square_key.to_string())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    }

    fn fetch_range_response(
        &self,
        url: &str,
        start: u64,
        end_exclusive: u64,
    ) -> io::Result<ureq::http::Response<ureq::Body>> {
        if end_exclusive <= start {
            return Err(Error::new(ErrorKind::InvalidInput, "empty byte range"));
        }
        let range_val = format!("bytes={start}-{}", end_exclusive - 1);
        let mut last_err = None;
        for attempt in 0..MAX_FETCH_ATTEMPTS {
            match self.agent.get(url).header("Range", &range_val).call() {
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    if status == 206 || status == 200 || status == 404 || status == 416 {
                        return Ok(resp);
                    }
                    last_err = Some(Error::other(format!(
                        "HTTP {status} fetching {url} ({range_val})"
                    )));
                }
                Err(e) => {
                    last_err = Some(Error::other(format!(
                        "HTTP error fetching {url} ({range_val}): {e}"
                    )));
                }
            }
            if attempt + 1 < MAX_FETCH_ATTEMPTS {
                std::thread::sleep(Duration::from_millis(150 * (attempt as u64 + 1)));
            }
        }
        Err(last_err.unwrap_or_else(|| Error::other("HTTP fetch failed")))
    }

    fn fetch_exact_bytes(&self, url: &str, start: u64, end_exclusive: u64) -> io::Result<Vec<u8>> {
        let expected = (end_exclusive - start) as usize;
        let resp = self.fetch_range_response(url, start, end_exclusive)?;
        let status = resp.status().as_u16();
        if status == 404 {
            return Err(Error::new(
                ErrorKind::NotFound,
                format!("Segment not found: {url}"),
            ));
        }
        if status != 206 && status != 200 {
            return Err(Error::other(format!(
                "Unexpected HTTP {status} for {url} bytes={start}-{}",
                end_exclusive - 1
            )));
        }
        let reader = resp.into_body().into_reader();
        let mut buf = Vec::with_capacity(expected);
        reader.take(expected as u64 + 1).read_to_end(&mut buf)?;
        if status == 200 && start > 0 {
            // Server ignored Range and returned from byte 0.
            return Err(Error::other(format!(
                "Origin server ignored Range request for {url}"
            )));
        }
        if buf.len() != expected {
            return Err(Error::new(
                ErrorKind::UnexpectedEof,
                format!(
                    "Short range read for {url}: got {} bytes, expected {expected}",
                    buf.len()
                ),
            ));
        }
        Ok(buf)
    }

    fn get_or_load_meta(&self, segment_name: &str) -> io::Result<Option<Arc<SegmentMeta>>> {
        if !Self::is_valid_segment_name(segment_name) {
            return Ok(None);
        }
        if let Some(cached) = self.segments.read().unwrap().get(segment_name) {
            return Ok(cached.clone());
        }

        let seg_lock = self.lock_for_segment(segment_name);
        let _guard = seg_lock.lock().unwrap();

        if let Some(cached) = self.segments.read().unwrap().get(segment_name) {
            return Ok(cached.clone());
        }

        let url = self.segment_url(segment_name);
        let resp = self.fetch_range_response(&url, 0, HEADER_LEN as u64)?;
        let status = resp.status().as_u16();
        if status == 404 || status == 416 {
            self.segments
                .write()
                .unwrap()
                .insert(segment_name.to_string(), None);
            return Ok(None);
        }
        if status != 206 && status != 200 {
            return Err(Error::other(format!(
                "Unexpected HTTP {status} probing {url}"
            )));
        }

        let total_len = if status == 206 {
            parse_content_range_total(resp.headers().get("content-range"))
        } else {
            resp.headers()
                .get("content-length")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
        };

        let mut header = [0u8; HEADER_LEN];
        let mut reader = resp.into_body().into_reader();
        if let Err(e) = reader.read_exact(&mut header) {
            if e.kind() == ErrorKind::UnexpectedEof {
                self.segments
                    .write()
                    .unwrap()
                    .insert(segment_name.to_string(), None);
                return Ok(None);
            }
            return Err(e);
        }

        let total_len = match total_len {
            Some(len) if len >= HEADER_LEN as u64 => len,
            _ => {
                return Err(Error::other(format!(
                    "Missing Content-Range total length for {url}"
                )));
            }
        };

        let mut file_index = [0u64; 25];
        for (i, slot) in file_index.iter_mut().enumerate() {
            let chunk: [u8; 8] = header[i * 8..(i + 1) * 8].try_into().unwrap();
            *slot = u64::from_be_bytes(chunk) & 0x0000_ffff_ffff_ffff;
        }

        let meta = Arc::new(SegmentMeta {
            total_len,
            header,
            file_index,
            trailer: Arc::new(Mutex::new(None)),
        });
        self.segments
            .write()
            .unwrap()
            .insert(segment_name.to_string(), Some(Arc::clone(&meta)));
        Ok(Some(meta))
    }

    fn get_or_download_square(
        &self,
        segment_name: &str,
        tile_idx: usize,
        sq_start: u64,
        sq_end: u64,
    ) -> io::Result<Arc<File>> {
        let expected_size = sq_end - sq_start;
        if expected_size > MAX_SQUARE_BYTES {
            return Err(Error::new(
                ErrorKind::InvalidData,
                format!("Square {segment_name}_sq{tile_idx:02} exceeds max allowed size ({expected_size} bytes)"),
            ));
        }
        let square_key = format!("{segment_name}_sq{tile_idx:02}");

        if let Some(file) = self
            .disk_cache
            .lock()
            .unwrap()
            .get(&square_key, expected_size)
        {
            return Ok(file);
        }

        let sq_lock = self.lock_for_square(&square_key);
        let _guard = sq_lock.lock().unwrap();

        if let Some(file) = self
            .disk_cache
            .lock()
            .unwrap()
            .get(&square_key, expected_size)
        {
            return Ok(file);
        }

        let final_path = self.cache_dir.join(format!("{square_key}.bin"));
        if let Ok(existing_meta) = fs::metadata(&final_path) {
            if existing_meta.len() == expected_size {
                if let Ok(file) = File::open(&final_path) {
                    let shared = Arc::new(file);
                    self.disk_cache.lock().unwrap().insert(
                        square_key,
                        Arc::clone(&shared),
                        final_path,
                        expected_size,
                    );
                    return Ok(shared);
                }
            }
        }

        let url = self.segment_url(segment_name);
        let seq = self.tmp_seq.fetch_add(1, Ordering::Relaxed);
        let tmp_path = self
            .cache_dir
            .join(format!("{square_key}.bin.tmp.{}.{seq}", std::process::id()));

        let fetch_result = (|| -> io::Result<()> {
            let resp = self.fetch_range_response(&url, sq_start, sq_end)?;
            let status = resp.status().as_u16();
            if status != 206 {
                return Err(Error::other(format!(
                    "Expected HTTP 206 for square {square_key} ({url}), got {status}"
                )));
            }
            let mut tmp_file = File::create(&tmp_path)?;
            let mut reader = resp.into_body().into_reader().take(expected_size + 1);
            let written = io::copy(&mut reader, &mut tmp_file)?;
            tmp_file.flush()?;
            if written != expected_size {
                return Err(Error::new(
                    ErrorKind::UnexpectedEof,
                    format!(
                        "Square {square_key} size mismatch: wrote {written} bytes, expected {expected_size}"
                    ),
                ));
            }
            Ok(())
        })();

        if let Err(e) = fetch_result {
            let _ = fs::remove_file(&tmp_path);
            return Err(e);
        }

        fs::rename(&tmp_path, &final_path)?;
        let file = Arc::new(File::open(&final_path)?);
        self.disk_cache.lock().unwrap().insert(
            square_key,
            Arc::clone(&file),
            final_path,
            expected_size,
        );
        Ok(file)
    }
}

impl Rd5SegmentReader for R2SquareSegmentReader {
    fn segment_len(&self, segment_name: &str) -> Option<u64> {
        match self.get_or_load_meta(segment_name) {
            Ok(Some(meta)) => Some(meta.total_len),
            Ok(None) => None,
            Err(e) => {
                tracing::warn!(segment = segment_name, error = %e, "Failed to probe RD5 segment");
                None
            }
        }
    }

    fn read_range(&self, segment_name: &str, start: u64, end: u64) -> io::Result<Vec<u8>> {
        if end < start {
            return Err(Error::new(ErrorKind::InvalidInput, "end < start"));
        }
        let len = (end - start) as usize;
        if len == 0 {
            return Ok(Vec::new());
        }

        let Some(meta) = self.get_or_load_meta(segment_name)? else {
            return Err(Error::new(ErrorKind::NotFound, "Segment not found"));
        };

        if end <= HEADER_LEN as u64 {
            return Ok(meta.header[start as usize..end as usize].to_vec());
        }

        if start >= meta.file_index[24] {
            let mut trailer_guard = meta.trailer.lock().unwrap();
            if let Some((t_start, ref t_bytes)) = *trailer_guard {
                if start >= t_start && end <= t_start + t_bytes.len() as u64 {
                    let off = (start - t_start) as usize;
                    return Ok(t_bytes[off..off + len].to_vec());
                }
            }
            let url = self.segment_url(segment_name);
            let bytes = self.fetch_exact_bytes(&url, start, end)?;
            *trailer_guard = Some((start, bytes.clone()));
            return Ok(bytes);
        }

        if let Some((tile_idx, sq_start, sq_end)) = meta.square_for_range(start, end) {
            let file = self.get_or_download_square(segment_name, tile_idx, sq_start, sq_end)?;
            let mut buf = vec![0u8; len];
            read_exact_at(&file, &mut buf, start - sq_start)?;
            return Ok(buf);
        }

        let url = self.segment_url(segment_name);
        self.fetch_exact_bytes(&url, start, end)
    }
}

fn parse_content_range_total(header: Option<&ureq::http::HeaderValue>) -> Option<u64> {
    let raw = header?.to_str().ok()?;
    let (_, total_str) = raw.rsplit_once('/')?;
    total_str.trim().parse::<u64>().ok()
}

fn load_existing_squares(cache_dir: &Path, disk_cache: &mut SquareDiskCache) -> io::Result<()> {
    let mut existing: Vec<(std::time::SystemTime, String, PathBuf, u64)> = Vec::new();
    for entry in fs::read_dir(cache_dir)? {
        let entry = entry?;
        let path = entry.path();
        let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if fname.contains(".tmp.") {
            let _ = fs::remove_file(&path);
            continue;
        }
        let Some(key) = fname.strip_suffix(".bin") else {
            continue;
        };
        if !key.contains("_sq") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        existing.push((mtime, key.to_string(), path, meta.len()));
    }
    existing.sort_by_key(|(mtime, _, _, _)| *mtime);
    for (_, key, path, size) in existing {
        if let Ok(file) = File::open(&path) {
            disk_cache.insert(key, Arc::new(file), path, size);
        }
    }
    Ok(())
}

#[cfg(unix)]
fn read_exact_at(file: &File, buf: &mut [u8], offset: u64) -> io::Result<()> {
    use std::os::unix::fs::FileExt;
    file.read_exact_at(buf, offset)
}

#[cfg(windows)]
fn read_exact_at(file: &File, buf: &mut [u8], offset: u64) -> io::Result<()> {
    use std::os::windows::fs::FileExt;
    let mut pos = 0usize;
    while pos < buf.len() {
        let n = file.seek_read(&mut buf[pos..], offset + pos as u64)?;
        if n == 0 {
            return Err(Error::new(
                ErrorKind::UnexpectedEof,
                "Unexpected EOF reading cached square",
            ));
        }
        pos += n;
    }
    Ok(())
}
