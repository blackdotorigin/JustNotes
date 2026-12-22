package com.justnotes.nativeapp.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.automirrored.rounded.Notes
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.School
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.justnotes.nativeapp.data.NoteSummary
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

@Composable
fun NotesHomeScreen(state: NotesUiState, viewModel: NotesViewModel) {
    val ext = JustNotesPalette.extended
    var showSignOutDialog by remember { mutableStateOf(false) }

    val firstName = remember(state.user) {
        state.user?.displayName?.trim()?.substringBefore(' ').orEmpty().ifBlank { "there" }
    }
    val visibleNotes = state.visibleNotes

    Scaffold(
        containerColor = Color.Transparent,
        contentWindowInsets = WindowInsets.safeDrawing,
        floatingActionButton = {
            FloatingActionButton(
                onClick = viewModel::newNote,
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                shape = RoundedCornerShape(18.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.Add,
                    contentDescription = "New note",
                    modifier = Modifier.size(26.dp)
                )
            }
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 20.dp)
        ) {
            // Top editorial header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 14.dp, bottom = 14.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    BrandLogo(size = 40.dp)
                    Column {
                        Text(
                            text = "Hello, $firstName",
                            style = MaterialTheme.typography.labelMedium,
                            color = ext.teal,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = "My Notes",
                            style = MaterialTheme.typography.headlineMedium,
                            color = MaterialTheme.colorScheme.onBackground
                        )
                    }
                }

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    IconButton(
                        onClick = viewModel::refreshNotes,
                        enabled = !state.loading
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Refresh,
                            contentDescription = "Refresh notes",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    IconButton(onClick = { showSignOutDialog = true }) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.Logout,
                            contentDescription = "Account & sign out",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }

            // Theme dots + summary row
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "${state.notes.size} ${if (state.notes.size == 1) "item" else "items"} in your library",
                    style = MaterialTheme.typography.bodySmall,
                    color = ext.inkMuted
                )
                ThemeDots(current = state.themeMode, onSelect = viewModel::setThemeMode)
            }

            // Search bar
            OutlinedTextField(
                value = state.searchQuery,
                onValueChange = viewModel::updateSearchQuery,
                placeholder = { Text("Search notes & study packs…") },
                leadingIcon = {
                    Icon(Icons.Rounded.Search, contentDescription = null, tint = ext.inkMuted)
                },
                trailingIcon = {
                    if (state.searchQuery.isNotEmpty()) {
                        IconButton(onClick = viewModel::clearSearch) {
                            Icon(Icons.Rounded.Close, contentDescription = "Clear search", tint = ext.inkMuted)
                        }
                    }
                },
                singleLine = true,
                shape = RoundedCornerShape(18.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = ext.ivory,
                    unfocusedContainerColor = ext.ivory.copy(alpha = 0.9f),
                    focusedBorderColor = ext.teal,
                    unfocusedBorderColor = ext.line,
                    cursorColor = ext.teal
                ),
                modifier = Modifier.fillMaxWidth()
            )

            Spacer(Modifier.height(12.dp))

            // Pill filter tabs
            val filterItems = listOf(
                "All (${state.notes.size})",
                "Notes (${state.personalNoteCount})",
                "Packs (${state.studyPackCount})"
            )
            PillTabBar(
                items = filterItems,
                selectedIndex = state.filter.ordinal,
                onSelect = { idx -> viewModel.setFilter(NoteFilter.entries[idx]) }
            )

            Spacer(Modifier.height(10.dp))

            // Thin progress indicator when refreshing / searching
            if (state.loading || state.searching) {
                LinearProgressIndicator(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(2.5.dp)
                        .clip(CircleShape),
                    color = ext.teal,
                    trackColor = ext.tealSoft
                )
                Spacer(Modifier.height(8.dp))
            }

            ErrorBanner(
                message = state.error,
                onDismiss = viewModel::dismissError,
                modifier = Modifier.padding(bottom = 10.dp)
            )

            when {
                state.loading && state.notes.isEmpty() -> {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        CircularProgressIndicator(color = ext.teal)
                        Spacer(Modifier.height(14.dp))
                        Text(
                            text = "Gathering your notes…",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                visibleNotes.isEmpty() -> {
                    EmptyNotesView(
                        hasSearch = state.searchQuery.isNotBlank(),
                        filter = state.filter,
                        onClearSearch = viewModel::clearSearch,
                        onResetFilter = { viewModel.setFilter(NoteFilter.ALL) },
                        onCreateNote = viewModel::newNote,
                        modifier = Modifier.weight(1f)
                    )
                }
                else -> {
                    LazyColumn(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        contentPadding = PaddingValues(top = 4.dp, bottom = 96.dp)
                    ) {
                        items(visibleNotes, key = NoteSummary::id) { note ->
                            NoteItemCard(
                                note = note,
                                onClick = { viewModel.openNote(note) },
                                onDelete = { viewModel.requestDeleteNote(note) }
                            )
                        }
                    }
                }
            }
        }
    }

    // Delete confirmation dialog
    val deleteTarget = state.confirmDeleteNote
    if (deleteTarget != null) {
        AlertDialog(
            onDismissRequest = { if (!state.deleting) viewModel.cancelDeleteNote() },
            title = { Text("Delete this note?", style = MaterialTheme.typography.headlineSmall) },
            text = {
                Text(
                    text = "\"${deleteTarget.title}\" will be permanently removed from your workspace.",
                    style = MaterialTheme.typography.bodyMedium
                )
            },
            confirmButton = {
                Button(
                    onClick = viewModel::confirmDeleteNote,
                    enabled = !state.deleting,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError
                    ),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Text(if (state.deleting) "Deleting…" else "Delete")
                }
            },
            dismissButton = {
                TextButton(
                    onClick = viewModel::cancelDeleteNote,
                    enabled = !state.deleting
                ) {
                    Text("Cancel")
                }
            },
            containerColor = ext.ivory,
            shape = RoundedCornerShape(24.dp)
        )
    }

    // Sign out dialog showing account info
    if (showSignOutDialog) {
        AlertDialog(
            onDismissRequest = { showSignOutDialog = false },
            title = { Text("Account", style = MaterialTheme.typography.headlineSmall) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = state.user?.displayName.orEmpty(),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = state.user?.email.orEmpty(),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = "Server: ${state.baseUrl}",
                        style = MaterialTheme.typography.bodySmall,
                        color = ext.inkMuted
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        showSignOutDialog = false
                        viewModel.signOut()
                    },
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Text("Sign out")
                }
            },
            dismissButton = {
                TextButton(onClick = { showSignOutDialog = false }) {
                    Text("Close")
                }
            },
            containerColor = ext.ivory,
            shape = RoundedCornerShape(24.dp)
        )
    }
}

@Composable
private fun NoteItemCard(
    note: NoteSummary,
    onClick: () -> Unit,
    onDelete: () -> Unit
) {
    val ext = JustNotesPalette.extended
    val isNote = note.isCustomNote
    val badgeBg = if (isNote) ext.tealSoft else ext.peach
    val badgeTint = if (isNote) ext.teal else MaterialTheme.colorScheme.tertiary
    val dateLabel = remember(note.updatedAt) { formatRelativeDate(note.updatedAt) }

    Surface(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        color = ext.ivory,
        shape = RoundedCornerShape(20.dp),
        border = BorderStroke(1.dp, ext.line),
        shadowElevation = 0.5.dp
    ) {
        Row(
            modifier = Modifier.padding(start = 14.dp, end = 6.dp, top = 14.dp, bottom = 14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(badgeBg),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = if (isNote) Icons.AutoMirrored.Rounded.Notes else Icons.Rounded.School,
                    contentDescription = null,
                    tint = badgeTint,
                    modifier = Modifier.size(21.dp)
                )
            }
            Spacer(Modifier.width(13.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = note.title,
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(Modifier.height(4.dp))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = if (isNote) ext.tealSoft.copy(alpha = 0.7f) else ext.peach
                    ) {
                        Text(
                            text = if (isNote) "Note" else if (note.frameCount > 0) "${note.frameCount} frames" else "Study pack",
                            style = MaterialTheme.typography.labelMedium,
                            color = badgeTint,
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp)
                        )
                    }
                    val metaText = buildString {
                        if (!isNote && !note.channel.isNullOrBlank()) {
                            append(note.channel)
                            if (dateLabel.isNotEmpty()) append(" · ")
                        }
                        append(dateLabel)
                    }
                    if (metaText.isNotBlank()) {
                        Text(
                            text = metaText,
                            style = MaterialTheme.typography.bodySmall,
                            color = ext.inkMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
            IconButton(onClick = onDelete) {
                Icon(
                    imageVector = Icons.Rounded.DeleteOutline,
                    contentDescription = "Delete note",
                    tint = ext.inkMuted,
                    modifier = Modifier.size(19.dp)
                )
            }
        }
    }
}

@Composable
private fun EmptyNotesView(
    hasSearch: Boolean,
    filter: NoteFilter,
    onClearSearch: () -> Unit,
    onResetFilter: () -> Unit,
    onCreateNote: () -> Unit,
    modifier: Modifier = Modifier
) {
    val ext = JustNotesPalette.extended
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        BotanicalSketch(
            modifier = Modifier
                .width(200.dp)
                .height(104.dp)
        )
        Spacer(Modifier.height(16.dp))
        Text(
            text = when {
                hasSearch -> "No matches found."
                filter == NoteFilter.STUDY_PACKS -> "No study packs yet."
                else -> "A blank page, full of possibility."
            },
            style = MaterialTheme.typography.headlineSmall,
            color = MaterialTheme.colorScheme.onBackground
        )
        Spacer(Modifier.height(8.dp))
        Text(
            text = when {
                hasSearch -> "Try a different keyword or clear your search."
                filter == NoteFilter.STUDY_PACKS -> "Study packs created on the web will appear here automatically."
                else -> "Catch a quick thought or start a fresh note."
            },
            style = MaterialTheme.typography.bodyMedium,
            color = ext.inkMuted
        )
        Spacer(Modifier.height(18.dp))
        when {
            hasSearch -> {
                OutlinedButton(onClick = onClearSearch, shape = RoundedCornerShape(14.dp)) {
                    Text("Clear search")
                }
            }
            filter != NoteFilter.ALL -> {
                OutlinedButton(onClick = onResetFilter, shape = RoundedCornerShape(14.dp)) {
                    Text("Show all items")
                }
            }
            else -> {
                Button(
                    onClick = onCreateNote,
                    shape = RoundedCornerShape(14.dp)
                ) {
                    Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Create your first note")
                }
            }
        }
    }
}

private fun formatRelativeDate(iso: String?): String {
    if (iso.isNullOrBlank()) return ""
    return runCatching {
        val instant = Instant.parse(iso)
        val zone = ZoneId.systemDefault()
        val date = instant.atZone(zone).toLocalDate()
        val today = LocalDate.now(zone)
        val days = ChronoUnit.DAYS.between(date, today)
        when {
            days <= 0 -> "Today"
            days == 1L -> "Yesterday"
            days < 7 -> "${days}d ago"
            else -> date.format(DateTimeFormatter.ofPattern("MMM d"))
        }
    }.getOrDefault("")
}
