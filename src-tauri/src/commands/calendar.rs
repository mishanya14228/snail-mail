//! Calendar: calendars and visibility, event ranges, editing and RSVP.

use snail_core::models::{CalendarInfo, ColorOption, EditScope, EventDetail, EventInput, EventInstance};
use tauri::State;

use super::CmdResult;
use crate::AppState;

#[tauri::command]
pub async fn cal_calendars(state: State<'_, AppState>) -> CmdResult<Vec<CalendarInfo>> {
    state.core.calendars().await
}

#[tauri::command]
pub async fn cal_set_visible(state: State<'_, AppState>, calendar_id: String, visible: bool) -> CmdResult<()> {
    state.core.set_calendar_visible(&calendar_id, visible).await
}

#[tauri::command]
pub async fn cal_set_account_visible(state: State<'_, AppState>, account_id: String, visible: bool) -> CmdResult<()> {
    state.core.set_account_calendars_visible(&account_id, visible).await
}

#[tauri::command]
pub async fn cal_events(state: State<'_, AppState>, start: String, end: String) -> CmdResult<Vec<EventInstance>> {
    state.core.events_between(&start, &end).await
}

#[tauri::command]
pub async fn cal_search(state: State<'_, AppState>, query: String) -> CmdResult<Vec<EventInstance>> {
    state.core.search_events(&query).await
}

#[tauri::command]
pub async fn cal_event_detail(state: State<'_, AppState>, calendar_id: String, event_id: String) -> CmdResult<EventDetail> {
    state.core.event_detail(&calendar_id, &event_id).await
}

#[tauri::command]
pub async fn cal_event_create(state: State<'_, AppState>, input: EventInput) -> CmdResult<EventInstance> {
    state.core.create_event(input).await
}

#[tauri::command]
pub async fn cal_event_update(
    state: State<'_, AppState>,
    calendar_id: String,
    event_id: String,
    input: EventInput,
    scope: EditScope,
) -> CmdResult<()> {
    state.core.update_event(&calendar_id, &event_id, input, scope).await
}

#[tauri::command]
pub async fn cal_event_delete(
    state: State<'_, AppState>,
    calendar_id: String,
    event_id: String,
    scope: EditScope,
) -> CmdResult<()> {
    state.core.delete_event(&calendar_id, &event_id, scope).await
}

#[tauri::command]
pub async fn cal_rsvp(
    state: State<'_, AppState>,
    calendar_id: String,
    event_id: String,
    response: String,
    scope: EditScope,
) -> CmdResult<()> {
    state.core.rsvp(&calendar_id, &event_id, &response, scope).await
}

#[tauri::command]
pub fn cal_colors(state: State<'_, AppState>) -> Vec<ColorOption> {
    state.core.event_colors()
}
