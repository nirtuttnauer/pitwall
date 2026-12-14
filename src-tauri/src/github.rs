// GitHub through the `gh` command line tool: the token for API calls, and a job's log.
// The work is in the shared core, crates/core/src/gh.rs; these are the page's commands.

use crate::blocking;
use pitwall_core::gh;

#[tauri::command]
pub async fn gh_token() -> Result<String, String> {
    blocking(gh::token).await?
}

#[tauri::command]
pub async fn job_log(owner: String, repo: String, job_id: u64) -> Result<String, String> {
    blocking(move || gh::job_log(&owner, &repo, job_id)).await?
}
