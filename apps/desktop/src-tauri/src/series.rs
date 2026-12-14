//! Local series definitions, reusable image files and the context frozen for each episode.

use crate::commands::{AppState, CmdResult};
use crate::db::{query_as, Db, DbError, Result as DbResult};
use crate::types::{AgentId, Chat, Project};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

pub const CONTEXT_FILE: &str = "tayang-series-context.json";
pub const ASSET_FOLDER: &str = "series-assets";

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum ProfileKind {
    Character,
    #[serde(alias = "npc")]
    Supporting,
    Setting,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeriesProfile {
    id: String,
    kind: ProfileKind,
    name: String,
    description: String,
    asset_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeriesSelection {
    profiles: Vec<SeriesProfile>,
    asset_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeriesInput {
    name: String,
    premise: String,
    #[serde(flatten)]
    selection: SeriesSelection,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Series {
    id: String,
    #[serde(flatten)]
    definition: SeriesInput,
    #[serde(skip_serializing_if = "Option::is_none")]
    archived_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesAsset {
    id: String,
    name: String,
    file_name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewSeriesEpisode {
    series_id: String,
    direction: String,
    continues_from: Option<u32>,
    length_sec: u32,
    #[serde(flatten)]
    selection: SeriesSelection,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeriesEpisode {
    series_id: String,
    number: u32,
    project_id: Option<String>,
    title: String,
    continues_from: Option<u32>,
    length_sec: u32,
    approved_recap: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesDetail {
    series: Series,
    assets: Vec<SeriesAsset>,
    asset_folder: PathBuf,
    episodes: Vec<SeriesEpisode>,
}

#[derive(Debug, Serialize)]
struct PreviousEpisode {
    number: u32,
    recap: String,
}

#[derive(Debug, Serialize)]
struct ContextAsset {
    id: String,
    name: String,
    #[serde(skip)]
    file_name: String,
    path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EpisodeContext {
    #[serde(skip)]
    series_id: String,
    series_name: String,
    premise: String,
    direction: String,
    previous_episode: Option<PreviousEpisode>,
    length_sec: u32,
    #[serde(flatten)]
    selection: SeriesSelection,
    assets: Vec<ContextAsset>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    previous_episode_assets: Vec<EpisodeAssetCandidate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    previous_style_id: Option<String>,
}

impl SeriesSelection {
    fn used_assets(&self) -> HashSet<&str> {
        self.asset_ids
            .iter()
            .chain(self.profiles.iter().flat_map(|p| &p.asset_ids))
            .map(String::as_str)
            .collect()
    }

    fn validate(&self, assets: &[SeriesAsset]) -> DbResult<()> {
        let mut ids = HashSet::new();
        for profile in &self.profiles {
            if profile.name.trim().is_empty() || !ids.insert(&profile.id) {
                return Err(DbError(
                    "Each series profile needs a name and its own ID.".into(),
                ));
            }
        }
        if self
            .used_assets()
            .iter()
            .any(|id| !assets.iter().any(|a| a.id == *id))
        {
            return Err(DbError(
                "A selected asset does not belong to this series.".into(),
            ));
        }
        Ok(())
    }
}

fn get_series(conn: &Connection, id: &str) -> DbResult<Series> {
    let row: Option<(String, Option<String>)> = conn
        .query_row("SELECT definition, archived_at FROM series WHERE id = ?1", [id], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .optional()?;
    let (definition, archived_at) = row.ok_or_else(|| DbError("That series no longer exists.".into()))?;
    Ok(Series {
        id: id.into(),
        definition: serde_json::from_str(&definition)?,
        archived_at,
    })
}

fn get_assets(conn: &Connection, id: &str) -> DbResult<Vec<SeriesAsset>> {
    query_as(conn, "SELECT id, name, file_name AS fileName FROM series_assets WHERE series_id = ?1 ORDER BY rowid", &[&id])
}

impl Db {
    fn list_series(&self) -> DbResult<Vec<Series>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT id, definition, archived_at FROM series ORDER BY rowid DESC")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, Option<String>>(2)?))
        })?;
        rows.map(|row| {
            let (id, definition, archived_at) = row?;
            Ok(Series {
                id,
                definition: serde_json::from_str(&definition)?,
                archived_at,
            })
        })
        .collect()
    }

    fn set_series_archived(&self, id: &str, archived: bool) -> DbResult<()> {
        let stamp: Option<String> = archived.then(crate::db::now);
        if self.conn().execute(
            "UPDATE series SET archived_at = ?1 WHERE id = ?2",
            params![stamp, id],
        )? == 0
        {
            return Err(DbError("That series no longer exists.".into()));
        }
        Ok(())
    }

    fn save_series(&self, id: Option<String>, mut input: SeriesInput) -> DbResult<Series> {
        input.name = input.name.trim().into();
        if input.name.is_empty() {
            return Err(DbError("Enter a name for the series.".into()));
        }
        let conn = self.conn();
        let definition = serde_json::to_string(&input)?;
        let id = if let Some(id) = id {
            input.selection.validate(&get_assets(&conn, &id)?)?;
            if conn.execute(
                "UPDATE series SET definition = ?1 WHERE id = ?2",
                params![definition, id],
            )? == 0
            {
                return Err(DbError("That series no longer exists.".into()));
            }
            id
        } else {
            input.selection.validate(&[])?;
            let id = Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO series (id, definition) VALUES (?1, ?2)",
                params![id, definition],
            )?;
            id
        };
        get_series(&conn, &id)
    }

    fn series_detail(&self, root: &Path, id: &str) -> DbResult<SeriesDetail> {
        let conn = self.conn();
        let series = get_series(&conn, id)?;
        let assets = get_assets(&conn, id)?;
        let episodes = query_as(
            &conn,
            "SELECT e.series_id AS seriesId, e.number, e.project_id AS projectId,
             COALESCE(p.title, e.title) AS title, e.continues_from AS continuesFrom,
             e.length_sec AS lengthSec, e.approved_recap AS approvedRecap
             FROM series_episodes e LEFT JOIN projects p ON p.id = e.project_id
             WHERE e.series_id = ?1 ORDER BY e.number",
            &[&id],
        )?;
        Ok(SeriesDetail {
            series,
            assets,
            episodes,
            asset_folder: root.join(id),
        })
    }

    pub(crate) fn resolve_episode(&self, input: NewSeriesEpisode) -> DbResult<EpisodeContext> {
        if input.length_sec == 0 || input.direction.trim().is_empty() {
            return Err(DbError(
                "Give the episode a direction and a positive duration.".into(),
            ));
        }
        let conn = self.conn();
        let series = get_series(&conn, &input.series_id)?;
        let assets = get_assets(&conn, &input.series_id)?;
        input.selection.validate(&assets)?;
        let previous_episode = input
            .continues_from
            .map(|number| {
                let recap = conn
                    .query_row(
                        "SELECT approved_recap FROM series_episodes
                 WHERE series_id = ?1 AND number = ?2 AND approved_recap IS NOT NULL",
                        params![series.id, number],
                        |row| row.get(0),
                    )
                    .optional()?
                    .ok_or_else(|| DbError("Choose an episode with an approved recap.".into()))?;
                Ok::<_, DbError>(PreviousEpisode { number, recap })
            })
            .transpose()?;
        let used = input.selection.used_assets();
        let assets = assets
            .into_iter()
            .filter(|a| used.contains(a.id.as_str()))
            .map(|asset| ContextAsset {
                id: asset.id,
                name: asset.name,
                path: format!("{ASSET_FOLDER}/{}", asset.file_name),
                file_name: asset.file_name,
            })
            .collect();
        let mut previous_episode_assets = Vec::new();
        let mut previous_style_id: Option<String> = None;
        let mut ep_stmt = conn.prepare(
            "SELECT e.number, e.title, p.folder, p.style_id
             FROM series_episodes e
             JOIN projects p ON p.id = e.project_id
             WHERE e.series_id = ?1
             ORDER BY e.number",
        )?;
        let ep_rows = ep_stmt.query_map(params![series.id], |row| {
            Ok((
                row.get::<_, u32>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })?;
        for row in ep_rows {
            let (ep_num, ep_title, ep_folder, ep_style_id) = row?;
            if let Some(sid) = ep_style_id.filter(|s| !s.trim().is_empty()) {
                previous_style_id = Some(sid);
            }
            collect_project_images(Path::new(&ep_folder), ep_num, &ep_title, &mut previous_episode_assets);
        }
        Ok(EpisodeContext {
            series_id: series.id,
            series_name: series.definition.name,
            premise: series.definition.premise,
            direction: input.direction.trim().into(),
            previous_episode,
            length_sec: input.length_sec,
            selection: input.selection,
            assets,
            previous_episode_assets,
            previous_style_id,
        })
    }

    pub(crate) fn insert_episode_project(
        &self,
        project: &Project,
        context: &EpisodeContext,
        agent: AgentId,
    ) -> DbResult<Chat> {
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        Self::insert_project_on(&tx, project)?;
        tx.execute(
            "INSERT INTO series_episodes
             (series_id, number, project_id, title, continues_from, length_sec, context)
             SELECT ?1, COALESCE(MAX(number), 0) + 1, ?2, ?3, ?4, ?5, ?6
             FROM series_episodes WHERE series_id = ?1",
            params![
                context.series_id,
                project.id,
                project.title,
                context.previous_episode.as_ref().map(|p| p.number),
                context.length_sec,
                serde_json::to_string(context)?,
            ],
        )?;
        let chat = Self::create_chat_on(&tx, Some(&project.id), agent, &project.title)?;
        tx.commit()?;
        Ok(chat)
    }

    fn approve_episode_recap(&self, id: &str, number: u32, recap: &str) -> DbResult<()> {
        let recap = recap.trim();
        if recap.is_empty() {
            return Err(DbError("Write a recap before approving it.".into()));
        }
        if self.conn().execute(
            "UPDATE series_episodes SET approved_recap = ?1 WHERE series_id = ?2 AND number = ?3",
            params![recap, id, number],
        )? == 0
        {
            return Err(DbError("That episode no longer exists.".into()));
        }
        Ok(())
    }

    fn record_series_asset(&self, id: &str, asset: &SeriesAsset) -> DbResult<()> {
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        let mut series = get_series(&tx, id)?;
        series.definition.selection.asset_ids.push(asset.id.clone());
        tx.execute(
            "INSERT INTO series_assets (id, series_id, name, file_name) VALUES (?1, ?2, ?3, ?4)",
            params![asset.id, id, asset.name, asset.file_name],
        )?;
        tx.execute(
            "UPDATE series SET definition = ?1 WHERE id = ?2",
            params![serde_json::to_string(&series.definition)?, id],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn delete_series_asset(&self, id: &str, asset_id: &str) -> DbResult<Option<String>> {
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        let file_name: Option<String> = tx
            .query_row(
                "SELECT file_name FROM series_assets WHERE id = ?1 AND series_id = ?2",
                params![asset_id, id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(file_name) = file_name else {
            return Ok(None);
        };
        tx.execute(
            "DELETE FROM series_assets WHERE id = ?1 AND series_id = ?2",
            params![asset_id, id],
        )?;
        let mut series = get_series(&tx, id)?;
        series.definition.selection.asset_ids.retain(|a| a != asset_id);
        for p in &mut series.definition.selection.profiles {
            p.asset_ids.retain(|a| a != asset_id);
        }
        tx.execute(
            "UPDATE series SET definition = ?1 WHERE id = ?2",
            params![serde_json::to_string(&series.definition)?, id],
        )?;
        tx.commit()?;
        Ok(Some(file_name))
    }

}

impl EpisodeContext {
    pub(crate) fn write(&self, project: &Path, library: &Path) -> io::Result<()> {
        if !self.assets.is_empty() {
            fs::create_dir(project.join(ASSET_FOLDER))?;
        }
        for asset in &self.assets {
            let source = library.join(&self.series_id).join(&asset.file_name);
            if !fs::symlink_metadata(&source).is_ok_and(|meta| meta.is_file()) {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    format!("Series asset unavailable: {}", asset.name),
                ));
            }
            fs::copy(source, project.join(&asset.path))?;
        }
        fs::write(project.join(CONTEXT_FILE), serde_json::to_vec_pretty(self)?)
    }
}

pub(crate) fn library_path(app: &AppHandle) -> CmdResult<PathBuf> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(ASSET_FOLDER))
        .map_err(|e| e.to_string())
}

fn image_extension(file: &mut File) -> io::Result<&'static str> {
    let mut head = [0; 12];
    file.read_exact(&mut head)?;
    if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok("png")
    } else if head.starts_with(b"\xff\xd8\xff") {
        Ok("jpg")
    } else if head.starts_with(b"RIFF") && &head[8..12] == b"WEBP" {
        Ok("webp")
    } else if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        Ok("gif")
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Choose a PNG, JPEG, WebP, or GIF image.",
        ))
    }
}

fn copy_image(path: &Path, folder: &Path) -> io::Result<SeriesAsset> {
    use std::io::Seek;

    if !path.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Choose an image file.",
        ));
    }
    let mut source = File::open(path)?;
    let extension = image_extension(&mut source)?;
    source.rewind()?;
    let id = Uuid::new_v4().to_string();
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let file_name = format!("{id}.{extension}");
    fs::create_dir_all(folder)?;
    let target = folder.join(&file_name);
    let mut output = File::create_new(&target)?;
    if let Err(err) = io::copy(&mut source, &mut output) {
        drop(output);
        let _ = fs::remove_file(target);
        return Err(err);
    }
    Ok(SeriesAsset {
        id,
        name,
        file_name,
    })
}

#[tauri::command]
pub fn list_series(state: State<'_, AppState>) -> CmdResult<Vec<Series>> {
    state.db.list_series().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_series_archived(state: State<'_, AppState>, id: String, archived: bool) -> CmdResult<()> {
    state.db.set_series_archived(&id, archived).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_series(
    state: State<'_, AppState>,
    id: Option<String>,
    input: SeriesInput,
) -> CmdResult<Series> {
    state.db.save_series(id, input).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_series_detail(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> CmdResult<SeriesDetail> {
    state
        .db
        .series_detail(&library_path(&app)?, &id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn import_series_asset(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    episode: Option<u32>,
) -> CmdResult<Option<SeriesAsset>> {
    let root = library_path(&app)?;
    let detail = state
        .db
        .series_detail(&root, &id)
        .map_err(|e| e.to_string())?;
    let project_folder = episode
        .map(|number| {
            let project_id = detail
                .episodes
                .iter()
                .find(|e| e.number == number)
                .and_then(|e| e.project_id.as_deref())
                .ok_or("That episode has no video project.")?;
            state
                .db
                .get_project(project_id)
                .map_err(|e| e.to_string())?
                .map(|p| PathBuf::from(p.folder))
                .ok_or_else(|| "That project no longer exists.".to_string())
        })
        .transpose()?;
    let folder = detail.asset_folder;
    let copy_to = folder.clone();
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app
            .dialog()
            .file()
            .add_filter("Images", &["png", "jpg", "jpeg", "webp", "gif"]);
        if let Some(project) = &project_folder {
            dialog = dialog.set_directory(project);
        }
        let Some(path) = dialog.blocking_pick_file().and_then(|p| p.into_path().ok()) else {
            return Ok(None);
        };
        if let Some(project) = &project_folder {
            if !crate::projects::ensure_inside(project, &path) {
                return Err("Choose an image inside the episode folder.".to_string());
            }
        }
        copy_image(&path, &copy_to)
            .map(Some)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    let Some(asset) = chosen else { return Ok(None) };
    if let Err(e) = state.db.record_series_asset(&id, &asset) {
        let _ = fs::remove_file(folder.join(&asset.file_name));
        return Err(e.to_string());
    }
    Ok(Some(asset))
}

#[tauri::command]
pub fn approve_episode_recap(
    state: State<'_, AppState>,
    id: String,
    number: u32,
    recap: String,
) -> CmdResult<()> {
    state
        .db
        .approve_episode_recap(&id, number, &recap)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_series_asset(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    asset_id: String,
) -> CmdResult<()> {
    let root = library_path(&app)?;
    if let Some(file_name) = state
        .db
        .delete_series_asset(&id, &asset_id)
        .map_err(|e| e.to_string())?
    {
        let _ = fs::remove_file(root.join(&id).join(file_name));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeAssetCandidate {
    pub episode_number: u32,
    pub episode_title: String,
    pub name: String,
    pub path: String,
}

fn collect_project_images(dir: &Path, ep_num: u32, ep_title: &str, out: &mut Vec<EpisodeAssetCandidate>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if p.is_dir() {
            if matches!(name.as_str(), "node_modules" | ".git" | "renders" | "out" | ".hyperframes" | ".tayang") {
                continue;
            }
            collect_project_images(&p, ep_num, ep_title, out);
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if lower.contains("sheet") {
            continue;
        }
        let is_img = lower.ends_with(".png")
            || lower.ends_with(".jpg")
            || lower.ends_with(".jpeg")
            || lower.ends_with(".webp")
            || lower.ends_with(".gif");
        if is_img {
            out.push(EpisodeAssetCandidate {
                episode_number: ep_num,
                episode_title: ep_title.to_string(),
                name,
                path: p.to_string_lossy().to_string(),
            });
        }
    }
}

#[tauri::command]
pub fn list_series_episode_assets(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    episode: Option<u32>,
) -> CmdResult<Vec<EpisodeAssetCandidate>> {
    let root = library_path(&app)?;
    let detail = state
        .db
        .series_detail(&root, &id)
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for ep in detail.episodes {
        if let Some(target) = episode {
            if ep.number != target {
                continue;
            }
        }
        let Some(pid) = ep.project_id.as_deref() else { continue };
        let Ok(Some(proj)) = state.db.get_project(pid) else { continue };
        collect_project_images(Path::new(&proj.folder), ep.number, &ep.title, &mut out);
    }
    Ok(out)
}

#[tauri::command]
pub fn import_series_asset_file(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    episode: u32,
    source_path: String,
) -> CmdResult<SeriesAsset> {
    let root = library_path(&app)?;
    let detail = state
        .db
        .series_detail(&root, &id)
        .map_err(|e| e.to_string())?;
    let project_id = detail
        .episodes
        .iter()
        .find(|e| e.number == episode)
        .and_then(|e| e.project_id.as_deref())
        .ok_or("That episode has no video project.")?;
    let project_folder = state
        .db
        .get_project(project_id)
        .map_err(|e| e.to_string())?
        .map(|p| PathBuf::from(p.folder))
        .ok_or_else(|| "That project no longer exists.".to_string())?;
    let src = PathBuf::from(&source_path);
    if !crate::projects::ensure_inside(&project_folder, &src) {
        return Err("Choose an image inside the episode folder.".into());
    }
    let asset = copy_image(&src, &detail.asset_folder).map_err(|e| e.to_string())?;
    if let Err(e) = state.db.record_series_asset(&id, &asset) {
        let _ = fs::remove_file(detail.asset_folder.join(&asset.file_name));
        return Err(e.to_string());
    }
    Ok(asset)
}

