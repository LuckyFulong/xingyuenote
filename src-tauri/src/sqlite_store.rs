use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, UNIX_EPOCH};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::vault::vault_data_root;

pub const DB_FILENAME: &str = "xingyuenote.db";
const BACKUP_DIR_NAME: &str = "backups";
const BACKUP_FILE_PREFIX: &str = "xingyuenote-";
const BACKUP_FILE_SUFFIX: &str = ".db";
const MAX_ROLLING_BACKUPS: usize = 7;

static DB_STATE: OnceLock<Mutex<Option<(PathBuf, Connection)>>> = OnceLock::new();
static BACKUP_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

fn db_mutex() -> &'static Mutex<Option<(PathBuf, Connection)>> {
    DB_STATE.get_or_init(|| Mutex::new(None))
}

fn schedule_background_rolling_backup(db_path: PathBuf, data_root: PathBuf) {
    if BACKUP_IN_FLIGHT
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    std::thread::spawn(move || {
        struct Guard;
        impl Drop for Guard {
            fn drop(&mut self) {
                BACKUP_IN_FLIGHT.store(false, Ordering::SeqCst);
            }
        }
        let _guard = Guard;
        // Wait briefly after startup so initial UI hydration & reads run with zero contention.
        std::thread::sleep(Duration::from_secs(12));
        if !db_path.is_file() {
            return;
        }
        if let Ok(conn) = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) {
            let _ = conn.execute_batch("PRAGMA busy_timeout = 5000;");
            maybe_create_rolling_backup(&conn, &data_root);
        }
    });
}

fn init_connection(db_path: &Path) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建数据库目录：{e}"))?;
    }
    let conn = Connection::open(db_path).map_err(|e| format!("无法打开本地 SQLite 数据库：{e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         CREATE TABLE IF NOT EXISTS kv_records (
           store TEXT NOT NULL,
           id TEXT NOT NULL,
           parent_id TEXT,
           sha256 TEXT,
           json TEXT NOT NULL,
           PRIMARY KEY (store, id)
         );
         CREATE INDEX IF NOT EXISTS idx_kv_store_parent ON kv_records (store, parent_id);
         CREATE INDEX IF NOT EXISTS idx_kv_store_sha256 ON kv_records (store, sha256);",
    )
    .map_err(|e| format!("初始化 SQLite 数据表失败：{e}"))?;
    Ok(conn)
}

/// Best-effort daily rolling hot backup of `xingyuenote.db` into `<data_root>/backups/`.
/// Runs at most once per local calendar day using SQLite's native `VACUUM INTO` (WAL-safe,
/// atomic via `.tmp` rename), skips empty or corrupted databases, and keeps the latest 7 files.
fn maybe_create_rolling_backup(conn: &Connection, data_root: &Path) {
    let has_data = conn
        .query_row("SELECT 1 FROM kv_records LIMIT 1", [], |row| row.get::<_, i64>(0))
        .optional()
        .ok()
        .flatten()
        .is_some();
    if !has_data {
        return;
    }

    let date_tag: String = match conn.query_row(
        "SELECT strftime('%Y%m%d', 'now', 'localtime')",
        [],
        |row| row.get::<_, String>(0),
    ) {
        Ok(tag) if tag.len() == 8 && tag.bytes().all(|b| b.is_ascii_digit()) => tag,
        _ => return,
    };

    let backup_dir = data_root.join(BACKUP_DIR_NAME);
    let target = backup_dir.join(format!("{BACKUP_FILE_PREFIX}{date_tag}{BACKUP_FILE_SUFFIX}"));
    if target.is_file() {
        return;
    }

    // Verify main DB health before rotating backups so a corrupted DB never evicts healthy ones.
    let quick_ok = conn
        .query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0))
        .map(|s| s.eq_ignore_ascii_case("ok"))
        .unwrap_or(false);
    if !quick_ok {
        eprintln!("[sqlite_store] quick_check 未通过，跳过今日自动滚动热备以保护历史备份");
        return;
    }

    if let Err(e) = fs::create_dir_all(&backup_dir) {
        eprintln!("[sqlite_store] 创建自动备份目录失败：{e}");
        return;
    }

    let tmp_path = backup_dir.join(format!("{BACKUP_FILE_PREFIX}{date_tag}{BACKUP_FILE_SUFFIX}.tmp"));
    let _ = fs::remove_file(&tmp_path);

    let tmp_str = tmp_path.to_string_lossy().to_string();
    if let Err(e) = conn.execute("VACUUM INTO ?1", params![tmp_str]) {
        let _ = fs::remove_file(&tmp_path);
        eprintln!("[sqlite_store] 执行 SQLite VACUUM INTO 自动热备失败：{e}");
        return;
    }

    if let Err(e) = fs::rename(&tmp_path, &target) {
        let _ = fs::remove_file(&tmp_path);
        eprintln!("[sqlite_store] 保存自动热备文件失败：{e}");
        return;
    }

    // Prune older rolling backups beyond MAX_ROLLING_BACKUPS (keep newest by filename desc).
    if let Ok(entries) = fs::read_dir(&backup_dir) {
        let mut backups: Vec<(String, PathBuf)> = entries
            .flatten()
            .filter_map(|entry| {
                let path = entry.path();
                if !path.is_file() {
                    return None;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with(BACKUP_FILE_PREFIX) && name.ends_with(BACKUP_FILE_SUFFIX) {
                    Some((name, path))
                } else {
                    None
                }
            })
            .collect();
        backups.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, old_path) in backups.into_iter().skip(MAX_ROLLING_BACKUPS) {
            let _ = fs::remove_file(old_path);
        }
    }
}

fn with_connection<T, F>(app: &AppHandle, f: F) -> Result<T, String>
where
    F: FnOnce(&mut Connection) -> Result<T, String>,
{
    let (data_root, _) = vault_data_root(app)?;
    let db_path = data_root.join(DB_FILENAME);
    let mut guard = db_mutex()
        .lock()
        .map_err(|_| "本地数据库锁异常".to_string())?;
    let needs_open = match guard.as_ref() {
        Some((opened_path, _)) => opened_path != &db_path,
        None => true,
    };
    if needs_open {
        if let Some((_, old_conn)) = guard.take() {
            let _ = old_conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
        let conn = init_connection(&db_path)?;
        schedule_background_rolling_backup(db_path.clone(), data_root.clone());
        *guard = Some((db_path, conn));
    }
    let (_, conn) = guard.as_mut().ok_or_else(|| "本地数据库未就绪".to_string())?;
    f(conn)
}

/// Checkpoint and close the active SQLite connection, then copy `xingyuenote.db`
/// into `new_data_root` when the user changes their local notebook folder.
/// If a database file already exists in `new_data_root`, back it up with a timestamp
/// suffix and remove stale WAL/SHM sidecars so the active database is never silently
/// discarded or corrupted.
pub fn close_and_copy_db(old_data_root: &Path, new_data_root: &Path) -> Result<(), String> {
    let mut guard = db_mutex()
        .lock()
        .map_err(|_| "本地数据库锁异常".to_string())?;
    if let Some((_, old_conn)) = guard.take() {
        let _ = old_conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        drop(old_conn);
    }
    let src = old_data_root.join(DB_FILENAME);
    let dst = new_data_root.join(DB_FILENAME);
    if src.is_file() && src != dst {
        fs::create_dir_all(new_data_root).map_err(|e| format!("无法创建目标目录：{e}"))?;
        if dst.exists() {
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let backup = new_data_root.join(format!("{DB_FILENAME}.bak-{ts}"));
            fs::rename(&dst, &backup)
                .map_err(|e| format!("备份目标目录已有数据库文件失败：{e}"))?;
        }
        let _ = fs::remove_file(new_data_root.join(format!("{DB_FILENAME}-wal")));
        let _ = fs::remove_file(new_data_root.join(format!("{DB_FILENAME}-shm")));
        fs::copy(&src, &dst).map_err(|e| format!("迁移本地数据库文件失败：{e}"))?;
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteBatchOp {
    pub op: String,
    pub store: String,
    pub id: Option<String>,
    pub parent_id: Option<String>,
    pub sha256: Option<String>,
    pub json: Option<String>,
}

#[tauri::command]
pub fn sqlite_get(app: AppHandle, store: String, id: String) -> Result<Option<String>, String> {
    with_connection(&app, |conn| {
        conn.query_row(
            "SELECT json FROM kv_records WHERE store = ?1 AND id = ?2",
            params![store, id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("SQLite 读取记录失败：{e}"))
    })
}

#[tauri::command]
pub fn sqlite_get_all(
    app: AppHandle,
    store: String,
    parent_id: Option<String>,
) -> Result<Vec<String>, String> {
    with_connection(&app, |conn| {
        let mut out = Vec::new();
        if let Some(pid) = parent_id {
            let mut stmt = conn
                .prepare("SELECT json FROM kv_records WHERE store = ?1 AND parent_id = ?2")
                .map_err(|e| format!("SQLite 查询准备失败：{e}"))?;
            let rows = stmt
                .query_map(params![store, pid], |row| row.get::<_, String>(0))
                .map_err(|e| format!("SQLite 查询失败：{e}"))?;
            for r in rows {
                out.push(r.map_err(|e| format!("SQLite 读取行失败：{e}"))?);
            }
        } else {
            let mut stmt = conn
                .prepare("SELECT json FROM kv_records WHERE store = ?1")
                .map_err(|e| format!("SQLite 查询准备失败：{e}"))?;
            let rows = stmt
                .query_map(params![store], |row| row.get::<_, String>(0))
                .map_err(|e| format!("SQLite 查询失败：{e}"))?;
            for r in rows {
                out.push(r.map_err(|e| format!("SQLite 读取行失败：{e}"))?);
            }
        }
        Ok(out)
    })
}

#[tauri::command]
pub fn sqlite_find_by_sha256(
    app: AppHandle,
    store: String,
    sha256: String,
) -> Result<Option<String>, String> {
    with_connection(&app, |conn| {
        conn.query_row(
            "SELECT json FROM kv_records WHERE store = ?1 AND sha256 = ?2 LIMIT 1",
            params![store, sha256],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("SQLite 按哈希查询失败：{e}"))
    })
}

#[tauri::command]
pub fn sqlite_list_ids(app: AppHandle, store: String) -> Result<Vec<String>, String> {
    with_connection(&app, |conn| {
        let mut stmt = conn
            .prepare("SELECT id FROM kv_records WHERE store = ?1")
            .map_err(|e| format!("SQLite 列举 ID 失败：{e}"))?;
        let rows = stmt
            .query_map(params![store], |row| row.get::<_, String>(0))
            .map_err(|e| format!("SQLite 列举 ID 查询失败：{e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("SQLite 读取 ID 失败：{e}"))?);
        }
        Ok(out)
    })
}

#[tauri::command]
pub fn sqlite_count(app: AppHandle, store: String) -> Result<u64, String> {
    with_connection(&app, |conn| {
        let cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM kv_records WHERE store = ?1",
                params![store],
                |row| row.get(0),
            )
            .map_err(|e| format!("SQLite 统计数量失败：{e}"))?;
        Ok(cnt.max(0) as u64)
    })
}

#[tauri::command]
pub fn sqlite_exec_batch(app: AppHandle, ops: Vec<SqliteBatchOp>) -> Result<(), String> {
    if ops.is_empty() {
        return Ok(());
    }
    with_connection(&app, |conn| {
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| format!("开启 SQLite 事务失败：{e}"))?;
        {
            let mut put_stmt = tx
                .prepare_cached(
                    "INSERT INTO kv_records (store, id, parent_id, sha256, json)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(store, id) DO UPDATE SET
                       parent_id = excluded.parent_id,
                       sha256 = excluded.sha256,
                       json = excluded.json",
                )
                .map_err(|e| format!("准备写入语句失败：{e}"))?;
            let mut del_stmt = tx
                .prepare_cached("DELETE FROM kv_records WHERE store = ?1 AND id = ?2")
                .map_err(|e| format!("准备删除语句失败：{e}"))?;
            let mut clear_stmt = tx
                .prepare_cached("DELETE FROM kv_records WHERE store = ?1")
                .map_err(|e| format!("准备清空语句失败：{e}"))?;

            for item in ops {
                match item.op.as_str() {
                    "put" => {
                        let id = item.id.ok_or_else(|| "SQLite put 缺少 id".to_string())?;
                        let json = item.json.ok_or_else(|| "SQLite put 缺少 json".to_string())?;
                        put_stmt
                            .execute(params![item.store, id, item.parent_id, item.sha256, json])
                            .map_err(|e| format!("SQLite 写入失败：{e}"))?;
                    }
                    "delete" => {
                        let id = item.id.ok_or_else(|| "SQLite delete 缺少 id".to_string())?;
                        del_stmt
                            .execute(params![item.store, id])
                            .map_err(|e| format!("SQLite 删除失败：{e}"))?;
                    }
                    "clear" => {
                        clear_stmt
                            .execute(params![item.store])
                            .map_err(|e| format!("SQLite 清空失败：{e}"))?;
                    }
                    other => {
                        return Err(format!("未知 SQLite 批处理操作：{other}"));
                    }
                }
            }
        }
        tx.commit().map_err(|e| format!("提交 SQLite 事务失败：{e}"))
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RollingBackupEntry {
    pub filename: String,
    pub date_label: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
}

fn parse_backup_date_label(filename: &str) -> Option<String> {
    let rest = filename.strip_prefix(BACKUP_FILE_PREFIX)?;
    let tag = rest.strip_suffix(BACKUP_FILE_SUFFIX)?;
    if tag.len() != 8 || !tag.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(format!("{}-{}-{}", &tag[0..4], &tag[4..6], &tag[6..8]))
}

#[tauri::command]
pub fn sqlite_list_rolling_backups(app: AppHandle) -> Result<Vec<RollingBackupEntry>, String> {
    let (data_root, _) = vault_data_root(&app)?;
    let backup_dir = data_root.join(BACKUP_DIR_NAME);
    if !backup_dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let entries = fs::read_dir(&backup_dir).map_err(|e| format!("读取本地热备目录失败：{e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let filename = entry.file_name().to_string_lossy().to_string();
        let Some(date_label) = parse_backup_date_label(&filename) else {
            continue;
        };
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        out.push(RollingBackupEntry {
            filename,
            date_label,
            size_bytes: meta.len(),
            modified_ms,
        });
    }
    out.sort_by(|a, b| b.filename.cmp(&a.filename));
    Ok(out)
}

#[tauri::command]
pub fn sqlite_open_backups_dir(app: AppHandle) -> Result<String, String> {
    let (data_root, _) = vault_data_root(&app)?;
    let backup_dir = data_root.join(BACKUP_DIR_NAME);
    fs::create_dir_all(&backup_dir).map_err(|e| format!("创建本地热备目录失败：{e}"))?;
    let path_str = backup_dir.to_string_lossy().to_string();
    app.opener()
        .open_path(&path_str, None::<&str>)
        .map_err(|e| format!("打开本地热备目录失败：{e}"))?;
    Ok(path_str)
}

#[tauri::command]
pub fn sqlite_restore_rolling_backup(app: AppHandle, filename: String) -> Result<(), String> {
    if parse_backup_date_label(&filename).is_none() {
        return Err("无效的本地热备文件名".to_string());
    }
    let (data_root, _) = vault_data_root(&app)?;
    let backup_dir = data_root.join(BACKUP_DIR_NAME);
    let backup_path = backup_dir.join(&filename);
    if !backup_path.is_file() {
        return Err("指定的本地热备文件不存在".to_string());
    }

    // Verify the target backup file is a healthy SQLite DB before touching the live DB.
    {
        let check_conn = Connection::open_with_flags(&backup_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| format!("无法打开该热备文件：{e}"))?;
        let ok = check_conn
            .query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0))
            .map(|s| s.eq_ignore_ascii_case("ok"))
            .unwrap_or(false);
        if !ok {
            return Err("该热备文件完整性校验未通过，已中止恢复".to_string());
        }
    }

    let mut guard = db_mutex()
        .lock()
        .map_err(|_| "本地数据库锁异常".to_string())?;
    if let Some((_, old_conn)) = guard.take() {
        let _ = old_conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        drop(old_conn);
    }

    let db_path = data_root.join(DB_FILENAME);
    if db_path.is_file() {
        let ts = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let safety_copy = backup_dir.join(format!("{DB_FILENAME}.pre-restore-{ts}"));
        let _ = fs::copy(&db_path, &safety_copy);
    }

    let _ = fs::remove_file(data_root.join(format!("{DB_FILENAME}-wal")));
    let _ = fs::remove_file(data_root.join(format!("{DB_FILENAME}-shm")));
    fs::copy(&backup_path, &db_path).map_err(|e| format!("恢复本地热备文件失败：{e}"))?;

    let reopened = init_connection(&db_path)?;
    *guard = Some((db_path, reopened));
    Ok(())
}
